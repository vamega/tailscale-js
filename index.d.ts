export * from "./node.js"
// These convenience servers require Bun. The Bun export condition supplies
// Bun's full routing and Server types for consumers using that runtime.
export interface TailscaleConfig {
  control_url?: string
  auth_key?: string
  ephemeral?: boolean
  dir?: string
  hostname?: string
  port?: string | number
}
type BunOptions = typeof globalThis extends { Bun: { serve: (options: infer O) => unknown } } ? O : never
type BunServer = typeof globalThis extends { Bun: { serve: (...args: any[]) => infer S } } ? S : never
export declare function serve(options: BunOptions & { tailscale?: TailscaleConfig }): Promise<BunServer>
export declare function funnel(options: BunOptions & { tailscale?: TailscaleConfig }): Promise<BunServer>
declare const tailscale: { serve: typeof serve; funnel: typeof funnel }
export default tailscale
