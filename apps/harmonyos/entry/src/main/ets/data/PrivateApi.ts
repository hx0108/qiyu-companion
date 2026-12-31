// The transport owns HTTPS, the two email mounts and sanitized HTTP errors.
// Only short-lived in-process state lives here. No browser or storage APIs.
export interface Transport {
  request(method: string, path: string, token: string, body: string, key: string): Promise<string>
}

export interface Role {
  id: string
  name: string
  art: string
  conversationId: string
}

export interface ChatLine {
  id: string
  text: string
  mine: boolean
  date?: string
  time?: string
  kind?: string
}

export interface RoleProfile {
  greeting: string
  occupation: string
  relationship: string
  personality: string
  expression: string
  worldview: string
  age: string
  gender: string
  boundaries: string
  examples: string
  personaVersion: number
  pendingCount: number
  unreadCount: number
  canCall: boolean
  voiceEnabled: boolean
  lastTopic: string
  appointment: string
  appointmentTime: string
}

export function emptyProfile(): RoleProfile {
  const hour = new Date().getHours()
  return {
    greeting: hour < 11 ? '早上好' : hour < 14 ? '中午好' : hour < 18 ? '下午好' : '晚上好',
    occupation: '', relationship: '', personality: '', expression: '', worldview: '',
    age: '', gender: '', boundaries: '', examples: '', personaVersion: 0,
    pendingCount: 0, unreadCount: 0, canCall: false, voiceEnabled: false,
    lastTopic: '', appointment: '', appointmentTime: ''
  }
}

interface Tokens {
  access_token: string
  refresh_token: string
  expires_in: number
}

interface Conversation {
  conversation_id: string
  character_id: string
  status: string
  retention_expires_at?: string
}

interface WireMessage {
  message_id: string
  conversation_id: string
  actor: string
  text: string | null
  created_at?: string
  provider?: string | null
  attachments?: object[]
}

interface Persona {
  relationship_to_user?: string
  personality?: string
  expression_style?: string
  worldview?: string
  age_setting?: string
  gender?: string
  hard_boundaries?: string[]
  example_behaviors?: string[]
}

interface TimelineEntry {
  character_id: string
  entry_type: string
  status: string
  scheduled_at?: string
  title?: string
  display_text?: string
}

interface Home {
  access: {
    authentication: string
    public_profile: string
    enabled?: boolean
    realtime_call?: { enabled: boolean }
    private_chat_notice?: string | null
    chat_training_notice?: string | null
  }
  notices: { state: string }[]
  age: { status: string }
  features: { text: boolean, kimi_text?: boolean, voice?: boolean }
  characters: { character_id: string, name: string, art_id?: string }[]
  character?: { character_id: string, name?: string, active_persona_version?: number, persona?: Persona }
  role_presentation?: { dialogue_model?: string, art_id?: string, occupation?: string }
  notifications?: { read: boolean }[]
  candidates?: { character_id: string, state: string }[]
  timeline?: TimelineEntry[]
  memory_preference?: object
  conversation?: Conversation
  messages?: WireMessage[]
  upgrade_required?: boolean
}

interface Result {
  challenge_id?: string
  tokens?: Tokens
  revoked?: boolean
  logged_out?: boolean
  conversation?: Conversation
  messages?: WireMessage[]
  assistant_message?: WireMessage
  grant_id?: string
  local_only?: boolean
}

const expired = '请重新登录栖语。'
const changed = '账号或角色已变化，请刷新。'
const unavailable = '暂时不能确认发送结果，请先刷新对话，不要重复发送。'
const privateVersion = 'bailian-private-text-20261128'
const ordinaryVersion = 'deepseek-text-20261127'
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i

function invalid(): Error {
  return new Error('收到的数据不完整，请刷新后再试。')
}

function validId(id: string): boolean {
  return typeof id === 'string' && /^[\w-]{1,128}$/.test(id)
}

function artwork(id: string | undefined): string {
  return id && validId(id) ? id : ''
}

function plain(value?: string): string {
  return typeof value === 'string' ? value.trim() : ''
}

