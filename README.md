# tailscale-js

Run a Tailscale machine inside a Node.js or Bun process. The same POSIX Node-API addon calls the official libtailscale C API on both runtimes. Each `TailscaleNode` owns a tsnet instance with its own machine identity, listeners and connections.

## Build

From a standalone checkout on Linux, enter the pinned devshell and build. With a configured direnv hook, `direnv allow` activates the same default shell.

```sh
nix develop path:./nix
npm ci --ignore-scripts
npm run build
```

This builds `build/tailscale.node` for the current OS and architecture. The devshell pins libtailscale so developers, CI and packaged builds can reproduce a known combination of headers, implementation and Go dependencies. At runtime the addon loads a shared library and resolves its required C symbols. A different build must provide compatible signatures, ownership and behavior for those functions. Checking the symbols catches missing functions. Run the integration suite when changing the library.

Outside the shell, set `NODE_INCLUDE_DIR` to the directory containing `node_api.h` and `LIBTAILSCALE_INCLUDE_DIR` to the directory containing `tailscale.h`. The default npm archive ships native source. Build it in the installed package directory or set `TAILSCALE_JS_ADDON_PATH` to the absolute path of a prebuilt addon.

The loader selects the first applicable libtailscale when it first opens a node:

1. A nonempty `LIBTAILSCALE_SO_PATH`, then `LIBTAILSCALE_PATH`. Either can point to a Nix store library.
2. A `libtailscale.so` (Linux) or `libtailscale.dylib` (macOS) beside the selected `.node` addon.
3. The same filename in the platform dynamic linker's search path.

An invalid override or broken sidecar reports its path and stops the load. Set the environment before starting the process, including its workers.

Workers that use the same loaded addon share its choice. A missing file can be supplied and retried. Once a Go shared library has loaded, its runtime may have active threads. An image missing required symbols stays loaded and reports the missing symbol on subsequent attempts. Restart with the corrected library in that case.

Select another Node major with `nix develop path:./nix#node22`, `#node24` or `#node26`. The lockfile records the native source and toolchain, including Bun. For a historical Bun, select a compatible nixpkgs snapshot using `--override-input runtimes github:NixOS/nixpkgs/<revision>`. When that runtime uses an older libc, pin `nixpkgs` itself to a compatible toolchain and build the native artifacts there. Mixing a new native binary with an older loader can fail before JavaScript starts. Changing the Go dependency tree may also require updating the native derivation's vendor hash and Go toolchain.

