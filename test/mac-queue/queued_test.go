// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package main

import (
	"testing"

	"github.com/tailscale/libtailscale/tsnetctest"
	"golang.org/x/sys/unix"
)

func TestQueuedListeners(t *testing.T) {
	tsnetctest.RunTestQueuedListeners(t, func(t *testing.T, fd int) func() bool {
		t.Helper()
		listeners.mu.Lock()
		defer listeners.mu.Unlock()
		for cfd, l := range listeners.m {
			if int(cfd) != fd {
				continue
			}
			goFD := l.fd
			var before unix.Stat_t
			if err := unix.Fstat(goFD, &before); err != nil {
				t.Fatal(err)
			}
			return func() bool {
				listeners.mu.Lock()
				registered := listeners.m[cfd] == l
				listeners.mu.Unlock()
				var after unix.Stat_t
				err := unix.Fstat(goFD, &after)
				if err != nil && err != unix.EBADF {
					t.Fatal(err)
				}
				// A different file may already occupy the original fd.
				return !registered && (err == unix.EBADF || before.Dev != after.Dev || before.Ino != after.Ino)
			}
		}
		t.Fatalf("listener %d missing immediately after listen", fd)
		return nil
	})
}
