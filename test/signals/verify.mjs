import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createRequire } from 'node:module'
import { TailscaleNode } from 'tailscale-js'

const onAltStack = createRequire(import.meta.url)(process.argv[2])
const node = new TailscaleNode({ logFD: -1 })
try {
  assert.ok(onAltStack(), 'after loading libtailscale')
  const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
  const exited = once(child, 'exit')
  assert.ok(onAltStack(), 'while Node watches a child')
  assert.deepEqual(await exited, [0, null])
  assert.ok(onAltStack(), 'after Node reaps the child')
} finally {
  await node.close()
}
