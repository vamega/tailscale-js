import { loadBinding } from "./binding.js"
import { closeSync } from "node:fs"
import { Socket } from "node:net"

// libtailscale transfers an already-connected Unix socketpair descriptor.
// Bun adopts it in connect({ fd }); Node adopts it in the constructor.
export function adoptSocket(fd) {
  try {
    if (process.versions.bun) return new Socket({ allowHalfOpen: true }).connect({ fd })
    const bind = loadBinding()
    bind.call("peek", fd)
    const sock = new Socket({ fd, readable: true, writable: true, allowHalfOpen: true })
    sock.on("end", () => console.error("END fd", fd, "rx", sock.bytesRead, "tx", sock.bytesWritten))
    const onread = sock._handle.onread
    sock._handle.onread = function(buffer) {
      if (!sock.bytesRead || !buffer) console.error("UV read fd",fd,"buffer", buffer?.byteLength, "count",sock.bytesRead)
      return onread.call(this, buffer)
    }
    return sock
  } catch (error) {
    closeSync(fd)
    throw error
  }
}
