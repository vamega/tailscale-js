// Socketpair-only comparison for Darwin. Run once with and without -nonblock.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"io"
	"os"
	"runtime"
	"sync/atomic"
	"syscall"
	"time"
)

func main() {
	poller := flag.Bool("nonblock", false, "let os.NewFile register the Go side with kqueue")
	n := flag.Int("n", 8192, "pairs")
	flag.Parse()
	missed := 0
	for i := 0; i < *n; i++ {
		bad, err := exchange(*poller, i)
		if err != nil {
			panic(err)
		}
		if bad {
			missed++
			if missed == 3 {
				break
			}
		}
	}
	fmt.Printf("nonblock=%v missed=%d\n", *poller, missed)
	if missed != 0 {
		os.Exit(1)
	}
}

func exchange(nonblock bool, i int) (bool, error) {
	p, err := syscall.Socketpair(syscall.AF_UNIX, syscall.SOCK_STREAM, 0)
	if err != nil {
		return false, err
	}
	// Try both address orders: the Darwin AF_UNIX lock order depends on
	// the kernel socket addresses, and one side drops its lock in pru_rcvd.
	if i&1 != 0 {
		p[0], p[1] = p[1], p[0]
	}
	c := os.NewFile(uintptr(p[0]), "client")
	defer c.Close()
	if nonblock {
		if err := syscall.SetNonblock(p[1], true); err != nil {
			return false, err
		}
	}
	r := os.NewFile(uintptr(p[1]), "bridge")
	defer r.Close()
	gotData := atomic.Bool{}
	ready := make(chan struct{})
	done := make(chan error, 1)
	go func() {
		var marker [2]byte
		close(ready)
		_, err := io.ReadFull(r, marker[:])
		if err != nil || !bytes.Equal(marker[:], []byte{0xeb, 0x02}) {
			done <- fmt.Errorf("marker %x: %v", marker, err)
			return
		}
		gotData.Store(true)
		n, err := r.Read(marker[:])
		if err != io.EOF || n != 0 {
			done <- fmt.Errorf("expected EOF; got %d %v", n, err)
			return
		}
		done <- nil
	}()
	<-ready
	if _, err := c.Write([]byte{0xeb, 0x02}); err != nil {
		return false, err
	}
	// Place the FIN around the bridge's next read, varying the overlap.
	if i%3 != 0 {
		for !gotData.Load() {
			runtime.Gosched()
		}
	}
	if i%5 == 0 {
		runtime.Gosched()
	}
	if err = syscall.Shutdown(p[0], syscall.SHUT_WR); err != nil {
		return false, err
	}
	select {
	case err = <-done:
		return false, err
	case <-time.After(500 * time.Millisecond):
		var b [1]byte
		n, _, peek := syscall.Recvfrom(p[1], b[:], syscall.MSG_PEEK|syscall.MSG_DONTWAIT)
		fmt.Fprintf(os.Stderr, "blocked read after shutdown at pair %d; non-consuming peer probe n=%d err=%v\n", i, n, peek)
		c.Close()
		select {
		case err = <-done:
			return true, err
		case <-time.After(3 * time.Second):
			return true, fmt.Errorf("blocked after full close")
		}
	}
}
