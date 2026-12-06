import { loadBinding } from '../binding.js'
import { sockets as nativeFDs } from '../socket.js'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { isIP } from 'node:net'
import { test } from 'node:test'
import { setImmediate as nextTurn, setTimeout as delay } from 'node:timers/promises'
import { Database, testAsync } from '@hegeldev/hegel'
import * as gs from '@hegeldev/hegel/generators'
import { withTailnet } from './fixtures/tailnet.mjs'

const settings = { testCases: 40, database: Database.disabled }

async function bounded(promise, label) {
  let timer
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(label + ' did not settle')), 3000)
    })])
  } finally {
    clearTimeout(timer)
  }
}

async function withPeers(run) {
  const authKey = 'local-property-key'
  await withTailnet(async createNode => {
    const server = createNode('property-server', { authKey })
    const client = createNode('property-client', { authKey })
    await Promise.all([server.up(), client.up()])
    const ips = await server.ips()
    await run(server, client, ips)
  }, { authKey })
}

// The Go side tears down the port asynchronously after closing the descriptor.
async function rebind(server, port) {
  const deadline = Date.now() + 3000
  while (true) {
    try {
      return await server.listen(':' + port)
    } catch (error) {
      if (!/in use|already open|already listen/i.test(error.message) || Date.now() >= deadline) throw error
      await delay(5)
    }
  }
}

function observedAccept(listener) {
  return listener.accept().then(socket => ({ socket }), error => ({ error }))
}

async function bytesUntilEOF(socket) {
  const chunks = []
  const eof = once(socket, 'end')
  socket.on('data', chunk => chunks.push(chunk))
  await eof
  return Buffer.concat(chunks)
}

test('closing or accepting on one listener generation preserves other live listeners and their waiters', { timeout: 120_000 }, async () => {
  await withPeers(async (server, client, ips) => {
    const ip = ips.find(ip => isIP(ip) === 4)
    assert.ok(ip)
    const command = gs.tuples(gs.sampledFrom(['arm', 'deliver', 'renew']), gs.sampledFrom([0, 1]))
    await testAsync(async tc => {
      const trace = tc.draw(gs.arrays(command, { minSize: 1, maxSize: 12 }), 'commands')
      const lanes = []
      const sockets = []
      async function deliver(lane) {
        const seq = (globalThis.__marker_seq = (globalThis.__marker_seq || 0) + 1)
        function state(s) { return {rx:s.bytesRead,tx:s.bytesWritten,fd:s._handle?.fd,ended:s.readableEnded,closed:s.closed,finished:s.writableFinished,rs:s.readyState,buf:s.readableLength} }

        lane.pending ??= observedAccept(lane.listener)
        const dialed = await bounded(client.dial(ip + ':' + lane.port), 'dial')
        sockets.push(dialed)
        const { socket, error } = await bounded(lane.pending, 'waiting accept')
        if (error) throw error
        sockets.push(socket)
        lane.pending = undefined
        const marker = Buffer.from([lane.port & 255, lane.generation])
        const chunks = []
        const eof = once(socket, 'end')
        socket.on('data', chunk=>chunks.push(chunk))
        const received = eof.then(()=>Buffer.concat(chunks))
        const sh = {}
        const snapshot = () => JSON.stringify({seq,sh,trace,port:lane.port,gen:lane.generation,d:state(dialed),s:state(socket),parts:chunks.map(x=>x.toString('hex'))})
        const handle = dialed._handle
        if (handle && typeof handle.shutdown === 'function') {
          const shutdown = handle.shutdown
          handle.shutdown = function(req) {
            const original = req.oncomplete
            sh.called = true
            req.oncomplete = function(...args) {
              sh.async = args[0]
              return Reflect.apply(original,this,args)
            }
            return sh.sync = shutdown.call(this,req)
          }
        }
        console.error('JSBEGIN',snapshot())
        const warn = setTimeout(()=>console.error('SLOW 3s',snapshot()),3000)
        const signal = setTimeout(()=>{if(!dialed.destroyed && !dialed.closed && nativeFDs.has(dialed)) loadBinding().call('probeSHUT',nativeFDs.get(dialed))},5500)
        const alarm = setTimeout(()=>console.error('HANG 15s',snapshot()),15000)

        dialed.end(marker)
        try {
          const [value]=await Promise.race([received.then(bytes=>[bytes]),delay(16_000,null,{ref:false}).then(()=>{throw Error('marker timeout '+snapshot())})])
          console.error('JSEND',snapshot())
          assert.deepEqual(value,marker)
        } finally { clearTimeout(signal); clearTimeout(warn); clearTimeout(alarm) }
        socket.end()
        dialed.destroy()
        socket.destroy()
      }
      try {
        for (const port of [8171, 8172]) lanes.push({ listener: await rebind(server, port), port, generation: 0 })
        for (const [action, slot] of trace) {
          const lane = lanes[slot]
          if (action === 'arm') {
            if (lane.pending) {
              await assert.rejects(bounded(lane.listener.accept(), 'second accept'), /already pending/)
            } else {
              lane.pending = observedAccept(lane.listener)
            }
          } else if (action === 'deliver') {
            await deliver(lane)
          } else {
            const stale = lane.listener
            stale.close()
            if (lane.pending) {
              const { error } = await bounded(lane.pending, 'cancelled accept')
              assert.ok(error, 'closing a listener must reject its pending accept')
              lane.pending = undefined
            }
            lane.listener = await rebind(server, lane.port)
            lane.generation++
            stale.close()
            await assert.rejects(bounded(stale.accept(), 'stale accept'), /closed/)
          }
        }
        // Probe every current owner, even if the last action closed an older
        // generation or left a waiter on the other port.
        for (const lane of lanes) await deliver(lane)
      } finally {
        for (const lane of lanes) lane.listener.close()
        for (const socket of sockets) socket.destroy()
        await Promise.all(lanes.filter(lane => lane.pending).map(async lane => {
          const { socket } = await bounded(lane.pending, 'listener cleanup')
          socket?.destroy()
        }))
      }
    }, settings)
  })
})

