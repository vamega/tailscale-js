import assert from 'node:assert/strict'
import { closeSync, fstatSync, openSync } from 'node:fs'
import { loadBinding } from '../../binding.js'

const binding = loadBinding()
const node = binding.call('new')
const input = openSync('/dev/null', 'r')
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
  // Just one spare descriptor is enough for a successful retry. The native
  // wait duplicates it, polls the character device and releases its duplicate.
  for (let i = 0; i < 8; i++) assert.equal(await binding.callAsync('waitReadable', input), true)
  assert.ok(fstatSync(input).isCharacterDevice())
} finally {
  for (const fd of fill) closeSync(fd)
  closeSync(input)
  binding.call('close', node)
}