The packaged native library includes a backport of James Yong’s connection cleanup fix for descriptor reuse. If the operating system has no descriptors left for a new bridge, the library closes the tailnet connection it had already opened. The source builder, Nix, Docker’s default build and the Debian archive use the same pinned commit of [vamega/libtailscale on Tailscale](https://github.com/vamega/libtailscale/tree/Tailscale). The fixes and their native regression tests live in that fork. The upstream candidate jobs and Docker builds that select a different revision exercise pristine sources. Selecting a shared library with `LIBTAILSCALE_SO_PATH` loads that file directly. [Upstream change and regression test](https://github.com/tailscale/libtailscale/pull/69)

To build the pinned native library on Linux or macOS, use the fork revision recorded in the included Nix lockfile. From the binding directory, with Node or Bun and the native build toolchain installed:

```sh
git clone --branch Tailscale https://github.com/vamega/libtailscale.git ../libtailscale
git -C ../libtailscale checkout --detach "$(node -p 'JSON.parse(require("fs").readFileSync("nix/flake.lock")).nodes.libtailscale.locked.rev')"
bash scripts/build-libtailscale.sh ../libtailscale build/native --test
export LIBTAILSCALE_INCLUDE_DIR="$PWD/build/native"
export LIBTAILSCALE_LICENSE="$PWD/build/native/LICENSE"
# Use libtailscale.dylib on macOS.
export LIBTAILSCALE_SO_PATH="$PWD/build/native/libtailscale.so"
npm run build
```

## Runtime and upstream compatibility

The Linux compatibility matrix starts at Node 22.0.0 and Bun 1.4.4. On Linux x64, Bun 1.4.2 and 1.4.3 hung while terminating a worker with an outstanding native accept. Bun 1.4.4 completed that regression test and the full suite.

On macOS arm64, the unmodified `da5e102` libtailscale can lose queued bytes when a peer half-closes before its socket descriptor reaches the receiving application. The packaged Darwin build retains descriptors across that handoff while allowing a listener to queue multiple connections. The Go side of each Darwin bridge uses a pollable socket so a peer’s write-half close reaches the application even when it keeps reading. With `--test`, the source builder exercises queued C API transfers, descriptor teardown, incomplete records and bidirectional half-close before installing the library. When updating the pin, use the pristine candidate job to check whether the corresponding fork changes can be retired. [Raw C API reproducer](https://github.com/vamega/tailscale-js/blob/834aa21/test/macos-stream-probe.md)

The GitHub Actions workflow builds a baseline addon on each host and runs it on Node 22.0.0, current 22.x, 24.x and 26.x, the newest Node release, and Bun 1.4.4 and latest. Its runner matrix covers Linux x64, Linux arm64 and macOS arm64. Pushes to main and pull requests exercise the baseline, and a weekly run picks up runtime releases. The Linux Nix job also exercises the standalone pinned shell.

A nightly job resolves upstream libtailscale HEAD to a SHA. If it differs from the recorded official upstream base, Linux x64 and macOS arm64 runners first run the existing addon against that shared library, then recompile against the candidate headers and rerun both runtime suites. A manual dispatch accepts an exact upstream SHA for testing older or newer revisions. To adopt an upstream revision, merge it into the native fork’s Tailscale branch, retire fixes covered by upstream, and run the native regression tests. Update the binding’s `libtailscale` lock input to the reviewed fork commit and its `upstreamSource` input to the corresponding official commit. In a fork, enable Actions and place the workflow on its default branch to activate the schedules.

To run just the packaged macOS baseline, select **darwin_baseline** in the workflow and leave the candidate SHA empty. The pristine macOS candidate separately exercises the raw C API backlog and endpoint teardown checks.

The drop-in check also repeats concurrent peer startup and transfer in fresh Node processes. In local testing of the earlier libtailscale `0f16785` (Tailscale 1.104.5, Go 1.27.3), one Node 26.14 run aborted in the Go runtime during multi-peer startup. The full rerun and three additional peer trials passed, as did the Bun 1.4.4 native suite. The cause remains open.

The companion Nix job packages the candidate with the pinned Nix compiler, libc and release build recipe, then runs real peer transfers on Node and Bun. From the devshell, reproduce its package build with `bash nix/build-candidate.sh /path/to/libtailscale FULL_COMMIT_SHA`. The script vendors dependencies using upstream's committed checksums, prints the dependency hash for a future pin update, and builds the library in a Nix derivation. If upstream needs a newer Go compiler, the Nix job reports the incompatibility while the ordinary runner can still test with upstream's specified Go version.

### Child processes on Linux Node

Node 26.14.0 on Linux x64 intermittently aborted inside Go during enrollment with the pinned library. Local tracing and an independent Go shared library reproduced a conflict with libuv's child watcher. When the watcher starts after Go loads, it can install a `SIGCHLD` handler without `SA_ONSTACK`. A child exit can then run that handler on a small Go stack. The hosted crash had a consistent stack trace. [Hosted failure](https://github.com/vamega/tailscale-js/actions/runs/47603319801/job/145936298150) · [Go signal requirements](https://go.dev/pkg/os/signal/#hdr-Non_Go_programs_that_call_Go_code)

On Linux Node, the first main-thread use of either public API registers an unreferenced libuv child watcher on the main event loop before opening libtailscale. Go sets `SA_ONSTACK` on that existing handler during initialization. The addon checks the handler and flag when it opens the library. The watcher adds no threads, stays active until main-environment cleanup, and survives `process.removeAllListeners('SIGCHLD')`. Node continues to reap its children and a process can exit normally with the watcher's handle open.

**If a worker is the first caller, preload the package on the main thread.** Start the application with `node --import=tailscale-js/preload app.mjs`, or run `await import("tailscale-js/preload")` on the main thread before starting workers. The preload prepares the addon without opening the Go library. Workers must use the same addon file as the main thread. A worker that calls first without this setup receives an error before Go loads. Existing applications that use libtailscale only from a worker need this startup change.

Prepare the watcher before loading other Go shared libraries or starting workers that install their own signal watchers. The addon rejects an already-loaded libtailscale and rejects inherited ignored/custom dispositions or a child watcher it cannot associate with the main loop. Applications with native signal handlers must preserve the libuv registration for the lifetime of Go. Additional Go libraries and native handlers are under the host application's control. The binding handles `SIGCHLD` only. For other signals, including `SIGTERM`, the host must follow Go's signal requirements when adding or replacing handlers. Hosts requiring independent control over these dispositions can run the binding in a separate process.

Run `bash test/signals/run.sh` in the Linux devshell to check ordinary startup, worker-first use and teardown, late child reaping and rejection of incompatible host configurations.

### Qualify a dependency update

To check a specific libtailscale commit before changing the baseline, enter its full SHA in the workflow's **Run workflow** form, or use the fork's CLI command:

```sh
gh workflow run compatibility.yml --repo vamega/tailscale-js --ref main -f libtailscale_sha=FULL_COMMIT_SHA
```

A failing drop-in check with a passing header rebuild means existing addons need investigation before consumers can switch libraries. For a Nix-only failure, check the candidate's required Go version and vendor hash in the job log. After qualifying a revision, update the lock and vendor hash together, then run the main matrix against the new baseline. When changing runtime support, exercise the oldest promised Node and Bun versions and update the engines, workflow and documented minimums together. [Hosted compatibility runs](https://github.com/vamega/tailscale-js/actions/workflows/compatibility.yml)

## Bundle a native npm archive

Run `node tools/pack-native.mjs ./dist` in this checkout after building the addon. It writes a target-specific archive alongside any source archive. Install it with `npm install ./dist/<archive>.tgz` or `bun add ./dist/<archive>.tgz`. It contains the same JS, TypeScript declarations and native source, plus the addon, an adjacent libtailscale, its SHA-256 and its license. The consumer can install offline with lifecycle scripts disabled. The library path override still takes precedence. To package a custom libtailscale build, set `LIBTAILSCALE_SO_PATH` and `LIBTAILSCALE_LICENSE` to its shared object and license.

The filename and npm manifest identify the build host's OS, architecture and Linux libc family. Native libraries also require a compatible ABI and dynamic loader. Nix-built archives can refer to their Nix store closure. For broadly distributed binaries, build on the oldest supported target image and test the exact archive there and on newer targets. The packaged edition is marked private to prevent accidental publication over the source package. To exercise fresh npm and Bun installations locally, run `bash test/package/install.sh`.

The Debian CI job builds one Linux x64 archive on Bookworm. Clean Bookworm and Trixie containers verify that archive's SHA-256, install it offline, and run the native tests on Node and Bun, including traffic between two private peers. This checks the distribution users would actually install across two glibc versions. [Debian archive portability](https://github.com/vamega/tailscale-js/actions/workflows/portable-archive.yml)

## Docker base image

For a Bun container base with both native libraries, run `docker build -t tailscale-js-native .`. The default revision comes from `nix/flake.lock`. Pass `--build-arg LIBTAILSCALE_REV=<upstream-commit>` to build against a different libtailscale revision.

## Use a machine

```js
import { TailscaleNode } from "tailscale-js"

const node = new TailscaleNode({
  dir: "./tailnet-state",
  hostname: "echo",
  authKey: process.env.TS_AUTHKEY,
})

try {
  await node.up()
  console.log(await node.ips())
  const listener = await node.listen(":4321")
  const connection = await listener.accept()
  console.log("peer", connection.tailnetRemoteAddress)
  // Echo until the peer closes its write side.
  await new Promise((resolve, reject) => {
    connection.once("close", resolve)
    connection.once("error", reject)
    connection.pipe(connection)
  })
} finally {
  await node.close()
}
```

Construction configures the machine locally. The first network operation starts tsnet. Call and await `close()` when finished.

Use a private directory for persistent state. Reusing it reconnects the same machine. Set `ephemeral: true` for temporary registrations. Other options are `controlURL` for an alternate control server and `logFD` for a backend diagnostic output descriptor (`-1` discards those diagnostics). tsnet also writes user-facing startup messages to stderr, including interactive login URLs when needed.

- `start()` starts the backend. `up()` waits until the machine is usable. `close()` shuts down the node, listeners and active streams.
- `listen(address[, network])` returns a tailnet listener. Keep one `accept()` pending at a time. Each accept resolves to a Node-compatible `net.Socket` with a `tailnetRemoteAddress`. Calling `listener.close()` rejects any pending accept.
- `dial(address[, network])` returns a socket to a tailnet endpoint. The network string is passed to libtailscale. The default is `tcp`, which the integration suites exercise. Its socketpair interface carries byte streams and supports binary data, backpressure and TCP half-closes.
- `status()` returns the parsed Tailscale backend status. `ips()` returns the assigned addresses. `loopback()` returns `address`, `proxyCredential` and `localAPICredential` for the authenticated tsnet SOCKS5 and LocalAPI endpoint. Treat those credentials as secrets.

## Bun HTTP server compatibility

```js
import Tailscale from "tailscale-js"

const server = await Tailscale.serve({
  tailscale: { hostname: "hello", dir: "./tailnet-state", ephemeral: false, port: 1999 },
  fetch: () => new Response("hello from the tailnet"),
})
// Later, release the HTTP server and its embedded node.
await server.stop(true)
```

`Tailscale.serve` accepts Bun HTTP handlers and routes. The existing Bun convenience API uses `tailscale.auth_key` and `tailscale.control_url`. `Tailscale.funnel` explicitly enables public HTTPS via the node's LocalAPI and requires the tailnet to permit Funnel. The OpenCode integration uses a private listener.

## Moving from 0.4

Build the Node-API addon and use the matching upstream libtailscale shared library. This replaces the old `get-libtailscale` downloader, which fetched a fork with a different ABI. Both runtimes now use the common package entry point. Bun compiled applications can remove the old `tailscale_worker` entry from their build and point the native loader at the addon and shared library.

## Low-level binding

`tailscale-js/libtailscale` exposes synchronous C-style functions with the existing `{ success, value | error }` result convention. Call blocking operations on a dedicated worker. On Linux Node, start the main thread with `--import=tailscale-js/preload` if the worker makes the first call. Keep a handle on one thread, transfer each connection fd to exactly one owner, and release raw listener/connection descriptors with `fs.closeSync` if they have not been given to a socket. Shut down machine handles with `tailscale_close`. The fork-specific Funnel listener has no matching official symbol. Use the Bun `funnel()` adapter for that facility.

## Test

Inside the devshell, run `npm ci --ignore-scripts`, `npm run build`, `npm test` and `npm run test:bun`. The suites start a loopback coordination server, DERP relay, STUN endpoint and real tsnet peers with temporary identities. They need local sockets. Enrollment and traffic use this private fixture with no personal Tailscale account or auth key.

Each runtime runs 40 examples of each Hegel property.

- Generate operations on two independently opened listeners, including pending accepts, close and rebind.
- Send a fragmented request and a separate reply written after EOF, using offset buffer views and IPv4/IPv6.
- Poll two raw listeners as a v0.4 consumer would. Each returned connection descriptor must belong to the selected listener and identify its sender, including when several connections queue before a poll. Run this check with `node --test test/raw.test.mjs` or `bun test ./test/raw.test.mjs`. [Original polling loop](https://github.com/mastermakrela/tailscale-js/blob/adb165fdc7d681b8132d3261e2ab82d1eb0893d1/src/tailscale_worker.ts#L191-L207)

Set `HEGEL_SEED` to repeat a run. When a property fails, Hegel prints the minimized example and its replay instructions.

For native failure checks on Linux with GCC, run these commands:

```sh
bash test/sanitizers/run.sh node
bash test/sanitizers/run.sh bun
bash test/sanitizers/run.sh bun-memory
```

Node exercises addon failures and worker teardown with AddressSanitizer, LeakSanitizer and UndefinedBehaviorSanitizer. Bun exercises the same failure paths with UBSan. Its separate memory suite uses ASan during real peer traffic and explicitly invokes LSan after terminating workers with pending accepts. It first verifies both detectors against deliberate faults. An explicit checkpoint matters because Bun can exit without running LSan's normal exit hook. GCC ASan encounters an internal alternate-stack error on Bun's C++ exception paths, which stay in the UBSan suite. Use Go heap profiles separately to measure retained allocations inside tsnet.
