// Synchronous compatibility API. Use a dedicated worker for blocking operations.
import { constants } from "node:os"
import { isIP } from "node:net"
import { loadBinding } from "./binding.js"

export const { EBADF, ERANGE, EAGAIN } = constants.errno

const nodes = new Map()

function call(operation, ...args) {
  return loadBinding().call(operation, ...args)
}

function result(fn) {
  try {
    return { success: true, value: fn() }
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : String(error) }
  }
}

function started(sd) {
  if (!nodes.has(sd)) throw new Error("EBADF: unknown or closed Tailscale server")
  return nodes.get(sd)
}

function start(sd) {
  if (!started(sd)) {
    call("start", sd)
    nodes.set(sd, true)
  }
}

function afterStart(operation, sd, ...args) {
  start(sd)
  return call(operation, sd, ...args)
}

function configure(sd, option, value) {
  return result(() => {
    if (started(sd)) throw new Error("Configure the server before starting it")
    call(option, sd, value)
  })
}

export function tailscale_new() {
  const sd = call("new")
  nodes.set(sd, false)
  return sd
}

export function tailscale_close(sd) {
  return result(() => {
    if (!nodes.delete(sd)) throw new Error("EBADF: unknown or closed Tailscale server")
    call("close", sd)
  })
}

export function tailscale_start(sd) {
  return result(() => start(sd))
}

export function tailscale_up(sd) {
  return result(() => {
    afterStart("up", sd)
  })
}

export function tailscale_set_authkey(sd, authKey) {
  return configure(sd, "authkey", authKey)
}

export function tailscale_set_control_url(sd, controlURL) {
  return configure(sd, "control_url", controlURL)
}

export function tailscale_set_dir(sd, dir) {
  return configure(sd, "dir", dir)
}

export function tailscale_set_ephemeral(sd, ephemeral) {
  if (typeof ephemeral !== "boolean") return { success: false, error: "Expected a boolean for ephemeral" }
  return configure(sd, "ephemeral", Number(ephemeral))
}

export function tailscale_set_hostname(sd, hostname) {
  return configure(sd, "hostname", hostname)
}

export function tailscale_set_logfd(sd, logFD) {
  return configure(sd, "logfd", logFD)
}

export function tailscale_getips(sd) {
  return result(() => {
    // A node that has never started has no IPs and no tsnet backend to query.
    if (!started(sd)) return []
    return call("ips", sd).split(",").filter(isIP)
  })
}

export function tailscale_dial(sd, { network = "tcp", addr } = {}) {
  return result(() => afterStart("dial", sd, network, addr))
}

export function tailscale_listen(sd, { network = "tcp", addr = ":1999" } = {}) {
  return result(() => afterStart("listen", sd, network, addr))
}

export function tailscale_accept(listener) {
  return result(() => call("accept", listener))
}

export function tailscale_accept_nonblocking(listener) {
  return result(() => {
    if (!Number.isInteger(listener) || listener < 0) throw new Error("EBADF: invalid listener descriptor")
    if (!call("readable", listener)) throw new Error("EAGAIN")
    return call("accept", listener)
  })
}

export function tailscale_getremoteaddr(listener, conn) {
  return result(() => {
    const address = call("remoteaddr", listener, conn)
    // libtailscale preserves the brackets around an IPv6 peer.
    return address.startsWith("[") && address.endsWith("]") ? address.slice(1, -1) : address
  })
}

export function tailscale_loopback(sd) {
  return result(() => afterStart("loopback", sd))
}

export function tailscale_status_json(sd) {
  return result(() => afterStart("status", sd))
}

export function tailscale_cert_domains(sd) {
  return result(() => {
    const status = JSON.parse(afterStart("status", sd))
    return { domains: status.CertDomains ?? [] }
  })
}

export function tailscale_listen_funnel(_sd, _options) {
  return {
    success: false,
    error: "Upstream libtailscale has no Funnel listener fd. Use Tailscale.funnel() to serve public HTTPS.",
  }
}
