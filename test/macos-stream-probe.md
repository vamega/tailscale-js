# macOS queued socket experiment

On macOS 15 arm64, libtailscale at `da5e102031f151a30e3534766ac23a903cc6f79d` can return EOF on a newly accepted socket that already received application bytes. The problem reproduced with Node 22.0.0, current Node 22 and Node 26. A probe immediately before constructing a JavaScript socket observed zero queued bytes and EOF from `recv(MSG_PEEK | MSG_DONTWAIT)`. Go reported successfully copying the bytes to its socketpair. [Three runtime versions](https://github.com/vamega/tailscale-js/actions/runs/47602131204) · [Kernel peek before socket adoption](https://github.com/vamega/tailscale-js/actions/runs/47602654318)

## Reproduce

Run `python3 test/queued-ownership.py` on macOS. The standalone program passes Unix socket descriptors through `SCM_RIGHTS`, writes markers and half-closes the peers. Unrelated sockets close while other descriptors remain queued. The first experiment closes each sender-side descriptor directly after `sendmsg`. The second retains it until `recvmsg` installs the receiver's copy. On the hosted machine the first experiment lost bytes and the second preserved every byte in both directions across 192 transfers. Apple's XNU source shows how its Unix descriptor garbage collector can flush the receive queues of sockets whose only references are in messages. [XNU collector](https://github.com/apple-oss-distributions/xnu/blob/xnu-11417.140.69/bsd/kern/uipc_usrreq.c#L2571-L2618)

The real-peer regression in `test/fixtures/raw-peers.mjs` sends three bytes before calling `tailscale_accept`. Closing unrelated Unix connections while the listener is readable reproduces the loss in the raw C API. The source and receiver compare exact bytes, including a zero and an octet above 127. [Raw fixture](https://github.com/vamega/tailscale-js/blob/ad5a75e/test/fixtures/raw-peers.mjs)

## Results and limits of the source change

On one runner, the unmodified library lost all three raw marker bytes on the first attempt and all seven bytes of a concurrent high-level echo. The experimental Darwin-only patch in `test/receive-ack.patch` passed eight queued raw marker exchanges and eight runs of the 24-stream peer suite, totaling 192 concurrent-test streams. The fragmented request and post-FIN reply property passed. The listener-generation property still timed out waiting for its marker. [Host run and logs](https://github.com/vamega/tailscale-js/actions/runs/47603550910)

A preliminary instrumented run of the same acknowledgement design completed 17 further 24-stream tests. Its 18th test exceeded 90 seconds and the runner had to be canceled. [Preliminary run](https://github.com/vamega/tailscale-js/actions/runs/47603085251)

The patch validates a cause of the empty reads. It holds one sender descriptor until the corresponding accept acknowledges receipt. This serializes deliveries per listener. The tsnet listener can reject additional incoming connections when the accept loop stalls. A production change needs to preserve the existing backlog, retire each outstanding sender reference at the matching receipt, and release outstanding references when the node or listener closes or a receive fails partway through. The listener-generation timeout requires a separate diagnosis. [Tested experimental patch](https://github.com/vamega/tailscale-js/blob/ad5a75e/test/receive-ack.patch)
