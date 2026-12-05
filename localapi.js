import { request } from "node:http"

export function localRequest(loopback, path, { body, etag, signal } = {}) {
  const headers = {
    'Sec-Tailscale': 'localapi',
    Authorization: 'Basic ' + Buffer.from(':' + loopback.localAPICredential).toString('base64'),
  }
  if (etag) headers['If-Match'] = etag
  if (body) headers['Content-Type'] = 'application/json'
  return new Promise((resolve, reject) => {
    const req = request(new URL('/localapi/v0/' + path, 'http://' + loopback.address), {
      method: body ? 'POST' : 'GET', headers, agent: false, signal,
    }, async response => {
      if (response.statusCode === 200) return resolve(response)
      try {
        reject(new Error(`Tailscale LocalAPI ${path}: ${response.statusCode} ${await readBody(response)}`))
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    req.end(body && JSON.stringify(body))
  })
}

export async function readBody(response) {
  response.setEncoding('utf8')
  let body = ''
  for await (const chunk of response) body += chunk
  return body
}
