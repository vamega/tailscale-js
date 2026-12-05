import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

test('workers share the loaded DSO and an incompatible ABI fails until process exit', t => {
  const library = process.env.LIBTAILSCALE_SO_PATH || process.env.LIBTAILSCALE_PATH
  if (!library) return t.skip('set LIBTAILSCALE_SO_PATH or LIBTAILSCALE_PATH to test native library identity')
  const addon = process.env.TAILSCALE_JS_ADDON_PATH ?? fileURLToPath(new URL('../build/tailscale.node', import.meta.url))
  const dir = mkdtempSync(join(tmpdir(), 'tailscale-js-abi-'))
  try {
    const alias = join(dir, 'same-library')
    const other = join(dir, 'incompatible-library')
    symlinkSync(resolve(library), alias)
    // Build a loadable DSO that does not export the libtailscale API. A missing
    // file would exercise dlopen failure, which is a different recovery path.
    const compile = spawnSync(process.env.CC || 'cc', [
      process.platform === 'darwin' ? '-dynamiclib' : '-shared', '-fPIC', '-x', 'c', '-', '-o', other,
    ], { input: 'int example(void) { return 42; }', encoding: 'utf8' })
    if (compile.error) throw compile.error
    assert.equal(compile.status, 0, compile.stderr)
    const script = fileURLToPath(new URL('./fixtures/library-open.mjs', import.meta.url))
    for (const mode of ['worker', 'incompatible']) {
      const child = spawnSync(process.execPath, [script, mode, addon, resolve(library), alias, other], {
        encoding: 'utf8', timeout: 15_000,
      })
      if (child.error) throw child.error
      assert.equal(child.status, 0, child.stderr)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
