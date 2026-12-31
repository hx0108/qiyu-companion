import { test } from 'node:test'
import assert from 'node:assert/strict'
import { PrivateApi } from '../entry/src/main/ets/data/PrivateApi.ts'

// Transport only. No device, real account, network, or model call is needed.
const challenge = '00000000-0000-4000-8000-000000000001'
const grant = '00000000-0000-4000-8000-000000000002'
const key = '00000000-0000-4000-8000-000000000003'
const email = 'test@example.invalid'
const tokenPair = () => ({
  access_token: 'email_at_' + 'a'.repeat(43), refresh_token: 'email_rt_' + 'b'.repeat(43), expires_in: 3600
})
const role = { character_id: 'role-1', name: '春雨' }
const thread = { conversation_id: 'thread-1', character_id: role.character_id, status: 'OPEN' }
const mine = { message_id: 'm1', actor: 'USER', text: '你好', conversation_id: thread.conversation_id }
const answer = { ...mine, message_id: 'm2', actor: 'ASSISTANT', text: '早上好' }
const bootstrap = () => ({
  access: { authentication: 'email-otp', public_profile: 'email-companion',
    chat_training_notice: null, private_chat_notice: null },
  age: { status: 'AGE_PASS' }, notices: [{ state: 'DISPLAYED' }], features: { text: true },
  characters: [role], character: role, conversation: thread, messages: [mine, answer]
})

function fixture() {
  const calls = []
  const home = bootstrap()
  const routes = {
    '/auth/email-challenges': () => ({ challenge_id: challenge }),
    '/auth/email-sessions': () => ({ tokens: tokenPair() }),
    '/auth/email-sessions/logout': () => ({ logged_out: true }),
    '/auth/email-sessions/refresh': () => ({ tokens: tokenPair() }),
    '/home-bootstrap': () => home,
    '/home-bootstrap?character_id=role-1': () => home,
    '/conversations': () => ({ conversation: thread }),
    '/chat-provider-grants': () => ({ grant_id: grant }),
    '/chat-provider-grants/revoke': () => ({ revoked: true }),
    '/conversations/thread-1/messages': () => ({ user_message: mine, assistant_message: answer }),
    '/conversations/thread-1/messages?limit=50': () => ({ messages: home.messages })
  }
  const api = new PrivateApi({ async request(method, path, token, body, key) {
    calls.push({ method, path, token, body: body ? JSON.parse(body) : null, key })
    if (!routes[path]) throw Error('Unexpected route')
    return JSON.stringify(await routes[path]())
  } })
  async function login() {
    await api.challenge(email)
    await api.login(email, '123456')
  }
  async function ready() {
    await login()
    const [current] = await api.roles()
    await api.history(current)
    return current
  }
  return { api, calls, home, routes, login, ready }
}

test('登录只用同一邮箱的挑战，退出清理凭据和角色绑定', async () => {
  const { api, calls } = fixture()
  await assert.rejects(api.challenge('incomplete'))
  await api.challenge(email)
  await assert.rejects(api.login('changed@example.invalid', '123456'))
  await assert.rejects(api.login(email, 'invalid'))
  assert.equal(calls.length, 1)
  await api.login(email, '123456')
  assert.deepEqual(calls[1].body, { email, code: '123456', challenge_id: challenge })
  assert.ok(calls.every(call => !call.token))
  assert.equal(api.sessionToken(), tokenPair().access_token)
  const [current] = await api.roles()
  assert.equal(calls.at(-1).token, tokenPair().access_token)
  await api.logout()
  assert.equal(api.isLoggedIn(), false)
  assert.equal(calls.at(-1).path, '/auth/email-sessions/logout')
  assert.deepEqual(calls.at(-1).body, { refresh_token: tokenPair().refresh_token })
  assert.throws(() => api.sessionToken())
  await assert.rejects(api.history(current))
})

test('真实入口所需的年龄、告知及角色条件不满足时不得写同意或建角色', async () => {
  for (const patch of [{ age: { status: 'AGE_REVIEW' } }, { notices: [] },
    { notices: [{ state: 'PENDING' }] }, { characters: [] }, { access: { authentication: 'closed-trial-invite' } }]) {
    const { api, calls, home, login } = fixture()
    await login()
    Object.assign(home, patch)
    await assert.rejects(api.roles())
    assert.deepEqual(calls.slice(2).map(c => c.method), ['GET'])
  }
})

test('文字同意已撤回或不覆盖新模型时只读，不能申请新授权或发送', async () => {
  for (const features of [{ text: false }, { text: true, kimi_text: false }]) {
    const { api, home, calls, ready } = fixture()
    home.features = features
    if (features.text) home.role_presentation = { dialogue_model: 'kimi-k3' }
    const current = await ready()
    await assert.rejects(api.send(current, '你好', key, api.notice()), /文字聊天/)
    assert.equal(calls.slice(2).filter(c => c.method === 'POST').length, 0)
  }
})

