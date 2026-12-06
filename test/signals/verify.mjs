import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { setImmediate } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { TailscaleNode } from 'tailscale-js'
import { tailscale_close, tailscale_new } from 'tailscale-js/libtailscale'

const [probe, mode] = process.argv.slice(2)
const onAltStack = createRequire(import.meta.url)(probe)
const create = () => new TailscaleNode({ logFD: -1 })

if (!isMainThread) {
  if (workerData === 'unprepared') {
    assert.throws(create, /--import=tailscale-js\/preload/)
    assert.throws(tailscale_new, /--import=tailscale-js\/preload/)
    parentPort.postMessage('unprepared')
  } else {
    assert.equal(tailscale_close(tailscale_new()).success, true)
    await create().close()
    assert.ok(onAltStack(), 'first Go load from a prepared worker')
    parentPort.postMessage('prepared')
  }
} else if (mode === 'preexisting-library') {
  // Emulate another native client loading the selected library before this package.
  const addon = process.env.TAILSCALE_JS_ADDON_PATH ?? fileURLToPath(new URL('../../build/tailscale.node', import.meta.url))
  createRequire(import.meta.url)(addon).open(process.env.LIBTAILSCALE_SO_PATH || process.env.LIBTAILSCALE_PATH)
  assert.ok(onAltStack.isDefault())
  assert.throws(create, /libtailscale was already loaded/)
  assert.ok(onAltStack.isDefault(), 'the rejection preserves the original disposition')
} else if (mode === 'foreign' || mode === 'ignored') {
  if (mode === 'foreign') onAltStack.installForeign()
  else onAltStack.installIgnore()
  assert.throws(create, /SIGCHLD is already managed outside this Node loop/)
  assert.ok(mode === 'foreign' ? onAltStack.isForeign() : onAltStack.isIgnored(), 'the original disposition is intact')
} else {
  if (mode === 'unprepared' || mode === 'prepared') {
    const worker = new Worker(new URL(import.meta.url), { argv: [probe, mode], workerData: mode })
    const received = once(worker, 'message')
    const exited = once(worker, 'exit')
    assert.deepEqual(await received, [mode])
    assert.deepEqual(await exited, [0])
    if (mode === 'prepared') assert.ok(onAltStack(), 'after the first caller worker exits')
  }
  if (mode === 'reaped-child') {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    assert.deepEqual(await once(child, 'close'), [0, null])
    await setImmediate()
  }
  const firstChild = mode === 'existing-child' ? spawn(process.execPath, ['-e', ''], {stdio: 'ignore'}) : undefined
  const firstExit = firstChild && once(firstChild, 'exit')
  const hostListener = () => {}
  if (mode === 'existing-listener') process.on('SIGCHLD', hostListener)
  const count = process.listenerCount('SIGCHLD')
  const node = create()
  try {
    assert.equal(process.listenerCount('SIGCHLD'), count, 'the binding uses its own unreferenced watcher')
    assert.ok(onAltStack(), 'after loading libtailscale')
    if (firstExit) assert.deepEqual(await firstExit, [0, null])
    process.on('SIGCHLD', hostListener)
    process.removeAllListeners('SIGCHLD')
    assert.ok(onAltStack(), 'after removing all JavaScript listeners')
    const child = spawn(process.execPath, ['-e', ''], {stdio: 'ignore'})
    const exited = once(child, 'exit')
    assert.ok(onAltStack(), 'while Node watches a later child')
    assert.deepEqual(await exited, [0, null])
    assert.ok(onAltStack(), 'after Node reaps the child')
  } finally { await node.close() }
}
