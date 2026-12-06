import { isMainThread } from "node:worker_threads"
import { lstatSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, isAbsolute, join, resolve } from "node:path"

let binding

const linuxNode = process.platform === "linux" && !process.versions.bun

function loadAddon() {
  const path = process.env.TAILSCALE_JS_ADDON_PATH ?? fileURLToPath(new URL("./build/tailscale.node", import.meta.url))
  if (!isAbsolute(path)) throw new Error("TAILSCALE_JS_ADDON_PATH must be absolute")
  try {
    return { path, addon: createRequire(import.meta.url)(path) }
  } catch (cause) {
    throw new Error(`Could not load tailscale-js addon at ${path}. Build the addon or set TAILSCALE_JS_ADDON_PATH. ${cause.message}`, {cause})
  }
}

function libraryPath(path) {
  const override = process.env.LIBTAILSCALE_SO_PATH || process.env.LIBTAILSCALE_PATH
  const name = process.platform === "darwin" ? "libtailscale.dylib" : "libtailscale.so"
  const sibling = join(dirname(path), name)
  // Explicit paths and packaged sidecars are authoritative, including a broken sidecar symlink.
  if (override) return resolve(override)
  return lstatSync(sibling, {throwIfNoEntry: false}) ? sibling : name
}

function prepare(addon, library) {
  if (typeof addon.prepareChildWatcher !== "function") throw new Error("Rebuild the tailscale-js addon for Linux Node child-process support")
  addon.prepareChildWatcher(isMainThread, library)
}

export function prepareMainThread() {
  if (!linuxNode || !isMainThread) return
  const { path, addon } = loadAddon()
  prepare(addon, libraryPath(path))
}

/** Resolve native artifacts only on first use. */
export function loadBinding() {
  if (binding) return binding
  const { path, addon } = loadAddon()
  const library = libraryPath(path)
  if (linuxNode) prepare(addon, library)
  try {
    addon.open(library, linuxNode)
  } catch (cause) {
    throw new Error(`Could not load libtailscale from ${library}. Set LIBTAILSCALE_SO_PATH to a compatible shared library. ${cause.message}`, {cause})
  }
  binding = {
    call: addon.call,
    callAsync(...args) {
      return new Promise((resolve, reject) => {
        addon.request(...args, (error, value) => error ? reject(error) : resolve(value))
      })
    },
  }
  return binding
}
