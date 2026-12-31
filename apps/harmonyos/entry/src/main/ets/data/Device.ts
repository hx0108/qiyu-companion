export const origin = 'https://qiyu.qualisense.top'

// Keep login outside the business gateway. Never forward any user-supplied URL.
export function destination(method: string, path: string, token: string): string {
  const root = origin + '/api/email-pilot'
  const signIn = path === '/auth/email-challenges' || path === '/auth/email-sessions'
  const manage = path === '/auth/email-sessions/logout' || path === '/auth/email-sessions/refresh'
  if (signIn || manage) {
    if (method !== 'POST' || token) throw new Error('登录请求无效。')
    return signIn ? root + path.slice(5) : root + '/app/api/v1' + path
  }
  if (!token || (method !== 'GET' && method !== 'POST') ||
    !/^\/[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*(?:\?(?:character_id=[a-zA-Z0-9_-]+|limit=50))?$/.test(path) ||
    path.startsWith('/auth/') || /[\r\n]/.test(path)) throw new Error('请求地址无效。')
  return root + '/app/api/v1' + path
}

export function statusError(status: number, signedIn: boolean): string {
  if (status === 401 && signedIn) return '请重新登录栖语。'
  if (status === 429) return '请求过于频繁，请稍后再试。'
  if (status === 409) return '当前操作的状态已变化，请刷新核对结果。'
  if (status >= 500) return '服务暂不可用。如已发送，请先刷新核对。'
  if (!signedIn) return '验证未通过，请检查邮箱或验证码。'
  if (status === 403) return '暂时无法使用，请在栖语网页版查看账号权限。'
  if (status === 404 || status === 410) return '此内容已不可用，请刷新。'
  return '请求未完成，请刷新确认。'
}

// A late completion can never release the lock of a newer operation.
export class SendGate {
  private sequence = 0
  private active = 0

  start(): number {
    if (this.active) return 0
    this.active = ++this.sequence
    return this.active
  }

  owns(id: number): boolean {
    return id > 0 && this.active === id
  }

  finish(id: number): boolean {
    if (!this.owns(id)) return false
    this.active = 0
    return true
  }

  invalidate(): void {
    this.active = 0
  }
}
