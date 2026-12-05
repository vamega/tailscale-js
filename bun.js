import { mkdtemp, rm } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { TailscaleNode } from './node.js'
import { enableFunnel } from './funnel.js'

function tailnetPort(value) {
  const raw = String(value).replace(/^:/, '')
  if (!/^\d+$/.test(raw) || Number(raw) < 1 || Number(raw) > 65535)
    throw new RangeError('Expected a tailnet port between 1 and 65535')
  return Number(raw)
}

function forward(peer, path, sockets) {
  const local = connect({ path, allowHalfOpen: true })
  sockets.add(peer)
  sockets.add(local)
  for (const [source, target] of [[peer, local], [local, peer]]) {
    source.once('error', () => target.destroy())
    source.once('close', () => {
      sockets.delete(source)
      if (!source.readableEnded) target.destroy()
    })
    source.pipe(target)
  }
}

async function start(options, isFunnel) {
  if (!globalThis.Bun?.serve) throw new Error('serve() and funnel() require Bun. Use TailscaleNode in Node.js.')
  const { hostname, port, tailscale = {}, static: legacyRoutes, ...http } = options
  if (legacyRoutes && !http.routes) http.routes = legacyRoutes
  if (!http.routes && !http.fetch) http.fetch = () => new Response(null, { status: 404 })
  for (const key of ['unix', 'fd', 'reusePort', 'ipv6Only', 'tls']) delete http[key]
  const remotePort = tailnetPort(tailscale.port ?? port ?? (isFunnel ? 443 : 1999))
  if (isFunnel && ![443, 8443, 10000].includes(remotePort))
    throw new RangeError('Tailscale Funnel supports ports 443, 8443 and 10000')
  const node = new TailscaleNode({
    dir: tailscale.dir,
    hostname: tailscale.hostname ?? hostname ?? 'tailscale-js',
    ephemeral: tailscale.ephemeral ?? true,
    authKey: tailscale.auth_key,
    controlURL: tailscale.control_url,
  })
  const sockets = new Set()
  let directory, listener, watcher, stopLocal, closing
  function stop(force = false) {
    if (force) for (const socket of sockets) socket.destroy()
    if (!closing) closing = Promise.resolve().then(async () => {
      watcher?.destroy()
      try {
        listener?.close()
        await stopLocal?.(force)
      } finally {
        try { await node.close() }
        finally { if (directory) await rm(directory, { force: true, recursive: true }) }
      }
    })
    return closing
  }
  try {
    await node.up()
    let endpoint
    if (isFunnel) endpoint = { hostname: '127.0.0.1', port: 0 }
    else {
      directory = await mkdtemp(join(tmpdir(), 'tailscale-js-http-'))
      endpoint = { unix: join(directory, 'http.sock') }
    }
    const server = Bun.serve({ ...http, ...endpoint })
    stopLocal = server.stop.bind(server)
    Object.defineProperties(server, {
      stop: { value: stop },
      [Symbol.dispose]: { value: () => { void stop(true).catch(console.error) } },
      [Symbol.asyncDispose]: { value: () => stop(true) },
    })
    if (isFunnel) {
      const active = await enableFunnel(node, remotePort, server.port)
      watcher = active.watcher
      watcher.once('close', () => { void stop(true).catch(console.error) })
      console.info(`https://${active.domain}${remotePort === 443 ? '' : ':' + remotePort}`)
    } else {
      listener = await node.listen(':' + remotePort)
      const ips = await node.ips()
      for (const ip of ips) console.info(`http://${ip.includes(':') ? '[' + ip + ']' : ip}:${remotePort}`)
      const name = process.env.LIBTAILSCALE_TAILNET_NAME
      if (name) console.info(`http://${tailscale.hostname ?? hostname ?? 'tailscale-js'}.${name}.ts.net:${remotePort}`)
      async function accept() {
        while (!closing) {
          const peer = await listener.accept()
          if (closing) peer.destroy()
          else forward(peer, endpoint.unix, sockets)
        }
      }
      void accept().catch(async error => {
        if (closing) return
        console.error(error)
        await stop(true)
      }).catch(console.error)
    }
    return server
  } catch (error) {
    await stop(true)
    throw error
  }
}

export const serve = options => start(options, false)
export const funnel = options => start(options, true)
export default { serve, funnel }
