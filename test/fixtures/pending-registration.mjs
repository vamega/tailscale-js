import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'
import { TailscaleNode } from '../../node.js'

// Hold the control request open so up or dial must wait for initial enrollment.
// The parent enforces the deadline externally, including a stuck native call.
const sockets = new Set()
const control = createServer(socket => {
  sockets.add(socket)
  socket.on('close', () => sockets.delete(socket))
  socket.on('error', () => {})
})
control.listen(0, '127.0.0.1')
await once(control, 'listening')
const node = new TailscaleNode({
  dir: process.argv[2], hostname: 'pending-registration', logFD: -1,
  controlURL: 'http://127.0.0.1:' + control.address().port,
})
try {
  const contacted = once(control, 'connection')
  const operation = process.argv[3]
  assert.ok(['dial', 'up'].includes(operation))
  let rejected = false
  const work = operation === 'up' ? node.up() : node.dial('100.64.0.2:80')
  const pending = assert.rejects(work, Error).then(() => { rejected = true })
  await contacted
  await delay(50)
  assert.equal(rejected, false, 'operation failed before close()')
  await Promise.all([pending, node.close()])
} finally {
  for (const socket of sockets) socket.destroy()
  control.close()
  await node.close()
}
