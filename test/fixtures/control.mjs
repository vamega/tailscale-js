import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createInterface } from 'node:readline'

export async function startControl({ authKey, env } = {}) {
  const childEnv = { ...process.env, ...env }
  if (authKey !== undefined) childEnv.TSTESTCONTROL_REQUIRE_AUTHKEY = authKey
  const child = spawn(process.env.TSTESTCONTROL || 'tstestcontrol', [], {
    env: childEnv,
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  const exited = once(child, 'exit')
  const lines = createInterface({ input: child.stdout })
  const timer = setTimeout(() => child.kill('SIGKILL'), 15_000)
  const close = async () => {
    child.stdin.end()
    const deadline = setTimeout(() => child.kill('SIGKILL'), 5_000)
    try {
      const [code, signal] = await exited
      if (code !== 0) throw new Error(`test control exited with ${signal ?? code}`)
    } finally {
      clearTimeout(deadline)
    }
  }
  try {
    const [url] = await Promise.race([
      once(lines, 'line'),
      exited.then(([code, signal]) => {
        throw new Error(`test control exited before startup with ${signal ?? code}`)
      }),
    ])
    if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(url)) throw new Error('Invalid test control URL')
    return { url, close }
  } catch (error) {
    child.kill('SIGKILL')
    throw error
  } finally {
    clearTimeout(timer)
    lines.close()
  }
}
