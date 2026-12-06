import assert from 'node:assert/strict'
import { closeSync, readSync, writeSync } from 'node:fs'
import { isIP } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { Database, testAsync } from '@hegeldev/hegel'
import * as gs from '@hegeldev/hegel/generators'
import * as raw from 'tailscale-js/libtailscale'

function value(result) {
  assert.equal(result.success, true, result.error)
  return result.value
}

// v0.4's worker consumed tailscale_accept_nonblocking(listener) as a tagged
// result: retry an empty poll, or use the returned connection fd. Model two
// applications of that public contract against independent real listeners.
export async function checkLegacyPolling(server, client) {
  const serverIPs = value(raw.tailscale_getips(server))
  const clientIPs = value(raw.tailscale_getips(client))
  let nextPort = 8300
  const command = gs.tuples(gs.sampledFrom(['dial4', 'dial6', 'poll']), gs.sampledFrom([0, 1]))
  await testAsync(async tc => {
    const commands = tc.draw(gs.arrays(command, { minSize: 1, maxSize: 14 }), 'raw client actions')
    const owned = new Set()
    const queues = [new Map(), new Map()]
    const ports = [nextPort++, nextPort++]
    function own(fd) {
      assert.ok(Number.isInteger(fd) && fd >= 0, 'expected an owned descriptor')
      assert.ok(!owned.has(fd), 'descriptor returned twice while still open')
      owned.add(fd)
      return fd
    }
    try {
      const listeners = ports.map(port => own(value(raw.tailscale_listen(server, { addr: ':' + port }))))
      async function poll(lane) {
        const pending = queues[lane]
        let result = raw.tailscale_accept_nonblocking(listeners[lane])
        if (!pending.size) {
          if (result.success) own(result.value)
          assert.equal(result.success, false, 'empty listener returned a connection')
          assert.equal(typeof result.error, 'string')
          return
        }
        // Connection delivery can lag the dial. Avoid assuming an arrival
        // order across distinct TCP connections; the byte identifies its dial.
        const deadline = performance.now() + 3000
        while (!result.success && performance.now() < deadline) {
          assert.equal(typeof result.error, 'string')
          await delay(5)
          result = raw.tailscale_accept_nonblocking(listeners[lane])
        }
        const accepted = own(value(result))
        const id = Buffer.alloc(1)
        assert.equal(readSync(accepted, id), 1)
        assert.ok(pending.has(id[0]), 'polled listener returned a different or already consumed dial')
        assert.equal(value(raw.tailscale_getremoteaddr(listeners[lane], accepted)), pending.get(id[0]))
        pending.delete(id[0])
      }

      for (const [index, [action, lane]] of commands.entries()) {
        if (action === 'poll') {
          await poll(lane)
          continue
        }
        const family = action === 'dial4' ? 4 : 6
        const host = serverIPs.find(ip => isIP(ip) === family)
        const peer = clientIPs.find(ip => isIP(ip) === family)
        assert.ok(host && peer)
        const addr = (family === 4 ? host : '[' + host + ']') + ':' + ports[lane]
        const fd = own(value(raw.tailscale_dial(client, { addr })))
        assert.equal(writeSync(fd, Buffer.from([index])), 1)
        queues[lane].set(index, peer)
      }
      for (const lane of [0, 1]) {
        while (queues[lane].size) await poll(lane)
        await poll(lane)
      }
    } finally {
      // Keep senders open until all receipts have been checked. A successful
      // accept transfers fd ownership to the caller, who closes it exactly once.
      for (const fd of [...owned].reverse()) closeSync(fd)
    }
  }, { testCases: 40, database: Database.disabled })
}
