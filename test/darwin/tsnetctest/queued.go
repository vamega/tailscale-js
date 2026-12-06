// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package tsnetctest

/*
#include <stdlib.h>
#include "../tailscale.h"
*/
import "C"

import (
	"bytes"
	"errors"
	"io"
	"net/http/httptest"
	"os"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
	"unsafe"

	"golang.org/x/sys/unix"
	"tailscale.com/net/netns"
	"tailscale.com/tstest/integration"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

// RunTestQueuedListeners calls the public C API. released captures the Go
// listener endpoint so the test can detect it being closed independently of
// the caller-owned raw descriptor.
func RunTestQueuedListeners(t *testing.T, released func(*testing.T, int) func() bool) {
	netns.SetEnabled(false)
	t.Cleanup(func() { netns.SetEnabled(true) })
	control := &testcontrol.Server{DERPMap: integration.RunDERPAndSTUN(t, logger.Discard, "127.0.0.1")}
	control.HTTPTestServer = httptest.NewServer(control)
	t.Cleanup(control.HTTPTestServer.Close)

	cstr := func(s string) *C.char {
		p := C.CString(s)
		t.Cleanup(func() { C.free(unsafe.Pointer(p)) })
		return p
	}
	check := func(t *testing.T, s C.tailscale, op string, rc C.int) {
		t.Helper()
		if rc != 0 {
			var msg [256]C.char
			C.tailscale_errmsg(s, &msg[0], 256)
			t.Fatalf("%s: rc=%d: %s", op, rc, C.GoString(&msg[0]))
		}
	}
	newNode := func() (C.tailscale, func()) {
		dir := t.TempDir()
		s := C.tailscale_new()
		open := true
		closeNode := func() {
			if open {
				open = false
				check(t, s, "close", C.tailscale_close(s))
			}
		}
		t.Cleanup(closeNode)
		check(t, s, "set_dir", C.tailscale_set_dir(s, cstr(dir)))
		check(t, s, "set_control_url", C.tailscale_set_control_url(s, cstr(control.HTTPTestServer.URL)))
		check(t, s, "set_logfd", C.tailscale_set_logfd(s, -1))
		check(t, s, "up", C.tailscale_up(s))
		return s, closeNode
	}
	server, closeServer := newNode()
	client, _ := newNode()
	var ips [128]C.char
	check(t, server, "getips", C.tailscale_getips(server, &ips[0], 128))
	ip, _, _ := strings.Cut(C.GoString(&ips[0]), ",")
	tcp := cstr("tcp")

	for index, mode := range []string{"accept", "concurrent-accept", "close-listener", "close-server"} {
		t.Run(mode, func(t *testing.T) {
			var l C.tailscale_listener
			port := ":" + strconv.Itoa(8311+index)
			check(t, server, "listen", C.tailscale_listen(server, tcp, cstr(port), &l))
			listenerReleased := released(t, int(l))
			listener := os.NewFile(uintptr(l), "listener")
			t.Cleanup(func() { listener.Close() })

			const count = 8
			clients := make([]*os.File, count)
			addr := cstr(ip + port)
			for i := range clients {
				var fd C.tailscale_conn
				check(t, client, "dial", C.tailscale_dial(client, tcp, addr, &fd))
				f := queuedFile(t, int(fd))
				clients[i] = f
				if _, err := f.Write([]byte{byte(i)}); err != nil {
					t.Fatal(err)
				}
				if err := unix.Shutdown(int(fd), unix.SHUT_WR); err != nil {
					t.Fatal(err)
				}
			}
			queuedReadable(t, int(l))

			if mode == "accept" || mode == "concurrent-accept" {
				// tsnet gives each incoming flow one second to reach its Go
				// listener. Pausing the C application must leave the producer
				// free to enqueue the other incoming connections.
				time.Sleep(1500 * time.Millisecond)
				type accepted struct {
					fd C.tailscale_conn
					rc C.int
				}
				results := make(chan accepted, count)
				accept := func() {
					var result accepted
					result.rc = C.tailscale_accept(l, &result.fd)
					results <- result
				}
				if mode == "concurrent-accept" {
					var workers sync.WaitGroup
					for range clients {
						workers.Go(accept)
					}
					t.Cleanup(func() {
						// Wake any blocked recvmsg if a check failed early and
						// reclaim fds returned after the test stopped reading.
						unix.Shutdown(int(l), unix.SHUT_RDWR)
						workers.Wait()
						close(results)
						for result := range results {
							if result.rc == 0 {
								unix.Close(int(result.fd))
							}
						}
					})
				}
				seen := make(map[byte]bool)
				for range clients {
					if mode == "accept" {
						queuedReadable(t, int(l))
						accept()
					}
					var result accepted
					select {
					case result = <-results:
					case <-time.After(5 * time.Second):
						t.Fatal("timed out waiting for queued accept")
					}
					check(t, server, "accept", result.rc)
					f := queuedFile(t, int(result.fd))
					b, err := io.ReadAll(io.LimitReader(f, 2))
					if err != nil || len(b) != 1 || int(b[0]) >= count || seen[b[0]] {
						t.Fatalf("unexpected queued request %x, err=%v; seen=%v", b, err, seen)
					}
					seen[b[0]] = true
					if _, err := f.Write(b); err != nil {
						t.Fatal(err)
					}
					if err := f.Close(); err != nil {
						t.Fatal(err)
					}
				}
				for i, f := range clients {
					b, err := io.ReadAll(io.LimitReader(f, 2))
					if err != nil || !bytes.Equal(b, []byte{byte(i)}) {
						t.Fatalf("client %d received %x, err=%v", i, b, err)
					}
				}
				return
			}

			if mode == "close-server" {
				closeServer()
			} else if err := listener.Close(); err != nil {
				t.Fatal(err)
			}
			deadline := time.Now().Add(5 * time.Second)
			for !listenerReleased() {
				if time.Now().After(deadline) {
					t.Fatalf("listener %d still registered or Go endpoint still open after %s with queued streams", l, mode)
				}
				time.Sleep(10 * time.Millisecond)
			}
			// After a node close the application still owns its listener fd
			// and must release any unread rights the kernel queued on it.
			if mode == "close-server" {
				// The remote TCP stack can take time to detect a peer that
				// shut down completely. Check cancellation locally above.
				listener.Close()
				return
			}
			for i, f := range clients {
				var b [1]byte
				n, err := f.Read(b[:])
				if n != 0 || !(errors.Is(err, io.EOF) || errors.Is(err, unix.ECONNRESET)) {
					t.Fatalf("client %d still open after %s: n=%d err=%v", i, mode, n, err)
				}
			}
		})
	}
}

func queuedFile(t *testing.T, fd int) *os.File {
	t.Helper()
	f := os.NewFile(uintptr(fd), "connection")
	t.Cleanup(func() { f.Close() })
	timeout := unix.Timeval{Sec: 5}
	if err := unix.SetsockoptTimeval(fd, unix.SOL_SOCKET, unix.SO_RCVTIMEO, &timeout); err != nil {
		t.Fatal(err)
	}
	return f
}

func queuedReadable(t *testing.T, fd int) {
	t.Helper()
	fds := []unix.PollFd{{Fd: int32(fd), Events: unix.POLLIN}}
	for {
		n, err := unix.Poll(fds, 5000)
		if err == unix.EINTR {
			continue
		}
		if err != nil || n != 1 || fds[0].Revents&unix.POLLIN == 0 {
			t.Fatalf("listener %d: poll=%d revents=%d err=%v", fd, n, fds[0].Revents, err)
		}
		return
	}
}
