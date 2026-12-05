import type { Serve, Server } from 'bun'

export interface TailscaleConfig {
  control_url?: string
  auth_key?: string
  ephemeral?: boolean
  dir?: string
  hostname?: string
  port?: string | number
}

type OmitTransport<T> = T extends unknown ? Omit<T, 'unix' | 'fd' | 'reusePort' | 'ipv6Only' | 'tls'> : never
type Routes<T, R extends string> = Extract<Serve.Options<T, R>, { routes: unknown }>['routes']
type Options<T, R extends string> = (
  OmitTransport<Serve.Options<T, R>>
  | (Omit<OmitTransport<Serve.Options<T, R>>, 'routes' | 'fetch'> & { static: Routes<T, R> })
) & {
  /** @deprecated Use routes. */
  static?: Routes<T, R>
  tailscale?: TailscaleConfig
}

export function serve<T = undefined, R extends string = never>(options: Options<T, R>): Promise<Server<T>>
export function funnel<T = undefined, R extends string = never>(options: Options<T, R>): Promise<Server<T>>
declare const Tailscale: { serve: typeof serve; funnel: typeof funnel }
export default Tailscale
