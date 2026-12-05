import { closeSync } from "node:fs"
import { Socket } from "node:net"

// libtailscale transfers an already-connected Unix socketpair descriptor.
// Bun adopts it in connect({ fd }); Node adopts it in the constructor.
export function adoptSocket(fd) {
  try {
    if (process.versions.bun) return new Socket({ allowHalfOpen: true }).connect({ fd })
    return new Socket({ fd, readable: true, writable: true, allowHalfOpen: true })
  } catch (error) {
    closeSync(fd)
    throw error
  }
}
