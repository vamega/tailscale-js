// Copyright (c) Tailscale Inc & AUTHORS
// SPDX-License-Identifier: BSD-3-Clause

package main

import (
	"bytes"
	"syscall"
	"testing"
)

// An fd can arrive with the first bytes of a listener record even when the
// rest of the remote address has yet to arrive. Failure must release that fd.
func TestReceiveConnShortRecord(t *testing.T) {
	for _, complete := range []bool{false, true} {
		name := "interrupted"
		if complete {
			name = "complete"
		}
		t.Run(name, func(t *testing.T) {
			control, err := socketpair()
			if err != nil {
				t.Fatal(err)
			}
			defer syscall.Close(control[0])
			defer syscall.Close(control[1])
			connection, err := socketpair()
			if err != nil {
				t.Fatal(err)
			}
			defer syscall.Close(connection[0])
			// Keep the sender-side descriptor alive until receiveConn returns.
			defer func() {
				if connection[1] >= 0 {
					syscall.Close(connection[1])
				}
			}()
			record := bytes.Repeat([]byte{0xa5}, listenAddrLen)
			if err := syscall.Sendmsg(control[0], record[:1], syscall.UnixRights(connection[1]), nil, 0); err != nil {
				t.Fatal(err)
			}
			if complete {
				if n, err := syscall.Write(control[0], record[1:]); n != len(record)-1 || err != nil {
					t.Fatalf("tail write: %d, %v", n, err)
				}
			}
			if err := syscall.Shutdown(control[0], syscall.SHUT_WR); err != nil {
				t.Fatal(err)
			}
			var received [listenAddrLen]byte
			fd, err := receiveConn(control[1], received[:])
			if complete {
				if err != nil {
					t.Fatal(err)
				}
				defer syscall.Close(fd)
				if !bytes.Equal(received[:], record) {
					t.Fatalf("wrong record: %x", received)
				}
				return
			}
			if err == nil {
				syscall.Close(fd)
				t.Fatal("accepted an incomplete address record")
			}
			syscall.Close(connection[1])
			connection[1] = -1
			if err := syscall.SetNonblock(connection[0], true); err != nil {
				t.Fatal(err)
			}
			var b [1]byte
			if n, err := syscall.Read(connection[0], b[:]); n != 0 || err != nil {
				t.Fatalf("fd installed for the incomplete record is still held: read %d, %v", n, err)
			}
		})
	}
}
