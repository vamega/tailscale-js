import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import * as raw from 'tailscale-js/libtailscale'
import { startControl } from './fixtures/control.mjs'

test('legacy subpath returns tagged results and native errno constants', () => {
  for (const code of ['EAGAIN', 'EBADF', 'ERANGE']) {
    assert.equal(raw[code], constants.errno[code])
  }
  assert.match(raw.tailscale_accept_nonblocking(-1).error, /EBADF/)
  const node = raw.tailscale_new()
  try {
    assert.equal(typeof node, 'number')
    assert.deepEqual(raw.tailscale_getips(node), { success: true, value: [] })
    assert.deepEqual(raw.tailscale_set_logfd(node, -1), { success: true, value: undefined })
    assert.equal(raw.tailscale_set_hostname(node, 'foo\0bar').success, false)
    const unsupported = raw.tailscale_listen_funnel(node)
    assert.equal(unsupported.success, false)
    assert.match(unsupported.error, /Tailscale\.funnel/)
  } finally {
    assert.equal(raw.tailscale_close(node).success, true)
  }
  for (const operation of [raw.tailscale_getips, raw.tailscale_status_json, raw.tailscale_start, raw.tailscale_close]) {
    const stale = operation(node)
    assert.equal(stale.success, false)
    assert.match(stale.error, /closed|EBADF/i)
  }
})

test('synchronous raw peers exchange descriptors and preserve legacy nonblocking polling behavior', { timeout: 75_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-raw-'))
  let control
  try {
    const authKey = 'tskey-test-raw'
    control = await startControl({ authKey })
    // The subprocess may block in tailscale_accept/up. Bound it independently of its event loop.
    const fixture = fileURLToPath(new URL('./fixtures/raw-peers.mjs', import.meta.url))
    const child = spawnSync(process.execPath, [fixture, control.url, dir, authKey], {
      env: { ...process.env, TS_NO_LOGS_NO_SUPPORT: 'true' },
      encoding: 'utf8',
      timeout: 60_000,
      killSignal: 'SIGKILL',
    })
    if (child.error) throw child.error
    assert.equal(child.status, 0, child.stderr || `exited with ${child.signal}`)
  } finally {
    try {
      await control?.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  }
})
