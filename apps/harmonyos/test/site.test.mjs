import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { stripTypeScriptTypes } from 'node:module'
import { EMAIL_HOME, isSitePage } from '../entry/src/main/ets/data/Site.ts'

const source = readFileSync(new URL('../entry/src/main/ets/pages/Index.ets', import.meta.url), 'utf8')

test('邀请测试版忽略外部启动的遮挡诊断参数，调试版仍需主动开启', () => {
  const ability = readFileSync(new URL('../entry/src/main/ets/entryability/EntryAbility.ets', import.meta.url), 'utf8')
  const script = 'class EntryAbility {' + ability.slice(ability.indexOf('  onCreate('), ability.indexOf('  async onWindowStageCreate')) + '}\nEntryAbility'
  for (const debug of [false, true]) {
    const signals = []
    const AppStorage = { setOrCreate: (...args) => signals.push(args) }
    const Ability = runInNewContext(stripTypeScriptTypes(script), { AppStorage, DEBUG: debug })
    const instance = new Ability()
    instance.onCreate({})
    assert.deepEqual(signals, [])
    instance.onCreate({ parameters: { qiyuCoverCheck: 'once' } })
    assert.deepEqual(signals, debug ? [['qiyuCoverCheck', true]] : [])
  }
})

test('直接使用正式站欢迎页，邮箱登录后切入同源应用，保留角色和剧场参数', () => {
  assert.equal(EMAIL_HOME, 'https://qiyu.qualisense.top/api/email-pilot/')
  const pilot = readFileSync(new URL('../../../deploy/email-pilot/pilot.js',import.meta.url),'utf8')
  assert.match(pilot, /location\.replace\('app\/'\)/)
  for (const page of ['', 'app/', 'app/?character_id=one', 'app/?role_picker=1',
    'app/?theatre=open', 'app/?theatre=archive#saved', 'app/#privacy']) {
    assert.equal(isSitePage(EMAIL_HOME+page),true,page)
  }
})

test('主界面只允许国内正式页面，拒绝相似域名、非页面 API、外部协议和路径穿越', () => {
  for(const link of ['','https://qiyu.qualisense.top.invalid/api/email-pilot/',
    'https://qiyu.qualisense.top@example.invalid/api/email-pilot/', 'file:///test.html','data:,test',
    'http://qiyu.qualisense.top/api/email-pilot/', 'javascript:void(0)', 'https://qiyu.qualisense.top/',
    EMAIL_HOME+'app/../', EMAIL_HOME+'app/%2e%2e/', EMAIL_HOME+'app/api/v1/',
    EMAIL_HOME+'email-sessions', EMAIL_HOME+'app/\n', EMAIL_HOME+'//example.invalid']) {
    assert.equal(isSitePage(link),false)
  }
})

test('单一网页实例保留站点存储，禁止本地文件、混合内容和脚本桥，不接管登录或样式',()=>{
  assert.equal((source.match(/\bWeb\(\{/g)||[]).length,1)
  for (const required of ['.javaScriptAccess(true)', '.domStorageAccess(true)', '.fileAccess(false)',
    '.mixedMode(MixedMode.None)', '.onOverrideUrlLoading(', '.onLoadIntercept(', '.onErrorReceive(',
    '.onHttpErrorReceive(', '.onRenderExited(', '.keyboardAvoidMode(WebKeyboardAvoidMode.RESIZE_VISUAL)']) {
    assert.ok(source.includes(required),required)
  }
  assert.doesNotMatch(source,/javaScriptProxy|runJavaScript|javaScriptOnDocument|registerJavaScriptProxy|setWebDebuggingAccess|startAbility|console\.|\.confirm\(|access_token|refresh_token|localStorage|Personal\(|loadData\(/i)
})

function harness() {
  const events = []
  let history = false
  class WebviewController {
    accessBackward(){return history}
    backward(){events.push('back')}
    loadUrl(url){events.push(url)}
    setAudioMuted(mute){events.push(mute?'mute':'unmute')}
  }
  const script=source.slice(source.indexOf('struct Index'),source.indexOf('  @Builder'))
    .replace('struct Index','class Index').replaceAll('@State ','')+'}\nIndex'
  const Page=runInNewContext(stripTypeScriptTypes(script),{webview:{WebviewController},EMAIL_HOME,isSitePage})
  const page=new Page()
  page.ready=true
  return {events,page,enableHistory(){history=true}}
}

test('后台遮挡层允许点「显示画面」，空白区域不解锁，底下的网页不可交互',()=>{
  // Calling reveal() directly cannot catch a parent consuming the touch.
  const cover = source.slice(source.indexOf('  cover() {'),source.indexOf('  build() {'))
  const button = cover.indexOf("Button('显示画面')")
  assert.ok(button >= 0)
  assert.match(cover.slice(button),/\.onClick\(\(\) => \{\s*this\.reveal\(\)\s*\}\)/)
  assert.equal((cover.match(/\.onClick\(/g)||[]).length,1)
  assert.doesNotMatch(cover,/\.hitTestBehavior\(HitTestMode\.(?:Block|None|BLOCK_HIERARCHY)\)/,
    '遮挡层不能将自己的子按钮排除在触摸测试之外')
  assert.ok(source.includes('.enabled(!this.covered && !this.problem)'))
  assert.ok(source.includes(".accessibilityLevel(this.covered || this.problem ? 'no-hide-descendants' : 'auto')"))
})

test('遮挡不销毁或刷新网页，系统返回无法穿透，主动恢复后只回退真实历史',()=>{
  const {page,events,enableHistory}=harness()
  assert.equal(page.onBackPress(),false)
  enableHistory()
  page.onPageHide()
  assert.equal(page.covered,true)
  page.onBackPress()
  assert.deepEqual(events,['mute'])
  page.reveal()
  assert.equal(page.covered,false)
  assert.equal(page.onBackPress(),true)
  assert.deepEqual(events,['mute','unmute','back'])
})

test('子资源错误不替换网页，主文档中断需要本人点重试，不重放业务请求',()=>{
  const {page,events}=harness()
  const req=(main,url)=>({isMainFrame:()=>main,getRequestUrl:()=>url})
  assert.equal(page.block(req(true, EMAIL_HOME+'app/')),false)
  assert.equal(page.block(req(true, 'https://example.invalid')),true)
  assert.equal(page.block(req(false, EMAIL_HOME+'app/assets/image.webp')),false)
  page.failed(req(false, EMAIL_HOME+'app/assets/image.webp'))
  assert.equal(page.problem,false)
  page.failed(req(true, EMAIL_HOME))
  assert.equal(page.problem,true)
  assert.deepEqual(events,[])
  page.retry()
  assert.deepEqual(events,[EMAIL_HOME])
})
