// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package main

import (
	"bytes"
	"io"
	"net"
	"os"
	"syscall"
	"testing"
	"time"

	"golang.org/x/sys/unix"
)

type halfCloseObserver struct {
	net.Conn
	closedWrite chan struct{}
}

func (c *halfCloseObserver) CloseWrite() error {
	close(c.closedWrite)
	return nil
}

func TestDarwinBridgeHalfClose(t *testing.T) {
	network, peer := net.Pipe()
	defer peer.Close()
	c := &halfCloseObserver{network, make(chan struct{})}
	fd, err := newConn(&server{}, c)
	if err != nil {
		network.Close()
		t.Fatal(err)
	}
	file := os.NewFile(uintptr(fd), "client")
	defer file.Close()

	// The C caller owns the normal blocking endpoint; only its Go peer
	// must be polled, even when EOF happens between a short read and sleep.
	conns.mu.Lock()
	goFD := -1
	for id, registered := range conns.m {
		if registered.c == c {
			goFD = int(id)
			break
		}
	}
	conns.mu.Unlock()
	if goFD < 0 {
		t.Fatal("missing Go-owned bridge endpoint")
	}
	for _, endpoint := range []struct {
		fd          int
		nonblocking bool
	}{{int(fd), false}, {goFD, true}} {
		flags, err := unix.FcntlInt(uintptr(endpoint.fd), syscall.F_GETFL, 0)
		if err != nil {
			t.Fatal(err)
		}
		if (flags&syscall.O_NONBLOCK != 0) != endpoint.nonblocking {
			t.Fatalf("fd %d has unexpected flags %#x", endpoint.fd, flags)
		}
	}
	if err := peer.SetDeadline(time.Now().Add(3 * time.Second)); err != nil {
		t.Fatal(err)
	}
	marker := []byte{0, 255, 17}
	if _, err := file.Write(marker); err != nil {
		t.Fatal(err)
	}
	if err := syscall.Shutdown(int(fd), syscall.SHUT_WR); err != nil {
		t.Fatal(err)
	}
	received := make([]byte, len(marker))
	if _, err := io.ReadFull(peer, received); err != nil || !bytes.Equal(received, marker) {
		t.Fatalf("forwarded request %x, err=%v", received, err)
	}
	select {
	case <-c.closedWrite:
	case <-time.After(3 * time.Second):
		t.Fatal("Go copy did not forward write-side EOF")
	}
	if _, err := peer.Write([]byte{9}); err != nil {
		t.Fatal(err)
	}
	peer.Close()
	timeout := unix.Timeval{Sec: 3}
	if err := unix.SetsockoptTimeval(int(fd), unix.SOL_SOCKET, unix.SO_RCVTIMEO, &timeout); err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(io.LimitReader(file, 2))
	if err != nil || !bytes.Equal(got, []byte{9}) {
		t.Fatalf("reply after request EOF: %x, err=%v", got, err)
	}
}
