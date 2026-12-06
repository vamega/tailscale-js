import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Worker } from 'node:worker_threads'

// Keep binding ownership in the workers. A scan of the main environment
// during its exit event would include an addon whose finalizer has yet to run.
const checkLeaks = createRequire(import.meta.url)(process.argv[2])
const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-bun-lsan-'))
try {
  for (let i = 0; i < 5; i++) {
    const worker = new Worker(new URL('../fixtures/worker-listener.mjs', import.meta.url), { workerData: join(dir, String(i)) })
    try {
      await once(worker, 'message')
    } finally {
      await worker.terminate()
    }
  }
} finally {
  await rm(dir, { recursive: true, force: true })
}
Bun.gc(true)
checkLeaks()
