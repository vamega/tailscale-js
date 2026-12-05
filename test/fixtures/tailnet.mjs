import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startControl } from './control.mjs'

// libtailscale reads the environment when its Go runtime initializes.
process.env.TS_NO_LOGS_NO_SUPPORT = 'true'
export const { TailscaleNode } = await import('tailscale-js')

export async function withTailnet(run, { authKey } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'tailscale-js-'))
  const nodes = []
  let control
  try {
    control = await startControl({ authKey })
    function createNode(hostname, options = {}) {
      const node = new TailscaleNode({
        hostname, dir: join(dir, hostname), controlURL: control.url, logFD: -1, ...options,
      })
      nodes.push(node)
      return node
    }
    return await run(createNode)
  } finally {
    try {
      await Promise.all(nodes.map(node => node.close()))
    } finally {
      try {
        await control?.close()
      } finally {
        await rm(dir, { recursive: true, force: true })
      }
    }
  }
}
