package main

import (
	"io"
	"net"
	"os"
	"runtime"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

// net.Pipe has no write-half close; observe when the bridge forwards its
// caller's FIN without closing the reverse stream.
type halfCloseProbe struct {
	net.Conn
	writeClosed chan struct{}
}

func (p *halfCloseProbe) CloseWrite() error {
	close(p.writeClosed)
	return nil
}

func TestBridgeWriteEOF(t *testing.T) {
	tail, peer := net.Pipe()
	defer peer.Close()
	probe := &halfCloseProbe{Conn: tail, writeClosed: make(chan struct{})}
	fd, err := newConn(&server{}, probe)
	if err != nil {
		t.Fatal(err)
	}
	caller := os.NewFile(uintptr(fd), "caller")
	defer caller.Close()

	// Bound reads on both ends so a lost FIN fails the test.
	if err := peer.SetDeadline(time.Now().Add(5 * time.Second)); err != nil {
		t.Fatal(err)
	}
	if err := unix.SetsockoptTimeval(int(fd), unix.SOL_SOCKET, unix.SO_RCVTIMEO, &unix.Timeval{Sec: 5}); err != nil {
		t.Fatal(err)
	}

	if _, err := caller.Write([]byte("ab")); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Shutdown(int(fd), syscall.SHUT_WR); err != nil {
		t.Fatal(err)
	}
	var marker [2]byte
	if _, err := io.ReadFull(peer, marker[:]); err != nil || string(marker[:]) != "ab" {
		t.Fatalf("forward payload = %q, err = %v", marker, err)
	}
	select {
	case <-probe.writeClosed:
	case <-time.After(5 * time.Second):
		t.Fatal("write EOF did not reach peer with caller still open")
	}

	if runtime.GOOS == "darwin" {
		// XNU can miss a shutdown wakeup in a blocking AF_UNIX read. Check
		// the read strategy directly as the affected interleaving is rare.
		goFD := -1
		conns.mu.Lock()
		for fd, conn := range conns.m {
			if conn.c == probe {
				goFD = int(fd) // connections are keyed by the Go-owned descriptor
				break
			}
		}
		conns.mu.Unlock()
		flags, err := unix.FcntlInt(uintptr(goFD), unix.F_GETFL, 0)
		if err != nil || flags&unix.O_NONBLOCK == 0 {
			t.Errorf("Go bridge socket flags = %#x, err = %v; want O_NONBLOCK", flags, err)
		}
		flags, err = unix.FcntlInt(uintptr(fd), unix.F_GETFL, 0)
		if err != nil || flags&unix.O_NONBLOCK != 0 {
			t.Errorf("caller socket flags = %#x, err = %v; want blocking", flags, err)
		}
	}

	if _, err := peer.Write([]byte("reply")); err != nil {
		t.Fatal(err)
	}
	peer.Close()
	response, err := io.ReadAll(caller)
	if err != nil || string(response) != "reply" {
		t.Fatalf("reverse payload and EOF = %q, err = %v", response, err)
	}
}
