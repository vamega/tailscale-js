/**
 * Synchronous, POSIX file descriptor API for callers running on a dedicated worker.
 * Own each server on its creating thread. Give each listener a single reader.
 * Use TailscaleNode from the package root when the JS event loop must stay responsive.
 */
export type Result<T = undefined> = { success: true; value: T } | { success: false; error: string }
export type tailscale_t = number
export type tailscale_listener_t = number
export type tailscale_conn_t = number
export type tailscale_network = "tcp" | "udp"
export const EBADF: number, ERANGE: number, EAGAIN: number

export function tailscale_new(): tailscale_t
export function tailscale_start(sd: tailscale_t): Result
export function tailscale_up(sd: tailscale_t): Result
export function tailscale_close(sd: tailscale_t): Result

export function tailscale_set_dir(sd: tailscale_t, dir: string): Result
export function tailscale_set_hostname(sd: tailscale_t, hostname: string): Result
export function tailscale_set_authkey(sd: tailscale_t, authKey: string): Result
export function tailscale_set_control_url(sd: tailscale_t, controlURL: string): Result
export function tailscale_set_ephemeral(sd: tailscale_t, ephemeral: boolean): Result
/** The caller retains ownership of fd. Pass -1 to discard logs. */
export function tailscale_set_logfd(sd: tailscale_t, fd: number): Result

export function tailscale_getips(sd: tailscale_t): Result<string[]>
export function tailscale_status_json(sd: tailscale_t): Result<string>
export function tailscale_cert_domains(sd: tailscale_t): Result<{ domains: string[] }>
export function tailscale_loopback(sd: tailscale_t): Result<{
  address: string
  proxyCredential: string
  localAPICredential: string
}>

/** The caller owns the returned connection and must close its fd exactly once. */
export function tailscale_dial(sd: tailscale_t, options: { network?: tailscale_network; addr: string }): Result<tailscale_conn_t>
/** The caller owns the returned listener and must close its fd exactly once. */
export function tailscale_listen(sd: tailscale_t, options?: { network?: tailscale_network; addr?: string }): Result<tailscale_listener_t>
/** Blocks the worker until a connection is available. The caller owns the returned fd. */
export function tailscale_accept(listener: tailscale_listener_t): Result<tailscale_conn_t>
/** Returns { success: false, error: "EAGAIN" } when no connection is ready. Use one reader per listener. */
export function tailscale_accept_nonblocking(listener: tailscale_listener_t): Result<tailscale_conn_t>
export function tailscale_getremoteaddr(listener: tailscale_listener_t, conn: tailscale_conn_t): Result<string>
/** @deprecated Upstream libtailscale has no Funnel listener fd. Returns a failure. Use Tailscale.funnel(). */
export function tailscale_listen_funnel(sd: tailscale_t, options?: {
  network?: tailscale_network
  addr?: string
  funnel_only?: boolean
}): Result<tailscale_listener_t>
