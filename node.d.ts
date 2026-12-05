import type { Socket } from "node:net"

export interface TailscaleOptions {
  dir?: string
  hostname?: string
  authKey?: string
  controlURL?: string
  ephemeral?: boolean
  /** Output descriptor, or -1 for silent logging. Caller retains ownership. */
  logFD?: number
}

export interface TailscaleStatus {
  BackendState: string
  AuthURL?: string
  TailscaleIPs?: string[]
  CertDomains?: string[]
  Self?: { DNSName: string; [key: string]: unknown }
  [key: string]: unknown
}

export interface TailnetSocket extends Socket {
  readonly tailnetRemoteAddress: string
}

export interface TailscaleListener {
  accept(): Promise<TailnetSocket>
  close(): void
}

export class TailscaleNode {
  constructor(options?: TailscaleOptions)
  start(): Promise<void>
  up(): Promise<void>
  status(): Promise<TailscaleStatus>
  ips(): Promise<string[]>
  loopback(): Promise<{ address: string; proxyCredential: string; localAPICredential: string }>
  listen(address: string, network?: string): Promise<TailscaleListener>
  dial(address: string, network?: string): Promise<Socket>
  close(): Promise<void>
}
