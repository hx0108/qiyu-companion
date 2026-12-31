import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { pathToFileURL } from 'node:url'

const host = '127.0.0.1'
export const localConfig = Object.freeze({ market:'SA', environment:'LOCAL_SYNTHETIC', external:false })
const bootstrap = JSON.stringify({
  market:'SA', environment:'LOCAL_SYNTHETIC', locales:['ar-SA','en'], timeZone:'Asia/Riyadh',
  capabilities:{ preview:true, registration:false, chat:false, memory:false, voice:false, payment:false }
})
const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/app.mjs', ['app.mjs', 'text/javascript; charset=utf-8']],
  ['/samarna.png', ['samarna.png', 'image/png']],
  ['/scenes.webp', ['scenes.webp', 'image/webp']],
  ['/oasis.webp', ['oasis.webp', 'image/webp']]
])
const headers = {
  'Cache-Control':'no-store',
  'Content-Security-Policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  'X-Content-Type-Options':'nosniff',
  'Permissions-Policy':'microphone=(), camera=(), geolocation=()',
  'Referrer-Policy':'no-referrer',
  'Cross-Origin-Resource-Policy':'same-origin'
}

export async function startPreview(config, port = 0) {
  if (!config || Object.getPrototypeOf(config) !== Object.prototype ||
      Object.keys(config).length !== Object.keys(localConfig).length ||
      !Object.entries(localConfig).every(([key,val]) => Object.hasOwn(config,key) && config[key] === val)) {
    throw new Error('LOCAL_CONFIG_REQUIRED')
  }

  const server = createServer({ requestTimeout:5000 }, async (request,response) => {
    const send = (code,body='',mime='text/plain; charset=utf-8') => {
      response.writeHead(code,{...headers,'Content-Type':mime})
      response.end(body)
    }
    const h = request.headers
    const expected = host+':'+request.socket.localPort
    if (h.host !== expected || (h.origin && h.origin !== 'http://'+expected) ||
        (h['sec-fetch-site'] && !['same-origin','none'].includes(h['sec-fetch-site'])) ||
        Object.keys(h).some(k => /^(authorization$|proxy-authorization$|cookie$|forwarded$|x-)/.test(k))) {
      return send(403)
    }
    if (request.method !== 'GET') return send(405)
    if (request.url === '/me/v1/bootstrap') return send(200,bootstrap,'application/json')
    const resource = files.get(request.url)
    if (!resource) return send(404)
    const [file,mime] = resource
    try {
      const data = await readFile(new URL('../web/'+file,import.meta.url))
      send(200,data,mime)
    } catch {
      send(503,'LOCAL_ASSET_UNAVAILABLE')
    }
  })
  await new Promise((resolve,reject) => {
    server.once('error',reject)
    server.listen(port,host,resolve)
  })
  return server
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = await startPreview(localConfig)
  console.log('ME-SA | local samples only | http://'+host+':'+server.address().port+'/')
}
