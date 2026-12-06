import assert from 'node:assert/strict'
import { closeSync, openSync, readSync } from 'node:fs'
import { loadBinding } from '../../binding.js'

const binding = loadBinding()
const node = binding.call('new')
// The parent queues a byte on stdin before the wait. Pipes and sockets have
// portable poll semantics on both Darwin and Linux.
const input = 0
const fill = []
try {
  // set_logfd duplicates the input before entering Go. Repeating a rejection
  // beyond the process limit catches a lost duplicate for every failed call.
  for (let i = 0; i < 256; i++) {
    assert.throws(() => binding.call('logfd', -1, input), /bad file descriptor/i)
  }
  try {
    for (;;) fill.push(openSync('/dev/null', 'r'))
  } catch (error) {
    assert.equal(error.code, 'EMFILE')
  }
  assert.throws(() => binding.call('logfd', node, input), /too many open files/i)
  await assert.rejects(binding.callAsync('waitReadable', input), /too many open files/i)
  closeSync(fill.pop())
  // The binding needs one spare descriptor. During recovery GCC 13's UBSan
  // additionally opens a pipe to validate std::thread's vptr. At EMFILE that
  // probe reports even a valid vtable as inaccessible.
  if (process.env.TAILSCALE_JS_TEST_SANITIZERS === '1') {
    closeSync(fill.pop())
    closeSync(fill.pop())
  }
  for (let i = 0; i < 8; i++) assert.equal(await binding.callAsync('waitReadable', input), true)
  const data = Buffer.alloc(1)
  assert.equal(readSync(input, data), 1)
  assert.equal(data.toString(), 'x')
} finally {
  for (const fd of fill) closeSync(fd)
  binding.call('close', node)
}