function list(items?: string[]): string {
  return Array.isArray(items) ? items.map(plain).filter(Boolean).join('\n') : ''
}

function clock(value: Date): string {
  return String(value.getHours()).padStart(2, '0') + ':' + String(value.getMinutes()).padStart(2, '0')
}

function lastTopic(messages: WireMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const item = messages[i]
    if (item.actor === 'USER' && typeof item.text === 'string') return item.text
  }
  return ''
}

// Project only values the selected role can display. The full bootstrap
// contains private memory and account data and must not be cached in the UI.
function profileFrom(data: Home, id: string): RoleProfile {
  const p = data.character?.persona
  const profile = emptyProfile()
  profile.occupation = plain(data.role_presentation?.occupation)
  profile.relationship = plain(p?.relationship_to_user)
  profile.personality = plain(p?.personality)
  profile.expression = plain(p?.expression_style)
  profile.worldview = plain(p?.worldview)
  profile.age = plain(p?.age_setting)
  profile.gender = plain(p?.gender)
  profile.boundaries = list(p?.hard_boundaries)
  profile.examples = list(p?.example_behaviors)
  const version = data.character?.active_persona_version
  if (typeof version === 'number' && Number.isSafeInteger(version) && version > 0) profile.personaVersion = version
  profile.canCall = data.access.enabled === true && data.access.realtime_call?.enabled === true
  profile.voiceEnabled = data.features?.voice === true
  if (Array.isArray(data.notifications)) profile.unreadCount = data.notifications.filter(row => row?.read === false).length
  if (Array.isArray(data.candidates)) {
    profile.pendingCount = data.candidates.filter(row => row?.character_id === id &&
      (row.state === 'CANDIDATE' || row.state === 'PENDING')).length
  }
  // Morning Album deliberately omits old resume and calendar cards in V4.1.
  if (data.memory_preference) return profile
  profile.lastTopic = lastTopic(data.messages || [])
  const today = new Date().toDateString()
  if (Array.isArray(data.timeline)) {
    const event = data.timeline.find(entry => entry?.character_id === id && entry.entry_type === 'LIFE_EVENT' &&
      (entry.status === 'PLANNED' || entry.status === 'IN_PROGRESS') &&
      new Date(plain(entry.scheduled_at)).toDateString() === today)
    if (event) {
      const date = new Date(plain(event.scheduled_at))
      profile.appointment = plain(event.title) || plain(event.display_text)
      profile.appointmentTime = date.getHours() >= 17 && date.getHours() < 19 ? '今天傍晚' : clock(date)
    }
  }
  return profile
}

function threadId(thread: Conversation, roleId: string): string {
  if (!thread || thread.character_id !== roleId || !validId(thread.conversation_id) || thread.status !== 'OPEN') {
    throw new Error(changed)
  }
  const until = thread.retention_expires_at
  if (until && !(Date.parse(until) > Date.now())) throw new Error('会话已过期，请在网页版重新开始。')
  return thread.conversation_id
}

function project(messages: WireMessage[] | undefined, conversationId: string): ChatLine[] {
  if (!Array.isArray(messages)) throw invalid()
  const seen = new Set<string>()
  return messages.map((item: WireMessage): ChatLine => {
    if (!item || !validId(item.message_id) || seen.has(item.message_id) || item.conversation_id !== conversationId ||
      (item.actor !== 'USER' && item.actor !== 'ASSISTANT' && item.actor !== 'SYSTEM') ||
      (item.text !== null && typeof item.text !== 'string')) throw invalid()
    seen.add(item.message_id)
    let text = item.text
    if (text === null) text = '此条内容已不可用'
    else if (!text.trim()) text = item.attachments?.length ? '［图片］' : '此条内容已不可用'
    if (item.actor === 'SYSTEM') text = '系统提醒 · ' + text
    const created = new Date(plain(item.created_at))
    const hasDate = Number.isFinite(created.getTime())
    const kind = item.text === null ? 'unavailable' : item.provider === 'call-record' ? 'call' :
      item.provider === 'companion-card' ? 'card' : item.actor === 'SYSTEM' ? 'system' : 'text'
    return {
      id: item.message_id, text, mine: item.actor === 'USER', kind,
      date: hasDate ? created.getFullYear() + '年' + (created.getMonth() + 1) + '月' + created.getDate() + '日' : '',
      time: hasDate ? clock(created) : ''
    }
  })
}

