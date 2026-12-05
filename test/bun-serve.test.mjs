import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startControl } from './fixtures/control.mjs'

process.env.TS_NO_LOGS_NO_SUPPORT = 'true'
const { default: Tailscale, TailscaleNode } = await import('tailscale-js')

test('Bun serve and funnel validate the requested port before node creation', async () => {
  if (!process.versions.bun) {
    await assert.rejects(Tailscale.serve({}), /Bun/)
    return
  }
  await assert.rejects(Tailscale.serve({ tailscale: { port: ':12x' } }), /port/)
  await assert.rejects(Tailscale.funnel({ port: 80 }), /Funnel/)
})

test('Bun serves a route over a real tailnet and releases it on stop', {
  skip: !process.versions.bun, timeout: 60_000,
}, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-bun-'))
  let client, server, control
  try {
    control = await startControl()
    const ts = Object.freeze({ control_url: control.url, dir: join(dir, 'http'), hostname: 'bun-http', port: ':8011' })
    const options = Object.freeze({
      tailscale: ts, hostname: 'ignored', port: 8000, routes: { '/test': new Response('tailnet-route') },
      fetch: () => new Response('other'),
    })
    server = await Tailscale.serve(options)
    client = new TailscaleNode({ hostname: 'bun-peer', dir: join(dir, 'peer'), controlURL: control.url, logFD: -1 })
    await client.up()
    let peer
    for (let i = 0; i < 100 && !peer; i++) {
      peer = Object.values((await client.status()).Peer ?? {}).find(node => node.HostName === 'bun-http')
      if (!peer) await delay(50)
    }
    assert.ok(peer, 'Bun service appears as a second machine')
    const socket = await client.dial(peer.TailscaleIPs[0] + ':8011')
    const chunks = []
    socket.on('data', chunk => chunks.push(chunk))
    const end = once(socket, 'end')
    socket.write('GET /test HTTP/1.1\r\nHost: bun-http\r\nConnection: close\r\n\r\n')
    await end
    assert.match(Buffer.concat(chunks).toString(), /^HTTP\/1.1 200 [\s\S]*\r\n\r\ntailnet-route$/)
    await Promise.all([server.stop(), server.stop()])
    await assert.rejects(Tailscale.funnel({ tailscale: { ...ts, port: 443 }, fetch: () => new Response() }), /certificates|policy/)
  } finally {
    try { await Promise.all([server?.stop(true), client?.close()]) }
    finally {
      try { await control?.close() }
      finally { await rm(dir, { recursive: true, force: true }) }
    }
  }
})
