import { parentPort, workerData } from 'node:worker_threads'
import { loadBinding } from '../../binding.js'

const binding = loadBinding()
const handle = binding.call('new')
binding.call('dir', handle, workerData)
binding.call('hostname', handle, 'worker-listener')
binding.call('control_url', handle, 'http://127.0.0.1:1')
binding.call('logfd', handle, -1)
await binding.callAsync('start', handle)
const fd = await binding.callAsync('listen', handle, 'tcp', ':8193')
const pending = binding.callAsync('waitReadable', fd)
parentPort.postMessage({ handle, fd })
await pending
