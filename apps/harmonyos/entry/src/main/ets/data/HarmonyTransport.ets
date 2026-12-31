import { rcp } from '@kit.RemoteCommunicationKit'
import { Transport } from './PrivateApi'
import { destination, origin, statusError } from './Device'

export class HarmonyTransport implements Transport {
  async request(method: string, path: string, token: string, body: string, key: string): Promise<string> {
    const url = destination(method, path, token)
    const headers: Record<string, string> = {
      'Accept': 'application/json',
      'Cache-Control': 'no-store'
    }
    // v4.1 reads can filter by scope. A message POST must not claim support
    // for the separate, visible-on-screen memory presentation receipt.
    if (method === 'GET') headers['X-Memory-Scope'] = 'v4.1'
    if (token) headers['Authorization'] = 'Bearer ' + token
    if (key) headers['Idempotency-Key'] = key
    if (method === 'POST') {
      headers['Content-Type'] = 'application/json'
      headers['Origin'] = origin
    }
    const request = new rcp.Request(url, method === 'POST' ? 'POST' : 'GET', headers)
    if (body) request.content = body
    request.configuration = {
      transfer: { autoRedirect: false, timeout: { connectMs: 10000, transferMs: 65000 } }
    }
    let session: rcp.Session
    try {
      session = rcp.createSession()
    } catch {
      throw new Error('无法建立网络连接，请稍后再试。')
    }
    let response: rcp.Response
    try {
      response = await session.fetch(request)
    } catch {
      throw new Error('网络暂时无法连接。如已发送，请先刷新核对。')
    } finally {
      session.close()
    }
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw new Error(statusError(response.statusCode, token.length > 0))
    }
    const json = response.toString()
    if (!json) throw new Error('未收到有效结果，请刷新后核对。')
    return json
  }
}
