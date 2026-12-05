import { lstatSync } from "node:fs"
import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { dirname, isAbsolute, join, resolve } from "node:path"

let binding

/** Resolve native artifacts only when a caller actually constructs a node. */
export function loadBinding() {
  if (binding) return binding
  const path = process.env.TAILSCALE_JS_ADDON_PATH ?? fileURLToPath(new URL("./build/tailscale.node", import.meta.url))
  if (!isAbsolute(path)) throw new Error("TAILSCALE_JS_ADDON_PATH must be absolute")
  let addon
  try {
    addon = createRequire(import.meta.url)(path)
  } catch (cause) {
    throw new Error(`Could not load tailscale-js addon at ${path}. Build the addon or set TAILSCALE_JS_ADDON_PATH. ${cause.message}`, {cause})
  }

  const override = process.env.LIBTAILSCALE_SO_PATH || process.env.LIBTAILSCALE_PATH
  const name = process.platform === "darwin" ? "libtailscale.dylib" : "libtailscale.so"
  const sibling = join(dirname(path), name)
  // Explicit paths and packaged sidecars are authoritative, including a broken sidecar symlink.
  let library = name
  if (override) library = resolve(override)
  else if (lstatSync(sibling, {throwIfNoEntry: false})) library = sibling
  try {
    addon.open(library)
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
