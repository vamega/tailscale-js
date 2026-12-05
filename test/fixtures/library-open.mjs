import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { Worker, parentPort, workerData } from 'node:worker_threads'

const require = createRequire(import.meta.url)

if (parentPort) {
  const { addonPath, alias, other } = workerData
  const addon = require(addonPath)
  addon.open(alias)
  assert.throws(() => addon.open(other), /another libtailscale is already loaded/)
  parentPort.postMessage('checked')
} else {
  const [mode, addonPath, library, alias, other] = process.argv.slice(2)
  const addon = require(addonPath)
  if (mode === 'worker') {
    assert.throws(() => addon.open(join(other, 'missing')))
    addon.open(library)
    const worker = new Worker(new URL(import.meta.url), { workerData: { addonPath, alias, other } })
    const message = once(worker, 'message')
    const exited = once(worker, 'exit')
    assert.deepEqual(await message, ['checked'])
    assert.deepEqual(await exited, [0])
    const handle = addon.call('new')
    addon.call('close', handle)
  } else {
    assert.equal(mode, 'incompatible')
    // A dlopen failure can be retried. After a DSO has initialized Go, an ABI
    // mismatch must stay failed to avoid loading a second runtime in-process.
    let diagnosis
    for (const path of [other, library, other]) {
      assert.throws(() => addon.open(path), error => {
        assert.match(error.message, /libtailscale missing tailscale_/)
        assert.match(error.message, /restart the process/)
        diagnosis ??= error.message
        assert.equal(error.message, diagnosis)
        return true
      })
    }
  }
}
