import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const addon = process.env.TAILSCALE_JS_ADDON_PATH ?? fileURLToPath(new URL('../build/tailscale.node', import.meta.url))
const name = process.platform === 'darwin' ? 'libtailscale.dylib' : 'libtailscale.so'
const bindingURL = new URL('../binding.js', import.meta.url).href
const probe = `
  import(${JSON.stringify(bindingURL)}).then(({ loadBinding }) => {
    const binding = loadBinding()
    const handle = binding.call('new')
    binding.call('close', handle)
  }).catch(error => { console.error(error.message); process.exitCode = 1 })
`

function run(addonPath, overrides = {}) {
  const env = { ...process.env, TAILSCALE_JS_ADDON_PATH: addonPath }
  delete env.LIBTAILSCALE_SO_PATH
  delete env.LIBTAILSCALE_PATH
  const child = spawnSync(process.execPath, ['-e', probe], {
    env: { ...env, ...overrides }, encoding: 'utf8', timeout: 15_000,
  })
  if (child.error) throw child.error
  return child
}

test('library errors identify the selected override or a broken packaged sidecar', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tailscale-js-selection-'))
  try {
    const addonPath = join(dir, 'tailscale.node')
    copyFileSync(addon, addonPath)
    const sibling = join(dir, name)
    const missing = join(dir, 'removed-library')
    symlinkSync(missing, sibling)
    for (const [overrides, expected] of [
      [{ LIBTAILSCALE_SO_PATH: missing, LIBTAILSCALE_PATH: '/ignored' }, missing],
      [{ LIBTAILSCALE_PATH: missing }, missing],
      [{}, sibling],
    ]) {
      const child = run(addonPath, overrides)
      assert.equal(child.status, 1, child.stderr)
      assert.ok(child.stderr.includes(`Could not load libtailscale from ${expected}.`), child.stderr)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('opens a real library by explicit path, adjacent sidecar, or system linker search', t => {
  const library = process.env.LIBTAILSCALE_SO_PATH || process.env.LIBTAILSCALE_PATH
  if (!library) return t.skip('set LIBTAILSCALE_SO_PATH or LIBTAILSCALE_PATH to test relocating the shared library')
  const dir = mkdtempSync(join(tmpdir(), 'tailscale-js-selection-'))
  try {
    const addonPath = join(dir, 'tailscale.node')
    copyFileSync(addon, addonPath)
    const sibling = join(dir, name)
    symlinkSync(join(dir, 'missing'), sibling)
    let child = run(addonPath, { LIBTAILSCALE_SO_PATH: library, LIBTAILSCALE_PATH: '/ignored' })
    assert.equal(child.status, 0, child.stderr)
    child = run(addonPath, { LIBTAILSCALE_PATH: library })
    assert.equal(child.status, 0, child.stderr)

    unlinkSync(sibling)
    symlinkSync(resolve(library), sibling)
    child = run(addonPath)
    assert.equal(child.status, 0, child.stderr)

    unlinkSync(sibling)
    const searchDir = join(dir, 'system')
    mkdirSync(searchDir)
    symlinkSync(resolve(library), join(searchDir, name))
    const variable = process.platform === 'darwin' ? 'DYLD_LIBRARY_PATH' : 'LD_LIBRARY_PATH'
    child = run(addonPath, { [variable]: [searchDir, process.env[variable]].filter(Boolean).join(':') })
    assert.equal(child.status, 0, child.stderr)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
