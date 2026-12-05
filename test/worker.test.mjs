import assert from 'node:assert/strict'
import { once } from 'node:events'
import { fstatSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Worker } from 'node:worker_threads'
import { loadBinding } from '../binding.js'

process.env.TS_NO_LOGS_NO_SUPPORT = 'true'

test('terminating a worker releases its listening descriptor, waiting thread and server', { timeout: 30_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-worker-'))
  const binding = loadBinding()
  const worker = new Worker(new URL('./fixtures/worker-listener.mjs', import.meta.url), { workerData: dir })
  try {
    const [{ handle, fd }] = await once(worker, 'message')
    const listener = fstatSync(fd)
    await worker.terminate()
    assert.throws(() => binding.call('close', handle), /bad file descriptor/i)
    // The runtime may already have reassigned this number to a new file.
    let current
    try { current = fstatSync(fd) } catch (error) { assert.equal(error.code, 'EBADF') }
    if (current) assert.ok(current.dev !== listener.dev || current.ino !== listener.ino)
  } finally {
    await worker.terminate()
    await rm(dir, { recursive: true, force: true })
  }
})