test('只显示当前角色的历史，来源撤回后不复活旧正文', async () => {
  const { api, home, ready } = fixture()
  const current = await ready()
  home.messages = [mine, { ...answer, text: null },
    { ...answer, actor: 'SYSTEM', text: '使用时长提醒', message_id: 'm3' }]
  const rows = await api.history(current)
  assert.equal(rows[0].mine, true)
  assert.ok(!rows.some(m => m.text === answer.text))
  assert.equal(rows[2].text, '系统提醒 · 使用时长提醒')
  home.messages = [{ ...mine, conversation_id: 'different' }]
  await assert.rejects(api.history(current))
  home.messages = []
  home.conversation = { ...thread, character_id: 'different' }
  await assert.rejects(api.history(current))
  await assert.rejects(api.history({ ...current, id: '../other' }))
})

test('空会话只在明确发送时按角色创建，正式回复取自该会话的持久化历史', async () => {
  const { api, home, routes, calls, ready } = fixture()
  home.conversation = null
  home.messages = []
  const current = await ready()
  assert.equal(current.conversationId, '')
  assert.equal(calls.at(-1).method, 'GET')
  routes['/conversations/thread-1/messages'] = () => {
    home.conversation = thread
    home.messages = [mine, answer]
    return { user_message: mine, assistant_message: { ...answer, text: '不能使用此回显' } }
  }
  const rows = await api.send(current, '  你好 ', key, '')
  assert.equal(current.conversationId, thread.conversation_id)
  assert.equal(rows.at(-1).text, answer.text)
  const writes = calls.slice(2).filter(c => c.method === 'POST')
  assert.equal(writes.length, 2)
  assert.notEqual(writes[0].key, writes[1].key)
  assert.deepEqual(writes[0].body, { character_id: role.character_id })
  assert.equal(writes[1].key, key)
  assert.deepEqual(writes[1].body.content, { text: '你好' })
  assert.equal(writes[1].body.stream, false)
})

test('逐次授权必须明确，使用与本条一致的供应商说明和文字，支持主动撤回', async () => {
  const { api, home, calls, ready } = fixture()
  home.access.chat_training_notice = 'deepseek-text-20261127'
  home.access.private_chat_notice = 'bailian-private-text-20261128'
  const current = await ready()
  assert.match(api.notice(), /百炼/)
  await assert.rejects(api.send(current, '你好', key, ''))
  assert.equal(calls.at(-1).method, 'GET')
  await api.send(current, ' 你好 ', key, api.notice())
  const writes = calls.slice(2).filter(c => c.method === 'POST')
  assert.deepEqual(writes[0].body, { text: '你好', conversation_id: thread.conversation_id, notice_version: home.access.private_chat_notice })
  assert.equal(writes[1].body.grant_id, grant)
  assert.equal(writes[1].body.notice_version, home.access.private_chat_notice)
  await api.revoke()
  assert.equal(calls.at(-1).path, '/chat-provider-grants/revoke')
})

test('途中登出丢弃迟到的授权，不会向原会话或新账号发送', async () => {
  const { api, home, calls, routes, ready } = fixture()
  home.access.chat_training_notice = 'deepseek-text-20261127'
  const current = await ready()
  let enter, release
  const started = new Promise(resolve => { enter = resolve })
  routes['/chat-provider-grants'] = () => new Promise(resolve => { release = resolve; enter() })
  const sending = api.send(current, '你好', key, api.notice())
  await started
  await api.logout()
  release({ grant_id: grant })
  await assert.rejects(sending)
  assert.ok(!calls.some(c => c.path.endsWith('/messages')))
})

test('未收到终稿时绝不换键重发，重新读取历史可恢复', async () => {
  const { api, routes, calls, ready } = fixture()
  const current = await ready()
  routes['/conversations/thread-1/messages'] = () => ({ status: 'ACCEPTED', assistant_message: null })
  await assert.rejects(api.send(current, '你好', key, ''))
  await assert.rejects(api.send(current, '你好', key + '2', ''))
  assert.equal(calls.filter(c => c.path.endsWith('/messages')).length, 1)
  assert.equal((await api.history(current)).at(-1).text, answer.text)
})

test('登录过期或远程退出失败时都清除本机凭据', async () => {
  const { api, login, routes } = fixture()
  await login()
  routes['/home-bootstrap'] = () => { throw Error('请重新登录栖语。') }
  await assert.rejects(api.roles())
  assert.equal(api.isLoggedIn(), false)
  await login()
  routes['/auth/email-sessions/logout'] = () => { throw Error('离线') }
  await assert.rejects(api.logout())
  assert.equal(api.isLoggedIn(), false)
})

