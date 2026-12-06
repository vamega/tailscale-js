import { closeSync } from "node:fs"
import { Socket } from "node:net"

// libtailscale transfers an already-connected Unix socketpair descriptor.
// Bun adopts it in connect({ fd }); Node adopts it in the constructor.
export const sockets = new WeakMap()
export function adoptSocket(fd) {
  try {
    const socket = process.versions.bun ? new Socket({ allowHalfOpen: true }).connect({ fd }) : new Socket({ fd, readable: true, writable: true, allowHalfOpen: true }); sockets.set(socket,fd); return socket
  } catch (error) {
    closeSync(fd)
    throw error
  }
}
