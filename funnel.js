// Match the Tailscale CLI's foreground Serve session. The daemon removes this
// configuration when the watcher disconnects, including on process exit.
import { once } from 'node:events'
import { localRequest, readBody } from "./localapi.js"
import { createInterface } from 'node:readline'

function allowsPort(caps, port) {
  for (const cap of Object.keys(caps)) {
    if (!cap.startsWith('https://tailscale.com/cap/funnel-ports?')) continue
    const items = new URL(cap).searchParams.get('ports')?.split(',') ?? []
    if (items.some(item => {
      if (!/^\d+(?:-\d+)?$/.test(item)) return false
      const [first, last = first] = item.split('-').map(Number)
      return last <= 65535 && port >= first && port <= last
    })) return true
  }
  return false
}

export async function enableFunnel(node, port, localPort) {
  const status = await node.status()
  const domain = status.CertDomains?.[0]
  const caps = status.Self?.CapMap ?? {}
  if (!domain || !Object.hasOwn(caps, 'https'))
    throw new Error('Tailscale Funnel requires HTTPS certificates enabled for this machine')
  if (!Object.hasOwn(caps, 'funnel') || !allowsPort(caps, port))
    throw new Error(`The tailnet policy must allow Funnel on port ${port} for this machine`)

  const local = await node.loopback()
  const watcher = await localRequest(local, 'watch-ipn-bus?mask=2') // ipn.NotifyInitialState
  const notifications = createInterface({ input: watcher })
  try {
    const [line] = await Promise.race([
      once(notifications, 'line'),
      new Promise((_, reject) => watcher.once('close', () => reject(new Error('Funnel session closed')))),
    ])
    // The first line establishes the session. Drain later notifications to
    // keep it subscribed until the caller releases it.
    notifications.close()
    watcher.on('error', () => watcher.destroy())
    watcher.resume()
    const { SessionID } = JSON.parse(line)
    if (!SessionID) throw new Error('Tailscale LocalAPI did not return a Funnel session ID')
    const previous = await localRequest(local, 'serve-config')
    const config = JSON.parse(await readBody(previous)) ?? {}
    config.Foreground ??= {}
    config.Foreground[SessionID] = {
      TCP: { [port]: { TCPForward: `127.0.0.1:${localPort}`, TerminateTLS: domain } },
      AllowFunnel: { [`${domain}:${port}`]: true },
    }
    const updated = await localRequest(local, 'serve-config', { body: config, etag: previous.headers.etag })
    await readBody(updated)
    if (watcher.destroyed) throw new Error('Funnel session closed during startup')
    return { domain, watcher }
  } catch (error) {
    watcher.destroy()
    throw error
  }
}
