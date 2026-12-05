import { mkdirSync, existsSync, mkdtempSync, realpathSync, renameSync, rmSync } from "node:fs"
import { spawnSync } from "node:child_process"
import { dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"

if (!["linux", "darwin"].includes(process.platform)) throw new Error("tailscale-js requires Linux or macOS")
const root = fileURLToPath(new URL("../", import.meta.url))
const include = process.env.NODE_INCLUDE_DIR ?? resolve(dirname(realpathSync(process.execPath)), "../include/node")
if (!existsSync(resolve(include, "node_api.h"))) throw new Error("Set NODE_INCLUDE_DIR to the directory containing node_api.h")
const tailscale = process.env.LIBTAILSCALE_INCLUDE_DIR ?? resolve(root, "../libtailscale")
if (!existsSync(resolve(tailscale, "tailscale.h"))) throw new Error("Set LIBTAILSCALE_INCLUDE_DIR to the directory containing tailscale.h")
mkdirSync(resolve(root, "build"), {recursive: true})
const target = process.platform === "darwin" ? ["-bundle", "-undefined", "dynamic_lookup"] : ["-shared", "-ldl"]
// Keep the previous addon usable by already-running processes and concurrent
// builds until the new shared object has been linked successfully.
const staging = mkdtempSync(resolve(root, "build/.compile-"))
const built = resolve(staging, "tailscale.node")
try {
  const result = spawnSync(process.env.CXX ?? "c++", [
    "-std=c++17", "-O2", "-Wall", "-Wextra", "-Werror", "-fPIC", "-pthread",
    "-I", include, "-I", tailscale, resolve(root, "native/addon.cc"),
    ...target, "-o", built,
  ], {stdio: "inherit"})
  if (result.error) throw result.error
  if (result.status === 0) renameSync(built, resolve(root, "build/tailscale.node"))
  else process.exitCode = result.status ?? 1
} finally {
  rmSync(staging, {recursive: true, force: true})
}
