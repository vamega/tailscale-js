// Build an installable archive for this host from the same files as npm pack.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const dest = process.argv[2]
if (!dest || process.argv.length !== 3) throw new Error('Usage: node tools/pack-native.mjs OUTPUT_DIRECTORY')
if (!['linux', 'darwin'].includes(process.platform)) throw new Error('Packaging requires Linux or macOS')
const lib = process.env.LIBTAILSCALE_SO_PATH || process.env.LIBTAILSCALE_PATH
if (!lib) throw new Error('Set LIBTAILSCALE_SO_PATH to the library to bundle')
const libName = process.platform === 'darwin' ? 'libtailscale.dylib' : 'libtailscale.so'
const addon = process.env.TAILSCALE_JS_ADDON_PATH || join(root, 'build/tailscale.node')
const license = process.env.LIBTAILSCALE_LICENSE || resolve(root, '../libtailscale/LICENSE')
const libc = process.platform === 'linux' ? (process.report.getReport().header.glibcVersionRuntime ? 'glibc' : 'musl') : undefined
const target = [process.platform, process.arch, libc].filter(Boolean).join('-')

const output = resolve(dest)
mkdirSync(output, { recursive: true })
const work = mkdtempSync(join(tmpdir(), 'tailscale-js-pack-'))
try {
  const [source] = JSON.parse(execFileSync('npm', ['pack', '--dry-run', '--ignore-scripts', '--json'], { cwd: root, encoding: 'utf8' }))
  for (const { path } of source.files) {
    mkdirSync(dirname(join(work, path)), { recursive: true })
    copyFileSync(join(root, path), join(work, path))
  }
  mkdirSync(join(work, 'build'), { recursive: true })
  mkdirSync(join(work, 'licenses'), { recursive: true })
  copyFileSync(addon, join(work, 'build/tailscale.node'))
  copyFileSync(lib, join(work, 'build', libName))
  copyFileSync(license, join(work, 'licenses/libtailscale.txt'))
  const pkgFile = join(work, 'package.json')
  const pkg = JSON.parse(readFileSync(pkgFile, 'utf8'))
  pkg.private = true
  pkg.cpu = [process.arch]
  pkg.os = [process.platform]
  if (libc) pkg.libc = [libc]
  pkg.files.push('build/tailscale.node', 'build/' + libName, 'licenses/libtailscale.txt')
  pkg.tailscaleNative = { libtailscaleSha256: createHash('sha256').update(readFileSync(join(work, 'build', libName))).digest('hex') }
  writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n')

  // Load through the public API from the staged package. This catches a stale
  // addon even when its synchronous operations still match the C library.
  const env = { ...process.env }
  for (const key of ['TAILSCALE_JS_ADDON_PATH', 'LIBTAILSCALE_SO_PATH', 'LIBTAILSCALE_PATH']) delete env[key]
  execFileSync(process.execPath, ['--input-type=module', '-e',
    'import { TailscaleNode } from "./index.js"; await new TailscaleNode({ logFD: -1 }).close()'],
  { cwd: work, env, stdio: 'inherit' })

  // Rename on the destination filesystem only after npm finishes writing.
  const staging = mkdtempSync(join(output, '.tailscale-js-pack-'))
  try {
    const [packed] = JSON.parse(execFileSync('npm', ['pack', '--ignore-scripts', '--json', '--pack-destination', staging], { cwd: work, encoding: 'utf8' }))
    const archive = join(output, packed.filename.replace(/\.tgz$/, '-' + target + '.tgz'))
    renameSync(join(staging, packed.filename), archive)
    console.log(archive)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
} finally {
  rmSync(work, { recursive: true, force: true })
}