test('快到期的设备凭据只轮换一次，失败不能重复使用已轮换凭据', async t => {
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const { api, login, routes, calls } = fixture()
  await login()
  now += 3550 * 1000
  const replacement = { ...tokenPair(), access_token: 'email_at_' + 'c'.repeat(43), refresh_token: 'email_rt_' + 'd'.repeat(43) }
  const path = '/auth/email-sessions/refresh'
  routes[path] = () => ({ tokens: replacement })
  await Promise.all([api.roles(), api.revoke()])
  assert.equal(calls.filter(call => call.path === path).length, 1)
  assert.ok(calls.slice(-2).every(call => call.token === replacement.access_token))
  now += 3550 * 1000
  routes[path] = () => { throw Error('unknown outcome') }
  await assert.rejects(api.roles(), /重新登录/)
  assert.equal(api.isLoggedIn(), false)
  assert.equal(calls.at(-1).body.refresh_token, replacement.refresh_token)
  assert.equal(calls.at(-1).token, '')
})

test('服务端本地安全分流不虚构授权，未知告知版本不发出请求', async () => {
  const { api, home, calls, routes, ready } = fixture()
  home.access.chat_training_notice = 'deepseek-text-20261127'
  routes['/chat-provider-grants'] = () => ({ local_only: true })
  const current = await ready()
  await api.send(current, '你好', key, api.notice())
  assert.equal(calls.find(c => c.path.endsWith('/messages')).body.grant_id, undefined)
  home.access.chat_training_notice = 'future-policy'
  await assert.rejects(api.history(current), /告知/)
  await assert.rejects(api.send(current, '你好', key, ''))
  assert.equal(calls.at(-1).method, 'GET')
})

test('发送中双击及网络断开均不会再次派发，用户刷新后才能重新发送', async () => {
  const { api, calls, routes, ready } = fixture()
  const current = await ready()
  let fail, started
  const entered = new Promise(resolve => { started = resolve })
  const post = '/conversations/thread-1/messages'
  routes[post] = () => new Promise((_, reject) => { fail = reject; started() })
  const sending = api.send(current, '你好', key, '')
  await entered
  await assert.rejects(api.send(current, '你好', key + '2', ''))
  fail(Error('连接中断'))
  await assert.rejects(sending)
  await assert.rejects(api.send(current, '你好', key + '3', ''))
  assert.equal(calls.filter(c => c.path === post).length, 1)
  await api.history(current)
  routes[post] = () => ({ user_message: mine, assistant_message: answer })
  await api.send(current, '你好', key + '4', '')
  assert.equal(calls.filter(c => c.path === post).length, 2)
})

test('不接受开发身份或异常验证码响应，解析错误不会展示响应正文', async () => {
  const { api, routes, login } = fixture()
  routes['/auth/email-sessions'] = () => ({ tokens: { ...tokenPair(), access_token: 'test-invite' } })
  await assert.rejects(login())
  assert.equal(api.isLoggedIn(), false)
  const malformed = new PrivateApi({ async request() { return '{private-content' } })
  await assert.rejects(malformed.challenge(email), err => !err.message.includes('private-content'))
})

test('列表和当前会话分别使用各自的角色立绘，撤下或错配时不串图', async () => {
  const { api, home, login } = fixture()
  await login()
  home.characters.push({ character_id: 'other', name: '夏夜', art_id: 'male-01' })
  const [current, other] = await api.roles()
  assert.equal(current.art, '')
  assert.equal(other.art, 'male-01')
  home.role_presentation = { art_id: 'female-03' }
  await api.history(current)
  assert.equal(current.art, 'female-03')
  home.character = { character_id: 'other' }
  home.role_presentation = { art_id: 'male-02' }
  await assert.rejects(api.history(current))
  assert.equal(current.art, 'female-03')
  home.character = role
  delete home.role_presentation
  await api.history(current)
  assert.equal(current.art, '')
  assert.equal(other.art, 'male-01')
})

