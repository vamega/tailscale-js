import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startControl } from './fixtures/control.mjs'
import { test } from 'node:test'
import { enableFunnel } from '../funnel.js'

const status = {
  CertDomains: ['example.test'],
  Self: { CapMap: { https: [], funnel: [], 'https://tailscale.com/cap/funnel-ports?ports=443,8400-8450': [] } },
}

test('Funnel rejects missing certificates and capabilities before contacting LocalAPI', async () => {
  await assert.rejects(enableFunnel({ status: () => ({}) }, 443, 9999), /certificates/)
  await assert.rejects(enableFunnel({ status: () => status }, 10000, 9999), /policy/)
})

async function withAPI(postStatus, run) {
  let configuration, acceptedEtag
  const seenHeaders = []
  const server = createServer(async (req, res) => {
    seenHeaders.push(req.headers)
    if (req.url === '/localapi/v0/watch-ipn-bus?mask=2') {
      res.write(JSON.stringify({ SessionID: 'active' }) + '\n')
    } else if (req.url === '/localapi/v0/serve-config' && req.method === 'GET') {
      res.setHeader('etag', 'v1')
      res.end(JSON.stringify({ TCP: { 22: { TCPForward: 'localhost:22' } } }))
    } else if (req.url === '/localapi/v0/serve-config' && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk.toString()
      configuration = JSON.parse(body)
      acceptedEtag = req.headers['if-match']
      res.writeHead(postStatus).end(postStatus === 200 ? '' : 'concurrent update')
    } else res.writeHead(404).end()
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    const local = { address: '127.0.0.1:' + server.address().port, localAPICredential: 'test-localapi' }
    await run({ status: () => status, loopback: () => local })
    for (const headers of seenHeaders) {
      assert.equal(headers['sec-tailscale'], 'localapi')
      assert.equal(headers.authorization, 'Basic ' + Buffer.from(':test-localapi').toString('base64'))
    }
    assert.equal(seenHeaders.length, 3)
    assert.equal(acceptedEtag, 'v1')
    assert.deepEqual(configuration, {
      TCP: { 22: { TCPForward: 'localhost:22' } },
      Foreground: { active: {
        TCP: { 8443: { TCPForward: '127.0.0.1:19000', TerminateTLS: 'example.test' } },
        AllowFunnel: { 'example.test:8443': true },
      } },
    })
  } finally {
    server.closeAllConnections()
    await new Promise(resolve => server.close(resolve))
  }
}

test('Funnel adds a foreground mapping and preserves unrelated config', async () => {
  await withAPI(200, async node => {
    const result = await enableFunnel(node, 8443, 19000)
    assert.equal(result.domain, 'example.test')
    result.watcher.destroy()
  })
})

test('Funnel reports configuration conflicts from LocalAPI', async () => {
  await withAPI(412, async node => {
    await assert.rejects(enableFunnel(node, 8443, 19000), /412.*concurrent update/)
  })
})

test('tsnet removes a foreground Funnel mapping when its watcher closes', { timeout: 30_000 }, async () => {
  process.env.TS_NO_LOGS_NO_SUPPORT = 'true'
  const { TailscaleNode } = await import('tailscale-js')
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-funnel-'))
  let control, node, watcher
  try {
    control = await startControl()
    node = new TailscaleNode({ dir, controlURL: control.url, hostname: 'funnel', logFD: -1 })
    await node.up()
    const local = await node.loopback()
    const readConfig = async () => {
      const response = await fetch('http://' + local.address + '/localapi/v0/serve-config', {
        headers: {
          'Sec-Tailscale': 'localapi',
          Authorization: 'Basic ' + Buffer.from(':' + local.localAPICredential).toString('base64'),
        },
      })
      assert.equal(response.status, 200)
      return response.json()
    }
    // The isolated control plane has no public DNS or certificates. Exercise
    // the real ServeConfig lifecycle with the production status shape.
    const active = await enableFunnel({ status: () => status, loopback: () => local }, 8443, 19000)
    watcher = active.watcher
    const config = await readConfig()
    assert.ok(Object.values(config.Foreground).some(item => item.AllowFunnel['example.test:8443']))
    watcher.destroy()
    let remaining = true
    for (let i = 0; i < 100 && remaining; i++) {
      remaining = Object.keys((await readConfig())?.Foreground ?? {}).length > 0
      if (remaining) await delay(10)
    }
    assert.equal(remaining, false)
  } finally {
    watcher?.destroy()
    try { await node?.close() }
    finally {
      try { await control?.close() }
      finally { await rm(dir, { recursive: true, force: true }) }
    }
  }
})
