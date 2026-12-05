import { closeSync } from "node:fs"
import { isIP } from "node:net"
import { createInterface } from "node:readline"
import { localRequest } from "./localapi.js"
import { loadBinding } from "./binding.js"
import { adoptSocket } from "./socket.js"

function cstring(name, value) {
  if (typeof value !== "string" || value.includes("\0") || !value.length) {
    throw new TypeError(`${name} must be a non-empty string without NUL bytes`)
  }
  return value
}

function configure(handle, options) {
  const binding = loadBinding()
  for (const [key, op] of Object.entries({dir: "dir", hostname: "hostname", authKey: "authkey", controlURL: "control_url"})) {
    if (options[key] !== undefined) binding.call(op, handle, cstring(key, options[key]))
  }
  if (options.ephemeral !== undefined) {
    if (typeof options.ephemeral !== "boolean") throw new TypeError("ephemeral must be a boolean")
    binding.call("ephemeral", handle, Number(options.ephemeral))
  }
  if (options.logFD !== undefined) {
    if (!Number.isInteger(options.logFD) || options.logFD < -1 || options.logFD > 0x7fffffff)
      throw new TypeError("logFD must be -1 or a file descriptor")
    binding.call("logfd", handle, options.logFD)
  }
}

class Listener {
  #binding = loadBinding()
  #fd
  #adopt
  #onClose
  #accepting = false

  constructor(fd, adopt, onClose) {
    this.#fd = fd
    this.#adopt = adopt
    this.#onClose = onClose
  }

  async accept() {
    if (this.#fd === null) throw new Error("listener is closed")
    if (this.#accepting) throw new Error("accept already pending on this listener")
    this.#accepting = true
    try {
      await this.#binding.callAsync("waitReadable", this.#fd)
      if (this.#fd === null) throw new Error("listener is closed")
      // There is exactly one consumer. The synchronized Go accept reads
      // one ready SCM_RIGHTS record and gives us a new owned descriptor.
      const fd = this.#binding.call("accept", this.#fd)
      let remoteAddress
      try {
        remoteAddress = this.#binding.call("remoteaddr", this.#fd, fd)
      } catch (error) {
        closeSync(fd)
        throw error
      }
      const socket = await this.#adopt(fd)
      socket.tailnetRemoteAddress = remoteAddress.replace(/^\[(.*)\]$/, "$1")
      return socket
    } finally {
      this.#accepting = false
    }
  }

  close() {
    if (this.#fd === null) return
    const fd = this.#fd
    this.#fd = null
    try {
      this.#binding.call("closeListener", fd)
    } finally {
      this.#onClose()
    }
  }
}

/** A single userspace tsnet machine. Release it with await close(). */
export class TailscaleNode {
  #binding
  #handle
  #start
  #stop = new AbortController()
  #closed = false
  #closing
  #queue = Promise.resolve()
  #active
  #listeners = new Set()
  #sockets = new Set()

  constructor(options = {}) {
    if (!options || typeof options !== "object" || Array.isArray(options))
      throw new TypeError("expected TailscaleNode options")
    this.#binding = loadBinding()
    this.#handle = this.#binding.call("new")
    try {
      configure(this.#handle, options)
    } catch (error) {
      this.#binding.call("close", this.#handle)
      throw error
    }
  }

  start() {
    if (this.#closed) return Promise.reject(new Error("node is closed"))
    return this.#start ??= this.#binding.callAsync("start", this.#handle)
  }

  // The Go C API stores lastErr on the server. Keep operations ordered so
  // each rejection reports the failure of the operation that caused it.
  #run(op, ...args) {
    if (this.#closed) return Promise.reject(new Error("node is closed"))
    const task = this.#queue.then(async () => {
      await this.start()
      if (this.#closed) throw new Error("node is closed")
      this.#active = op
      try {
        const result = await this.#binding.callAsync(op, this.#handle, ...args)
        if (this.#closed) {
          if (op === "dial") closeSync(result)
          if (op === "listen") this.#binding.call("closeListener", result)
          throw new Error("node is closed")
        }
        return result
      } finally {
        this.#active = undefined
      }
    })
    this.#queue = task.catch(() => {})
    return task
  }

  // libtailscale calls Up/Dial with context.Background(). While enrollment
  // is pending even a concurrent native close can leave that call blocked.
  // Watch the same IPN state transitions over a cancellable LocalAPI request
  // before entering those C functions.
  async #waitRunning() {
    if ((await this.status()).BackendState === "Running") return
    const signal = this.#stop.signal
    const local = await this.loopback()
    const stream = await localRequest(local, "watch-ipn-bus?mask=2", { signal })
    const lines = createInterface({ input: stream })
    let cancel
    try {
      await new Promise((resolve, reject) => {
        cancel = () => reject(signal.reason)
        signal.addEventListener("abort", cancel, { once: true })
        signal.throwIfAborted()
        lines.on("line", line => {
          try {
            const event = JSON.parse(line)
            if (event.ErrMessage) reject(new Error(event.ErrMessage))
            if (event.State === 6) resolve() // ipn.Running
          } catch (error) { reject(error) }
        })
        stream.once("error", reject)
        lines.once("close", () => reject(new Error("Tailscale enrollment watcher closed")))
      })
    } finally {
      signal.removeEventListener("abort", cancel)
      lines.close()
      stream.destroy()
    }
  }

  async up() {
    await this.#waitRunning()
    await this.#run("up")
  }
  async status() { return JSON.parse(await this.#run("status")) }
  async ips() { return (await this.#run("ips")).split(",").filter(isIP) }
  async loopback() { return this.#run("loopback") }

  async #adopt(fd) {
    const socket = await adoptSocket(fd)
    if (this.#closed) {
      socket.destroy()
      throw new Error("node is closed")
    }
    this.#sockets.add(socket)
    socket.once("close", () => this.#sockets.delete(socket))
    return socket
  }

  async dial(address, network = "tcp") {
    cstring("network", network)
    cstring("address", address)
    await this.#waitRunning()
    return this.#adopt(await this.#run("dial", network, address))
  }

  async listen(address, network = "tcp") {
    const fd = await this.#run("listen", cstring("network", network), cstring("address", address))
    if (this.#closed) {
      this.#binding.call("closeListener", fd)
      throw new Error("node is closed")
    }
    const listener = new Listener(fd, fd => this.#adopt(fd), () => this.#listeners.delete(listener))
    this.#listeners.add(listener)
    return listener
  }

  close() {
    if (this.#closing) return this.#closing
    this.#closed = true
    this.#stop.abort(new Error("node is closed"))
    return this.#closing = this.#shutdown()
  }

  async #shutdown() {
    // The underlying implementation can only cancel acquisition after an
    // explicit successful start. Never race close() against start().
    await this.#start?.catch(() => {})
    let failure
    for (const listener of this.#listeners) {
      try { listener.close() } catch (error) { failure ??= error }
    }
    for (const socket of this.#sockets) socket.destroy()
    // Most C calls are finite. up and dial may wait for a remote machine
    // and require the concurrent native close to interrupt them.
    if (this.#active !== "up" && this.#active !== "dial") await this.#queue
    try {
      await this.#binding.callAsync("close", this.#handle)
    } finally {
      await this.#queue
    }
    if (failure) throw failure
  }
}
