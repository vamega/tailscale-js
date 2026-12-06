import {adoptSocket} from '../socket.js'
import assert from 'node:assert/strict'
await Promise.all(process.argv.slice(2).map(async (n,i) => {
 const sock=adoptSocket(Number(n))
 const data=[]
 for await (const buf of sock) data.push(buf)
 assert.deepEqual(Buffer.concat(data),Buffer.from([i]))
 sock.end()
}))
