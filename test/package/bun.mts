import Tailscale, { funnel, serve, type TailscaleConfig } from 'tailscale-js'

const tailscale: TailscaleConfig = { hostname: 'typed', port: 443 }
const server = await serve({
  tailscale,
  routes: {
    '/hello/:who': req => {
      // @ts-expect-error Only the named route parameter is available.
      req.params.unmatched
      return new Response(req.params.who)
    },
  },
})
await server.stop(true)
await Tailscale.serve({ tailscale, static: { '/ping': new Response('pong') } })
// @ts-expect-error Funnel has the same hostname constraint as serve.
await funnel({ tailscale: { hostname: false }, fetch: () => new Response() })