export class PrivateApi {
  private readonly net: Transport
  private epoch = 0
  private selection = 0
  private challengeId = ''
  private email = ''
  private access = ''
  private refresh = ''
  private renewAt = 0
  private renewing: Promise<string> | null = null
  private activeIds = new Set<string>()
  private roleId = ''
  private conversationId = ''
  private selectedProfile = emptyProfile()
  private allowResume = false
  private canSend = false
  private version = ''
  private sending = false
  private uncertain = new Set<string>()

  constructor(net: Transport) {
    this.net = net
  }

  isLoggedIn(): boolean {
    return this.access.length > 0
  }

  profile(): RoleProfile {
    return { ...this.selectedProfile }
  }

  sessionToken(): string {
    if (!this.access) throw new Error(expired)
    return this.access
  }

  private deselect(): void {
    this.selection++
    this.canSend = false
    this.roleId = ''
    this.selectedProfile = emptyProfile()
    this.allowResume = false
    this.conversationId = ''
    this.version = ''
  }

  private clear(): void {
    this.epoch++
    this.deselect()
    this.activeIds.clear()
    this.uncertain.clear()
    this.challengeId = ''
    this.email = ''
    this.access = ''
    this.refresh = ''
    this.renewAt = 0
    this.renewing = null
    this.sending = false
  }

  private async request<T>(path: string, body: string = '', key: string = '', authenticated: boolean = true): Promise<T> {
    const epoch = this.epoch
    if (authenticated && this.access && this.renewAt <= Date.now()) {
      if (!this.renewing) this.renewing = this.renew()
      await this.renewing
    }
    if (epoch !== this.epoch) throw new Error(changed)
    const token = authenticated ? this.sessionToken() : ''
    let raw: string
    try {
      raw = await this.net.request(body ? 'POST' : 'GET', path, token, body, key)
    } catch (error) {
      if (epoch !== this.epoch) throw new Error(changed)
      if (authenticated && error instanceof Error && error.message === expired && token === this.access) this.clear()
      throw error
    }
    if (epoch !== this.epoch) throw new Error(changed)
    return this.decode<T>(raw)
  }

  private decode<T>(raw: string): T {
    try {
      const result = JSON.parse(raw)
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw invalid()
      return result as T
    } catch {
      // A JSON parser's error can include response fragments.
      throw invalid()
    }
  }

  private setTokens(tokens: Tokens | undefined, epoch: number): string {
    if (!tokens || !/^email_at_[A-Za-z0-9_-]{43}$/.test(tokens.access_token) ||
      !/^email_rt_[A-Za-z0-9_-]{43}$/.test(tokens.refresh_token) ||
      !Number.isSafeInteger(tokens.expires_in) || tokens.expires_in <= 0) throw invalid()
    if (epoch === this.epoch) {
      this.access = tokens.access_token
      this.refresh = tokens.refresh_token
      this.renewAt = Date.now() + Math.max(1, tokens.expires_in - 60) * 1000
    }
    return tokens.refresh_token
  }

  // Renewal and logout always belong to the captured credentials. A late
  // renewal may feed logout, but must never reinstall a previous session.
  private async deviceAction(action: string, refresh: string): Promise<Result> {
    const raw = await this.net.request('POST', '/auth/email-sessions/' + action, '',
      JSON.stringify({ refresh_token: refresh }), '')
    return this.decode<Result>(raw)
  }

  private async renew(): Promise<string> {
    const epoch = this.epoch
    try {
      const result = await this.deviceAction('refresh', this.refresh)
      return this.setTokens(result.tokens, epoch)
    } catch {
      // A refresh rotates credentials. An unknown outcome cannot safely be replayed.
      if (epoch === this.epoch) this.clear()
      throw new Error(expired)
    } finally {
      if (epoch === this.epoch) this.renewing = null
    }
  }

