import assert from 'node:assert/strict'
import { closeSync, readSync, writeSync } from 'node:fs'
import { createServer, createConnection, isIPv4, isIPv6 } from 'node:net'
import { once } from "node:events"
import { loadBinding } from "../../binding.js"
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import * as raw from 'tailscale-js/libtailscale'

const [, , controlURL, dir, authKey] = process.argv
function value(result) {
  assert.equal(result.success, true, result.error)
  return result.value
}

const server = raw.tailscale_new()
const client = raw.tailscale_new()
const descriptors = []
try {
  for (const [node, name] of [[server, 'raw-server'], [client, 'raw-client']]) {
    value(raw.tailscale_set_logfd(node, -1))
    value(raw.tailscale_set_dir(node, join(dir, name)))
    value(raw.tailscale_set_hostname(node, name))
    value(raw.tailscale_set_control_url(node, controlURL))
    value(raw.tailscale_set_authkey(node, authKey))
    value(raw.tailscale_set_ephemeral(node, true))
    value(raw.tailscale_up(node))
    assert.equal(raw.tailscale_set_hostname(node, 'too-late').success, false)
  }
  const status = JSON.parse(value(raw.tailscale_status_json(server)))
  assert.equal(status.Self.HostName, 'raw-server')
  assert.deepEqual(value(raw.tailscale_cert_domains(server)), { domains: status.CertDomains ?? [] })
  const loopback = value(raw.tailscale_loopback(server))
  assert.equal(loopback.proxyCredential.length, 32)
  assert.equal(loopback.localAPICredential.length, 32)
  assert.match(loopback.address, /:\d+$/)

  const serverIP = value(raw.tailscale_getips(server)).find(isIPv4)
  const clientIP = value(raw.tailscale_getips(client)).find(isIPv4)
  assert.ok(serverIP && clientIP)
  const listener = value(raw.tailscale_listen(server)) // defaults to TCP port 1999
  descriptors.push(listener)
  assert.deepEqual(raw.tailscale_accept_nonblocking(listener), { success: false, error: 'EAGAIN' })
  const dialed = value(raw.tailscale_dial(client, { addr: `${serverIP}:1999` }))
  descriptors.push(dialed)
  const accepted = value(raw.tailscale_accept(listener))
  descriptors.push(accepted)
  assert.equal(value(raw.tailscale_getremoteaddr(listener, accepted)), clientIP)
  const octet = Buffer.alloc(1)
  assert.equal(writeSync(dialed, Buffer.from([0xff])), 1)
  assert.equal(readSync(accepted, octet), 1)
  assert.equal(octet[0], 0xff)
  assert.equal(writeSync(accepted, Buffer.from([0x00])), 1)
  assert.equal(readSync(dialed, octet), 1)
  assert.equal(octet[0], 0x00)

  // Queue bytes and EOF before accept. Close unrelated AF_UNIX streams
  // while the connection descriptor is carried in a listener message.
  // A released sender descriptor can let XNU discard these queued bytes.
  const churn = createServer(socket => socket.end())
  const path = join(dir, 'churn.sock')
  churn.listen(path)
  await once(churn, 'listening')
  try {
    for (let i = 0; i < 8; i++) {
      const marker = Buffer.from([i, 0xff, 0x00])
      const sending = value(raw.tailscale_dial(client, { addr: serverIP + ':1999' }))
      try {
        assert.equal(writeSync(sending, marker), marker.length)
      } finally {
        closeSync(sending)
      }
      const deadline = Date.now() + 3000
      while (!loadBinding().call('readable', listener)) {
        assert.ok(Date.now() < deadline, 'connection was never queued for accept')
        await delay(1)
      }
      for (let turn = 0; turn < 4; turn++) {
        const unrelated = createConnection(path)
        unrelated.resume()
        await once(unrelated, 'close')
      }
      const received = value(raw.tailscale_accept(listener))
      try {
        const octets = []
        while (readSync(received, octet)) octets.push(octet[0])
        assert.deepEqual(Buffer.from(octets), marker, 'queued bytes must survive until accept')
      } finally {
        closeSync(received)
      }
    }
  } finally {
    await new Promise(resolve => churn.close(resolve))
  }
  const serverV6 = value(raw.tailscale_getips(server)).find(isIPv6)
  const clientV6 = value(raw.tailscale_getips(client)).find(isIPv6)
  assert.ok(serverV6 && clientV6)
  descriptors.push(value(raw.tailscale_dial(client, { addr: `[${serverV6}]:1999` })))
  const deadline = performance.now() + 5_000
  let ready
  do {
    ready = raw.tailscale_accept_nonblocking(listener)
    if (ready.success || ready.error !== 'EAGAIN') break
    await delay(10)
  } while (performance.now() < deadline)
  const peerV6 = value(ready)
  descriptors.push(peerV6)
  assert.equal(value(raw.tailscale_getremoteaddr(listener, peerV6)), clientV6)
} finally {
  for (const fd of descriptors.reverse()) closeSync(fd)
  value(raw.tailscale_close(client))
  value(raw.tailscale_close(server))
}
