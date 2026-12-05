import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { startControl } from './fixtures/control.mjs'

// libtailscale reads the environment when its Go runtime initializes.
process.env.TS_NO_LOGS_NO_SUPPORT = 'true'
const { TailscaleNode } = await import('tailscale-js')

async function withTailnet(run, { authKey } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-'))
  const nodes = []
  let control
  try {
    control = await startControl({ authKey })
    function createNode(hostname, options = {}) {
      const node = new TailscaleNode({
        hostname, dir: join(dir, hostname), controlURL: control.url, logFD: -1, ...options,
      })
      nodes.push(node)
      return node
    }
    return await run(createNode)
  } finally {
    try {
      await Promise.all(nodes.map(node => node.close()))
    } finally {
      try {
        await control?.close()
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }
}

test('configuration rejects embedded NULs, invalid types and invalid descriptor numbers', () => {
  for (const option of ['authKey', 'controlURL', 'dir', 'hostname']) {
    assert.throws(() => new TailscaleNode({ [option]: 'a\0b' }), Error, option)
    assert.throws(() => new TailscaleNode({ [option]: 42 }), Error, option)
  }
  assert.throws(() => new TailscaleNode({ ephemeral: 'true' }), Error)
  for (const logFD of [NaN, 1.5, 2 ** 40]) {
    assert.throws(() => new TailscaleNode({ logFD }), Error)
  }
})

test('close is idempotent and prevents calls through stale native handles', async () => {
  for (let i = 0; i < 16; i++) {
    const node = new TailscaleNode({ logFD: -1 })
    await Promise.all([node.close(), node.close()])
    for (const operation of [
      () => node.start(), () => node.up(), () => node.ips(), () => node.status(),
      () => node.loopback(), () => node.listen(':1234'), () => node.dial('100.64.0.1:1234'),
    ]) {
      await assert.rejects(async () => operation(), Error)
    }
  }
})

test('a native startup failure rejects and allows cleanup', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-bad-state-'))
  const path = join(dir, 'file')
  const node = new TailscaleNode({ dir: path, controlURL: 'http://127.0.0.1:1', logFD: -1 })
  try {
    await writeFile(path, 'this is not a directory')
    await assert.rejects(() => node.start(), /directory|mkdir/i)
  } finally {
    await node.close()
    await rm(dir, { recursive: true, force: true })
  }
})

for (const operation of ['up', 'dial']) {
  test(`close interrupts ${operation} waiting on initial enrollment`, { timeout: 20_000 }, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-pending-'))
    try {
      const script = fileURLToPath(new URL('./fixtures/pending-registration.mjs', import.meta.url))
      await promisify(execFile)(process.execPath, [script, dir, operation], {
        timeout: 15_000, killSignal: 'SIGKILL',
      })
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
}

test('persistent machine identity, IP list, allocated status JSON and loopback credentials', { timeout: 30_000 }, async () => {
  await withTailnet(async createNode => {
    const node = createNode('persistent')
    await node.start()
    await node.up()
    const ips = await node.ips()
    assert.ok(ips.some(ip => isIP(ip) === 4))
    assert.ok(ips.every(ip => isIP(ip)))
    const status = await node.status()
    assert.equal(status.BackendState, 'Running')
    assert.equal(status.Self.HostName, 'persistent')
    assert.ok(status.Self.PublicKey)
    for (let i = 0; i < 30; i++) {
      const next = await node.status()
      assert.equal(next.Self.PublicKey, status.Self.PublicKey)
    }
    const { address, proxyCredential, localAPICredential } = await node.loopback()
    assert.match(address, /^127\.0\.0\.1:\d+$/)
    assert.equal(proxyCredential.length, 32)
    assert.equal(localAPICredential.length, 32)
    assert.ok(proxyCredential !== localAPICredential)
    const response = await fetch(`http://${address}/localapi/v0/status`, {
      headers: {
        'Sec-Tailscale': 'localapi',
        Authorization: 'Basic ' + Buffer.from('tsnet:' + localAPICredential).toString('base64'),
      },
    })
    assert.equal(response.status, 200)
    assert.equal((await response.json()).Self.PublicKey, status.Self.PublicKey)
    await node.close()
    const restarted = createNode('persistent')
    await restarted.up()
    assert.equal((await restarted.status()).Self.PublicKey, status.Self.PublicKey)
    assert.deepEqual(await restarted.ips(), ips)
  })
})

test('closing listeners settles pending accepts and a node stays usable after an error', { timeout: 30_000 }, async () => {
  await withTailnet(async createNode => {
    const node = createNode('listener')
    await node.up()
    await assert.rejects(async () => node.listen('invalid-address'), Error)
    const listener = await node.listen(':9876')
    await assert.rejects(() => node.listen(':9876'), Error)
    const pending = assert.rejects(async () => listener.accept(), Error)
    await delay(20)
    await listener.close()
    await pending
    await listener.close()
    await assert.rejects(async () => listener.accept(), Error)
    // More pending listeners than the default libuv worker pool. Filesystem
    // I/O and node shutdown must still complete while all six are waiting.
    const listeners = []
    for (let port = 9877; port < 9883; port++) {
      listeners.push(await node.listen(':' + port))
    }
    const stopped = listeners.map(ln => assert.rejects(async () => ln.accept(), Error))
    await delay(20)
    const probe = await mkdtemp(join(tmpdir(), 'tailscale-js-pool-'))
    await rm(probe, { recursive: true })
    await node.close()
    await Promise.all(stopped)
  })
})

// Collect bytes before writing so that neither runtime can drop early data.
// Write, then half-close. Reading the full echo checks both copy directions,
// including bytes queued when the remote end observes EOF.
async function roundTrip(client, address, payload) {
  const socket = await client.dial(address)
  const read = async () => {
    const chunks = []
    for await (const chunk of socket) chunks.push(chunk)
    return Buffer.concat(chunks)
  }
  try {
    const response = read()
    socket.end(payload)
    const echo = await response
    assert.equal(echo.length, payload.length)
    assert.ok(echo.equals(payload), 'echo differed from the bytes sent')
  } finally {
    socket.destroy()
  }
}

test('real peers exchange binary streams concurrently and report the right peer after fd reuse', { timeout: 90_000 }, async () => {
  await withTailnet(async createNode => {
    const options = { ephemeral: true, authKey: 'fixture-registration-key' }
    const server = createNode('server', options)
    const clients = ['client-a', 'client-b'].map(name => createNode(name, options))
    await Promise.all([server, ...clients].map(node => node.up()))
    const peers = await Promise.all(clients.map(node => node.ips()))
    const ips = [4, 6].flatMap(family => peers.map(list => list.find(ip => isIP(ip) === family)))
    assert.ok(ips.every(Boolean))
    assert.equal(new Set(ips).size, 4)
    const port = 4480
    const serverIPs = await server.ips()
    const v4 = serverIPs.find(ip => isIP(ip) === 4)
    const v6 = serverIPs.find(ip => isIP(ip) === 6)
    assert.ok(v4 && v6)
    const addresses = [v4 + ':' + port, '[' + v6 + ']:' + port]
    const listener = await server.listen(':' + port)
    const total = 24
    const streams = new Set()
    const echo = async () => {
      const pending = []
      for (let i = 0; i < total; i++) {
        const socket = await listener.accept()
        streams.add(socket)
        const peer = socket.tailnetRemoteAddress
        assert.ok(ips.includes(peer), 'unrecognized accepted peer address')
        // Each message starts with its client index. Verify that the peer
        // metadata is for this stream, even when descriptor numbers repeat.
        const first = once(socket, 'data').then(([data]) => {
          assert.equal(peer, ips[data[0]])
        })
        const closed = once(socket, 'close')
        socket.pipe(socket)
        pending.push(Promise.all([first, closed]).finally(() => streams.delete(socket)))
      }
      await Promise.all(pending)
    }
    const send = async () => {
      for (let i = 0; i < total; i += 4) {
        await Promise.all(Array.from({ length: 4 }, (_, j) => {
          const index = (i + j) % clients.length
          // Include multi-buffer packets and non-zero-offset typed array views.
          const payload = randomBytes((j === 0 ? 384 * 1024 : i + j + 1) + 16).subarray(8, -8)
          const familyIndex = j < 2 ? 0 : 1
          payload[0] = 2 * familyIndex + index
          return roundTrip(clients[index], addresses[familyIndex], payload)
        }))
      }
    }
    try {
      await Promise.all([echo(), send()])
    } finally {
      listener.close()
      for (const socket of streams) socket.destroy()
    }
  }, { authKey: 'fixture-registration-key' })
})