const fragments = gs.arrays(gs.binary({ maxSize: 128 }), { maxSize: 6 })
async function writeViews(socket, chunks, offset) {
  for (const chunk of chunks) {
    const padded = Buffer.alloc(offset + chunk.length + 1, 0xc5)
    padded.set(chunk, offset)
    socket.write(padded.subarray(offset, offset + chunk.length))
  }
  await new Promise((resolve, reject) => {
    socket.once('error', reject)
    socket.end(error => error ? reject(error) : resolve())
  })
}

test('a half-closed tailnet stream carries an independent fragmented reply after request EOF', { timeout: 120_000 }, async () => {
  await withPeers(async (server, client, ips) => {
    let nextPort = 8200
    await testAsync(async tc => {
      const request = tc.draw(fragments, 'request fragments')
      // A half-close regression must lose an actual response byte even in the
      // smallest failing case. Other fragments and the request may be empty.
      const reply = [tc.draw(gs.binary({ minSize: 1, maxSize: 128 }), 'first reply fragment'),
        ...tc.draw(fragments, 'remaining reply fragments')]
      const offset = tc.draw(gs.integers({ minValue: 1, maxValue: 16 }), 'view offset')
      const family = tc.draw(gs.sampledFrom([4, 6]), 'IP family')
      const ip = ips.find(ip => isIP(ip) === family)
      assert.ok(ip)
      // Give each example its own endpoint, including during shrinking. A
      // timed-out dial must never reach the next example's listener.
      const port = nextPort++
      const listener = await server.listen(':' + port)
      const sockets = []
      let closed = false
      const own = socket => {
        if (closed) socket.destroy()
        else sockets.push(socket)
        return socket
      }
      const address = family === 4 ? ip + ':' + port : '[' + ip + ']:' + port
      try {
        const [receiver, sender] = await bounded(Promise.all([
          listener.accept().then(own), client.dial(address).then(own),
        ]), 'connect')
        const serve = async () => {
          const received = await bytesUntilEOF(receiver)
          assert.deepEqual(received, Buffer.concat(request))
          // A response may be written on a later turn after the peer sent FIN.
          await nextTurn()
          await writeViews(receiver, reply, offset)
        }
        const send = async () => {
          const received = bytesUntilEOF(sender)
          await writeViews(sender, request, offset)
          assert.deepEqual(await received, Buffer.concat(reply))
        }
        await bounded(Promise.all([serve(), send()]), 'bidirectional exchange')
      } finally {
        closed = true
        listener.close()
        for (const socket of sockets) socket.destroy()
      }
    }, settings)
  })
})
