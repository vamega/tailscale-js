import { createRequire } from "node:module"
import { fileURLToPath } from "node:url"
import { isAbsolute, resolve } from "node:path"

let binding

/** Resolve native artifacts only when a caller actually constructs a node. */
export function loadBinding() {
  if (binding) return binding
  const path = process.env.TAILSCALE_JS_ADDON_PATH ?? fileURLToPath(new URL("./build/tailscale.node", import.meta.url))
  if (!isAbsolute(path)) throw new Error("TAILSCALE_JS_ADDON_PATH must be absolute")
  const require = createRequire(import.meta.url)
  const library = process.env.LIBTAILSCALE_SO_PATH ?? process.env.LIBTAILSCALE_PATH
  try {
    const addon = require(path)
    addon.open(library ? resolve(library) : process.platform === "darwin" ? "libtailscale.dylib" : "libtailscale.so")
    binding = addon
    return binding
  } catch (cause) {
    throw new Error(`Could not load tailscale-js native binding (${path}): ${cause.message}. Build the addon and set LIBTAILSCALE_SO_PATH to the current libtailscale shared library.`, {cause})
  }
}