test('角色资料只来自已选角色的首页快照，刷新不新增请求或回写账号', async () => {
  const { api, home, calls, ready } = fixture()
  home.character = { ...role, active_persona_version: 5, persona: {
    age_setting: '28', gender: 'female', personality: '耐心', worldview: '江边',
    expression_style: '简短', relationship_to_user: '朋友', hard_boundaries: ['边界一', '边界二'], example_behaviors: ['散步']
  } }
  home.role_presentation = { occupation: '编辑' }
  home.access.enabled = true
  home.access.realtime_call = { enabled: true }
  home.features.voice = false
  home.notifications = [{ read: true }, { read: false }]
  home.candidates = [{ state: 'CANDIDATE', character_id: role.character_id }, { state: 'PENDING', character_id: 'other' },
    { state: 'CONFIRMED', character_id: role.character_id }]
  const current = await ready()
  const data = api.profile()
  assert.equal(data.occupation, '编辑')
  assert.equal(data.age, '28')
  assert.equal(data.personaVersion, 5)
  assert.equal(data.relationship, '朋友')
  assert.equal(data.expression, '简短')
  assert.equal(data.personality, '耐心')
  assert.equal(data.worldview, '江边')
  assert.equal(data.gender, 'female')
  assert.equal(data.boundaries, '边界一\n边界二')
  assert.equal(data.examples, '散步')
  assert.ok(['早上好','中午好','下午好','晚上好'].includes(data.greeting))
  assert.equal(data.pendingCount, 1)
  assert.equal(data.unreadCount, 1)
  assert.equal(data.canCall, true)
  assert.equal(data.voiceEnabled, false)
  assert.equal(calls.length, 4)
  home.character = { character_id: 'different' }
  await assert.rejects(api.history(current))
  assert.equal(api.profile().relationship, '')
  assert.equal(api.profile().unreadCount, 0)
})

test('首页上次聊到和约定遵循网页版范围，已启用新版记忆时两者均隐藏', async () => {
  const { api, home, ready } = fixture()
  const now = new Date()
  const when = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 17, 5)
  const event = { entry_type: 'LIFE_EVENT', character_id: role.character_id, status: 'PLANNED',
    scheduled_at: when.toISOString(), title: '朋友见面' }
  home.timeline = [{ ...event, title: '其他角色', character_id: 'other' }, event]
  const current = await ready()
  assert.equal(api.profile().lastTopic, mine.text)
  assert.equal(api.profile().appointment, event.title)
  assert.equal(api.profile().appointmentTime, '今天傍晚')
  home.memory_preference = { scope_version: 'v4.1' }
  await api.history(current)
  assert.equal(api.profile().lastTopic, '')
  assert.equal(api.profile().appointment, '')
  assert.equal(api.profile().appointmentTime, '')
  await api.logout()
  assert.equal(api.profile().canCall, false)
})

test('按手机本地时间展示消息，不推测缺失时间，过期内容不显示原文', async () => {
  const { api, home, ready } = fixture()
  home.messages = [
    { ...mine, created_at: new Date(2026, 11, 8, 8, 2).toISOString() },
    { ...answer, provider: 'call-record', created_at: 'invalid' },
    { ...answer, message_id: 'm3', text: null }
  ]
  const current = await ready()
  const [a, b, c] = await api.history(current)
  assert.equal(a.time, '08:02')
  assert.equal(a.date, '2026年12月8日')
  assert.equal(a.kind, 'text')
  assert.equal(b.time, '')
  assert.equal(b.kind, 'call')
  assert.equal(c.date, '')
  assert.equal(c.kind, 'unavailable')
})

for (const lost of [false, true]) {
  test(lost ? '退出期间轮换回执丢失时明确远程退出未知，不误清新登录'
    : '退出等待在途轮换，仅撤销轮换出的凭据，不影响新登录', async t => {
    let now = Date.now()
    t.mock.method(Date, 'now', () => now)
    const { api, routes, calls, login } = fixture()
    await login()
    now += 3550 * 1000
    const late = Promise.withResolvers()
    const started = Promise.withResolvers()
    routes['/auth/email-sessions/refresh'] = () => { started.resolve(); return late.promise }
    const oldRead = assert.rejects(api.roles())
    await started.promise
    const remoteLogout = api.logout()
    assert.equal(api.isLoggedIn(), false)
    assert.ok(!calls.some(c => c.path === '/auth/email-sessions/logout'))
    const replacement = { ...tokenPair(), access_token: 'email_at_' + 'c'.repeat(43), refresh_token: 'email_rt_' + 'd'.repeat(43) }
    const fresh = { ...tokenPair(), access_token: 'email_at_' + 'e'.repeat(43), refresh_token: 'email_rt_' + 'f'.repeat(43) }
    routes['/auth/email-sessions'] = () => ({ tokens: fresh })
    await login()
    if (lost) {
      late.reject(Error('轮换结果不明'))
      await assert.rejects(remoteLogout, /本机.*服务端退出尚未确认/)
    } else {
      late.resolve({ tokens: replacement })
      await remoteLogout
      const writes = calls.filter(c => c.path === '/auth/email-sessions/logout')
      assert.equal(writes.length, 1)
      assert.equal(writes[0].body.refresh_token, replacement.refresh_token)
      assert.equal(writes[0].token, '')
    }
    await oldRead
    assert.equal(api.sessionToken(), fresh.access_token)
    assert.ok(!calls.some(c => c.path === '/home-bootstrap'))
  })
}
