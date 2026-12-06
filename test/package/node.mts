import { TailscaleNode, type TailscaleConfig } from 'tailscale-js'
import { tailscale_getips, tailscale_listen_funnel } from 'tailscale-js/libtailscale'

await import('tailscale-js/preload')
const machine = new TailscaleNode({ controlURL: 'http://localhost', ephemeral: true })
const status = await machine.status()
status.BackendState.toLowerCase()
const config: TailscaleConfig = { control_url: 'http://localhost', auth_key: 'test-key' }
// @ts-expect-error Bun's compatibility API expects a hostname string.
config.hostname = 1
// @ts-expect-error The Node entry point works without ambient Bun types.
Bun.serve({})
const ips = tailscale_getips(123)
if (ips.success) ips.value.map(ip => ip.toUpperCase())
tailscale_listen_funnel(123, { funnel_only: true })
