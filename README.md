# tailscale-js

Run a Tailscale machine inside a Node.js or Bun process. The same POSIX Node-API addon calls the official libtailscale C API on both runtimes. Each `TailscaleNode` owns a tsnet instance with its own machine identity, listeners and connections.

## Build

From the workspace root, enter `nix develop path:./nix` (or use `direnv allow`) and run:

```sh
cd tailscale-js
npm run build
```

This builds `build/tailscale.node` for the current OS and architecture. The devshell provides the Node headers, C++17 compiler, and libtailscale at commit `da5e102031f151a30e3534766ac23a903cc6f79d`. Outside the shell, point `NODE_INCLUDE_DIR` at the directory containing `node_api.h`, `LIBTAILSCALE_INCLUDE_DIR` at the directory containing `tailscale.h`, and `LIBTAILSCALE_SO_PATH` at the matching shared library. The addon loader also accepts `LIBTAILSCALE_PATH`. Package archives contain native source; build the addon in the installed package directory or point `TAILSCALE_JS_ADDON_PATH` at an absolute path to an already-built addon. Compiled Bun applications can use the same two path variables to load external sidecars.

The native code targets Linux and macOS. The workspace provides a Linux development and test environment.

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

`tailscale-js/libtailscale` exposes synchronous C-style functions with the existing `{ success, value | error }` result convention. Call blocking operations on a dedicated worker. Keep a handle on one thread, transfer each connection fd to exactly one owner, and release raw listener/connection descriptors with `fs.closeSync` if they have not been given to a socket. Shut down machine handles with `tailscale_close`. The fork-specific Funnel listener has no matching official symbol. Use the Bun `funnel()` adapter for that facility.

## Test

Inside the devshell, run `npm test` and `npm run test:bun` after building the addon. The suites start a local control server and real tsnet peers. They require permission to open TCP and UDP sockets on loopback. No personal Tailscale account or auth key is required.