  async challenge(email: string): Promise<void> {
    const mailbox = email.trim().toLowerCase()
    if (this.isLoggedIn()) throw new Error('请先退出当前账号。')
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailbox) || mailbox.length > 254) throw new Error('请填写有效邮箱。')
    this.clear()
    const epoch = this.epoch
    const reply = await this.request<Result>('/auth/email-challenges', JSON.stringify({ email: mailbox }), '', false)
    if (epoch !== this.epoch || !reply.challenge_id || !uuid.test(reply.challenge_id)) throw invalid()
    this.email = mailbox
    this.challengeId = reply.challenge_id
  }

  async login(email: string, code: string): Promise<void> {
    if (!this.challengeId || this.email !== email.trim().toLowerCase()) throw new Error('请先向这个邮箱发送验证码。')
    if (!/^\d{6}$/.test(code.trim())) throw new Error('请填写六位验证码。')
    const epoch = this.epoch
    const reply = await this.request<Result>('/auth/email-sessions',
      JSON.stringify({ email: this.email, challenge_id: this.challengeId, code: code.trim() }), '', false)
    if (epoch !== this.epoch || this.isLoggedIn()) throw new Error(changed)
    this.setTokens(reply.tokens, epoch)
    this.email = ''
    this.challengeId = ''
  }

  async logout(): Promise<void> {
    const refresh = this.refresh
    const pending = this.renewing
    this.clear()
    if (!refresh) return
    try {
      // The server also acknowledges a token already consumed by rotation.
      // Only the latest token can revoke a successfully rotated session.
      const latest = pending ? await pending : refresh
      const result = await this.deviceAction('logout', latest)
      if (result.logged_out !== true) throw invalid()
    } catch {
      throw new Error('已清除本机登录，服务端退出尚未确认。')
    }
  }

  private async home(roleId: string): Promise<Home> {
    this.deselect()
    const selection = this.selection
    const data = await this.request<Home>('/home-bootstrap' + (roleId ? '?character_id=' + encodeURIComponent(roleId) : ''))
    if (selection !== this.selection) throw new Error(changed)
    if (data.access?.authentication !== 'email-otp' || data.access.public_profile !== 'email-companion' || data.upgrade_required) {
      throw new Error('当前版本暂不支持此账号，请使用国内邮箱网页版。')
    }
    if (!Array.isArray(data.notices) || !data.notices.length || data.notices.some(n => n?.state !== 'DISPLAYED') ||
      data.age?.status !== 'AGE_PASS') throw new Error('请先在栖语网页版查看必要告知和年龄状态。')
    if (!Array.isArray(data.characters) || !data.characters.length) throw new Error('请先在栖语网页版创建角色。')
    return data
  }

  async roles(): Promise<Role[]> {
    this.activeIds.clear()
    const data = await this.home('')
    const ids = new Set<string>()
    const roles = data.characters.map((item): Role => {
      if (!item || !validId(item.character_id) || typeof item.name !== 'string' || !item.name.trim() ||
        ids.has(item.character_id)) throw invalid()
      ids.add(item.character_id)
      return { id: item.character_id, name: item.name, art: artwork(item.art_id), conversationId: '' }
    })
    this.activeIds = ids
    return roles
  }

  async history(role: Role): Promise<ChatLine[]> {
    const id = role.id
    if (!this.activeIds.has(id)) throw new Error(changed)
    const data = await this.home(id)
    if (role.id !== id || data.character?.character_id !== id ||
      !data.characters.some(c => c?.character_id === id)) throw new Error(changed)
    const conversation = data.conversation ? threadId(data.conversation, id) : ''
    if (!conversation && data.messages?.length) throw invalid()
    const messages = conversation ? project(data.messages, conversation) : []
    const training = data.access.chat_training_notice
    const privateChat = data.access.private_chat_notice
    if ((training && training !== ordinaryVersion) || (privateChat && (!training || privateChat !== privateVersion))) {
      throw new Error('文字聊天告知已变化，请先使用网页版。')
    }
    this.version = privateChat || training || ''
    this.canSend = data.role_presentation?.dialogue_model === 'kimi-k3'
      ? data.features?.kimi_text === true : data.features?.text === true
    this.roleId = id
    this.conversationId = conversation
    this.selectedProfile = profileFrom(data, id)
    this.allowResume = !data.memory_preference
    if (plain(data.character.name)) role.name = plain(data.character.name)
    role.art = artwork(data.role_presentation?.art_id)
    role.conversationId = conversation
    if (!this.sending) this.uncertain.delete(id)
    return messages
  }

  notice(): string {
    if (this.version === privateVersion) {
      return '阿里云百炼通义将接收本条文字及生成回复所需的角色设定、历史和记忆。百炼声明不会使用客户数据训练模型。腾讯云将审核内容，可能使用审核偏差样本改进服务。可取消本次发送，或撤回待发送授权。确认本次发送？'
    }
    if (this.version === ordinaryVersion) {
      return '腾讯云将审核本句和回复，并可能使用审核偏差样本改进服务。DeepSeek 将根据本句生成回复，并可能将去标识化的输入和输出用于训练。仅发送本句普通话题，不附加角色、历史或记忆。可取消本次发送，或撤回待发送授权。确认本次发送？'
    }
    return ''
  }

  async revoke(): Promise<void> {
    const result = await this.request<Result>('/chat-provider-grants/revoke', '{}')
    if (result.revoked !== true) throw invalid()
  }

  async send(role: Role, text: string, key: string, approvedNotice: string): Promise<ChatLine[]> {
    const content = text.trim()
    if (!content || content.length > 2000) throw new Error('请输入 1 至 2000 个字。')
    if (!validId(key) || !this.roleId || this.roleId !== role.id || role.conversationId !== this.conversationId) throw new Error(changed)
    if (!this.canSend) throw new Error('请先在栖语网页版开启该角色的文字聊天。')
    if (this.notice() !== approvedNotice) throw new Error('请确认本次文字发送说明。')
    if (this.sending || this.uncertain.has(role.id)) throw new Error(unavailable)
    const epoch = this.epoch
    const selection = this.selection
    const id = role.id
    const check = (): void => {
      if (selection !== this.selection || id !== role.id || this.conversationId !== role.conversationId) throw new Error(changed)
    }
    this.sending = true
    try {
      if (!this.conversationId) {
        this.uncertain.add(id)
        const opened = await this.request<Result>('/conversations', JSON.stringify({ character_id: id }), 'open-' + key)
        check()
        if (!opened.conversation) throw invalid()
        this.conversationId = threadId(opened.conversation, id)
        role.conversationId = this.conversationId
        this.uncertain.delete(id)
      }
      const conversation = this.conversationId
      const path = '/conversations/' + encodeURIComponent(conversation) + '/messages'
      let grantId: string | undefined
      if (this.version) {
        const permission = await this.request<Result>('/chat-provider-grants',
          JSON.stringify({ conversation_id: conversation, text: content, notice_version: this.version }))
        check()
        // local_only is the server's safety route. It must never be retried with a different provider.
        if (permission.local_only !== true) {
          if (!permission.grant_id || !uuid.test(permission.grant_id)) throw invalid()
          grantId = permission.grant_id
        }
      }
      this.uncertain.add(id)
      const reply = await this.request<Result>(path, JSON.stringify({
        content: { text: content }, stream: false, attachments: [],
        grant_id: grantId, notice_version: this.version || undefined
      }), key)
      check()
      const final = reply.assistant_message
      if (!final || final.actor !== 'ASSISTANT' || !validId(final.message_id) || final.conversation_id !== conversation) {
        throw new Error(unavailable)
      }
      const history = await this.request<Result>(path + '?limit=50')
      check()
      const lines = project(history.messages, conversation)
      if (!lines.some(line => !line.mine && line.id === final.message_id)) throw new Error(unavailable)
      if (this.allowResume) this.selectedProfile.lastTopic = lastTopic(history.messages || [])
      this.uncertain.delete(id)
      return lines
    } finally {
      if (epoch === this.epoch) this.sending = false
    }
  }
}
