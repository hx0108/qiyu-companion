// Run only the actual controller methods against a synthetic phone transport.
// No Builder lowering or rendering is attempted. Native compilation is separate.
import { test } from 'node:test'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { PrivateApi, emptyProfile } from '../entry/src/main/ets/data/PrivateApi.ts'
import { Library } from '../entry/src/main/ets/data/Library.ts'
import { destination, origin, statusError, SendGate } from '../entry/src/main/ets/data/Device.ts'

const base = new URL('../entry/src/main/', import.meta.url)
const read = name => readFileSync(new URL(name, base), 'utf8')
const ui = read('ets/pages/Personal.ets')
const adapter = read('ets/data/HarmonyTransport.ets')
const data = name => JSON.parse(read(name))
const compile = (src, name, bindings) => runInNewContext(stripTypeScriptTypes(src) + '\n' + name, bindings)

test('只注册国内站同源入口，保留纯原生组件隔离、全部资源与仅联网权限', () => {
  const pages = data('resources/base/profile/main_pages.json').src
  assert.deepEqual(pages, ['pages/Index'])
  assert.match(read('ets/pages/Index.ets'), /Web\(\{ src: EMAIL_HOME,/)
  assert.ok(read('ets/entryability/EntryAbility.ets').includes("loadContent('" + pages[0] + "')"))
  assert.doesNotMatch(ui, /ArkWeb|\bWeb\s*\(|console\.|localStorage|Preferences/)
  assert.deepEqual(data('module.json5').module.requestPermissions, [{ name: 'ohos.permission.INTERNET' }])
  const entry = data('module.json5').module.abilities.find(a => a.name === 'EntryAbility')
  const app = data('../../../AppScope/app.json5').app
  assert.equal(app.icon, '$media:qiyu_mint')
  assert.equal(entry.icon, app.icon)
  assert.equal(entry.startWindowIcon, app.icon)
  const icon = readFileSync(new URL('../../../AppScope/resources/base/media/qiyu_mint.png', base))
  assert.equal(icon.subarray(1,4).toString(), 'PNG')
  assert.equal(icon.readUInt32BE(16), icon.readUInt32BE(20))
  assert.equal(createHash('sha256').update(icon).digest('hex'), '24b9a8076eb1241d351d49a99499c7a56895da488c1ba2f4af0a797f7a643627')
  assert.ok(existsSync(new URL('../../../AppScope/resources/base/media/app_icon.svg', base)))
  assert.equal(entry.startWindowBackground, '$color:start_window_background')
  assert.equal(data('resources/base/element/color.json').color.find(x => x.name === 'start_window_background').value, '#FBF5EC')
  const names = [...ui.matchAll(/app\.media\.(\w+)/g)].map(m => m[1])
  assert.ok(names.length >= 14)
  const screens = ['Welcome','Moment','Companion','Profile','Collections']
  for (const screen of screens) {
    assert.ok(ui.includes(screen+'({'), screen)
    const child = read('ets/pages/'+screen+'.ets')
    assert.doesNotMatch(child, /ArkWeb|\bWeb\s*\(|console\.|localStorage|Preferences/)
    names.push(...[...child.matchAll(/app\.media\.(\w+)/g)].map(m => m[1]))
  }
  for (const name of names) assert.ok(['webp','svg','jpeg','png'].some(ext =>
    existsSync(new URL('resources/base/media/' + name + '.' + ext, base))), name)
})

function phone() {
  let count = 0
  const sent = []
  let response
  const roles = [{character_id:'first', name:'春雨'}, {character_id:'second', name:'秋山'}]
  const grant = '10000000-0000-4000-8000-000000000001'
  const tokens = { access_token:'email_at_'+'a'.repeat(43), refresh_token:'email_rt_'+'b'.repeat(43), expires_in:3600 }
  const root = origin + '/api/email-pilot'
  let revoked = false
  let blocked = false
  const requests = []
  class Request {
    constructor(url, method, headers) { Object.assign(this, {url,method,headers}) }
  }
  async function fetch(req) {
    requests.push(req)
    const uri = new URL(req.url)
    const path = uri.pathname
    const result = (data, statusCode=200) => ({statusCode, toString:()=> JSON.stringify(data)})
    if (req.url === root + '/email-challenges') return result({challenge_id:grant})
    if (req.url === root + '/email-sessions') return result({tokens},201)
    if (path.endsWith('/logout')) return result({logged_out:true})
    if (path.endsWith('/home-bootstrap')) {
      const id = uri.searchParams.get('character_id') ?? 'first'
      const current = roles.find(role => role.character_id === id)
      return result({access:{authentication:'email-otp',public_profile:'email-companion',
        chat_training_notice:'deepseek-text-20261127'},features:{text:true},age:{status:blocked ? 'AGE_REVIEW' : 'AGE_PASS'},
        notices:[{state:'DISPLAYED'}], characters:roles, character:current,role_presentation:{art_id:'female-01'},
        conversation:{conversation_id:'c-'+id,character_id:id,status:'OPEN'}, messages:sent.filter(m=>m.conversation_id==='c-'+id)})
    }
    if (path.endsWith('/chat-provider-grants')) return result({grant_id:grant})
    if (path.endsWith('/messages')) {
      if (req.method === 'GET') return result({messages:sent})
      const line = {message_id:'reply'+(++count),conversation_id:'c-first',actor:'ASSISTANT',text:'合成回复'}
      sent.push(line)
      if (response) await response
      return result({assistant_message:line})
    }
    if (path.endsWith('/catalog')) return result({catalog:[{title:'剧目',description:'合成简介'}]})
    if (path.endsWith('/relationship-assets')) return result({}, revoked ? 401 : 403)
    throw new Error('未定义测试路由')
  }
  const rcp = { Request, createSession:()=>({fetch,close:()=>{}}) }
  const HarmonyTransport = compile(adapter.replace(/^import .*$/gm,'').replace('export class','class'),
    'HarmonyTransport', {rcp, destination, origin, statusError, Error})
  const source = ui.slice(ui.indexOf('struct Personal'), ui.indexOf('  @Builder'))
    .replace('struct Personal','class Personal').replaceAll('@State ','') + '}'
  const Personal = compile(source, 'Personal', { HarmonyTransport, PrivateApi, Library, SendGate, Error, emptyProfile,
    readAppearance:()=>2, saveAppearance:async()=>{},
    util:{generateRandomUUID:()=>grant}, Scroller:class {}, $r:()=>null, setTimeout:()=>0 })
  const page = new Personal()
  page.getUIContext=()=>({getHostContext:()=>({})})
  return {page, requests, sent, block:()=>{blocked=true}, revoke:()=>{revoked=true}, waitFor:promise=>{response=promise}, async login() {
    page.email='test@example.invalid'
    await page.account()
    page.code='123456'
    await page.account()
    assert.equal(page.errorText, '')
    assert.ok(page.ready)
  }}
}
const flush = () => new Promise(resolve => setImmediate(resolve))

test('从验证码到确认单条发送、回读终稿和退出，凭据仅随业务请求发送', async () => {
  const {page,requests,login,sent} = phone()
  await login()
  page.changeTab(1)
  await flush()
  page.draft='合成测试'
  page.send()
  assert.match(page.prompt, /DeepSeek/)
  assert.equal(sent.length,0)
  page.send()
  page.send()
  await flush()
  assert.equal(page.errorText,'')
  assert.equal(page.draft,'')
  assert.equal(sent.length,1)
  assert.equal(page.lines[0].text,'合成回复')
  page.exitAccount()
  await flush()
  assert.equal(page.loggedIn,false)
  assert.equal(page.lines.length,0)
  for (const req of requests) {
    assert.equal(req.configuration.transfer.autoRedirect,false)
    assert.equal(new URL(req.url).origin,origin)
    if (req.method==='POST') assert.equal(req.headers.Origin,origin)
    if (req.url.includes('email-')) {
      const publicRoute = /\/email-(challenges|sessions)(\/logout)?$/.test(req.url)
      assert.equal(Boolean(req.headers.Authorization),!publicRoute)
    }
    if (req.url.endsWith('/messages')) {
      assert.ok(req.headers['Idempotency-Key'])
      assert.equal(req.headers['X-Memory-Scope'],undefined)
    }
  }
})

test('会话在后台时不显示迟到回复，恢复只读，切换角色清空草稿与旧历史', async () => {
  const {page,login,waitFor,sent} = phone()
  await login()
  page.changeTab(1)
  await flush()
  let done
  waitFor(new Promise(resolve=>{done=resolve}))
  page.draft='踢一下轮胎'
  page.send()
  page.send()
  await flush()
  assert.equal(page.busy,true)
  page.onPageHide()
  done()
  await flush()
  assert.equal(page.covered,true)
  assert.equal(page.lines.length,0)
  page.covered=false
  await page.run(async()=>{await page.openHome()})
  assert.equal(page.lines.length,1)
  assert.equal(sent.length,1)
  page.draft='仅第一个角色可见'
  page.select(1)
  await flush()
  assert.equal(page.lines.length,0)
  assert.equal(page.draft,'')
  assert.equal(page.roleIndex,1)
})

test('剧场目录只读，回忆请求途中账号失效就清屏',async()=>{
  const {login,page,revoke} = phone()
  await login()
  page.changeTab(2)
  await flush()
  assert.equal(page.rows[0].title,'剧目')
  revoke()
  page.changeTab(3)
  await flush()
  assert.equal(page.loggedIn,false)
  assert.equal(page.roles.length,0)
  assert.equal(page.rows.length,0)
  assert.match(page.errorText,/登录/)
})

test('后台变为受限账号，恢复验证失败不再显示上次的角色、消息和草稿',async()=>{
  const {page,login,block} = phone()
  await login()
  page.draft='私密草稿'
  page.onPageHide()
  block()
  page.covered=false
  await page.run(async()=>{await page.openHome()})
  assert.match(page.errorText,/年龄/)
  assert.equal(page.lines.length,0)
  assert.equal(page.roles.length,0)
  assert.equal(page.draft,'')
})

test('主页话题只带入草稿，已有文字优先，切到其他角色时不继承', async()=>{
  const {page,login,requests}=phone()
  await login()
  page.action('food')
  await flush()
  assert.equal(page.tab,1)
  assert.equal(page.draft,'一起看看吃点什么吧。')
  page.changeTab(0)
  page.action('outing')
  await flush()
  assert.equal(page.draft,'一起看看吃点什么吧。')
  page.select(1)
  await flush()
  assert.equal(page.draft,'')
  assert.ok(!requests.some(r=>r.method==='POST' && r.url.endsWith('/messages')))
})

test('偏好开关只改变本机界面，返回键先关弹层，切后台仍遮挡且清空角色详情',async()=>{
  const {page,login,requests}=phone()
  await login()
  const n=requests.length
  page.action('dark')
  await flush()
  page.action('hide-toggle')
  await flush()
  assert.equal(page.dark,true)
  assert.equal(page.hideEnabled,false)
  page.action('menu')
  assert.equal(page.panel,'menu')
  assert.equal(page.onBackPress(),true)
  assert.equal(page.panel,'')
  page.action('role')
  page.onPageHide()
  assert.equal(page.panel,'')
  assert.equal(page.covered,true)
  assert.equal(page.details.occupation,'')
  assert.equal(requests.length,n)
})
