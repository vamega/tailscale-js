import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

test('the binding recovers from descriptor exhaustion and preserves caller-owned descriptors', () => {
  const fixture = fileURLToPath(new URL('./fixtures/descriptor-pressure.mjs', import.meta.url))
  const child = spawnSync('sh', ['-ec', 'ulimit -n 128; exec "$@"', 'sh', process.execPath, fixture], {
    input: 'x',
    timeout: 15_000,
    killSignal: 'SIGKILL',
    encoding: 'utf8',
  })
  if (child.error) throw child.error
  assert.equal(child.status, 0, child.stderr || `exited with ${child.signal}`)
})
