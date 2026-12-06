// Run the C API and listener teardown checks inside the selected Go module.
// The overlay adds only test sources. It leaves upstream and its C ABI intact.
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const [directory, mode, ...extra] = process.argv.slice(2)
if (!directory || extra.length || (mode && mode !== '--packaged')) {
  throw new Error('Usage: node test/darwin/run.mjs LIBTAILSCALE_SOURCE [--packaged]')
}
const source = resolve(directory)
const tests = ['queued_test.go', 'tsnetctest/queued.go']
let pattern = '^TestQueuedListeners$'
if (mode === '--packaged') {
  tests.push('receive_test.go', 'bridge_darwin_test.go')
  pattern = '^(TestQueuedListeners|TestReceiveConnShortRecord|TestConnCleanupAfterFDReuse|TestDarwinBridgeHalfClose|TestConnSetupClosesOnEMFILE)$'
}
const work = mkdtempSync(join(tmpdir(), 'libtailscale-queued-tests-'))
try {
  const overlay = join(work, 'overlay.json')
  const replacements = {}
  for (const name of tests) {
    replacements[join(source, name)] = fileURLToPath(new URL(name, import.meta.url))
  }
  writeFileSync(overlay, JSON.stringify({ Replace: replacements }))
  const env = { ...process.env, TS_NO_LOGS_NO_SUPPORT: 'true' }
  delete env.TS_AUTHKEY
  delete env.TS_AUTH_KEY
  const result = spawnSync('go', ['test', '-v', '-count=1', '-timeout=2m', '-run', pattern, '-overlay', overlay, '.'], {
    cwd: source,
    env,
    stdio: 'inherit',
  })
  if (result.error) throw result.error
  process.exitCode = result.status ?? 1
} finally {
  rmSync(work, { recursive: true, force: true })
}
