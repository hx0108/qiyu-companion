import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'
import { saApplicationHost } from '../src/site-host.mjs'
import { memberSocketPort } from '../src/member-edge.mjs'

const read = file => readFileSync(new URL(file, import.meta.url), 'utf8')
const origin = 'https://' + saApplicationHost + ':' + memberSocketPort
const site = () => runInNewContext(stripTypeScriptTypes(read('Site.ts').replaceAll('export ', '')) + '\n({HOME, isPage})')
test('opens the Saudi mobile member site in Arabic and accepts both live language entries', () => {
  const { HOME, isPage } = site()
  assert.equal(HOME, origin + '/ar')
  for (const path of ['/', '/ar', '/en']) assert.equal(isPage(origin + path), true)
  assert.match(read('../web/member.html'), /lang="ar-SA" dir="rtl"/)
  assert.match(read('../web/member.mjs'), /pathname!=='\/en'/)
})
test('main document stays on the allowed site and never opens the domestic or payment app', () => {
  const { isPage } = site()
  for (const url of ['', 'about:blank', 'file:///test', 'alipays://', 'https://qiyu.qualisense.top/api/email-pilot/',
    'https://me.qualisense.top/ar', origin + '/me/v1/bootstrap', origin + '/ar?x=1', origin + '/en#',
    origin + '/ar/', origin + '/en\n', origin.replace('https:', 'http:') + '/ar', origin + '@example.org/en']) {
    assert.equal(isPage(url), false, url)
  }
})
test('one full-screen member view, safe keyboard handling, server keeps control of user consent and privacy', () => {
  const code = read('Index.ets')
  assert.equal(code.match(/\bWeb\(\{/g)?.length, 1)
  for (const setting of ['.fileAccess(false)', '.domStorageAccess(true)', '.mixedMode(MixedMode.None)',
    '.geolocationAccess(false)', '.onLoadIntercept(', '.onOverrideUrlLoading(', '.onHttpErrorReceive(',
    '.onErrorReceive(', '.onRenderExited(', 'WebKeyboardAvoidMode.RESIZE_VISUAL', '.allowWindowOpenMethod(false)']) {
    assert.ok(code.includes(setting), setting)
  }
  assert.doesNotMatch(code, /registerJavaScript|runJavaScript|javaScriptProxy|setWebDebuggingAccess|\.confirm\(|\.grant\(|getCookie|console\.|onConsole|\.loadData\(|startAbility/)
})
function pageFixture(){
  const log = []
  class WebviewController {
    loadUrl(url) { log.push(url) }
    setAudioMuted(value) { log.push(value) }
    accessBackward(){ return this.history }
    backward(){ log.push('back') }
  }
  const code = read('Index.ets')
  const script = code.slice(code.indexOf('struct Index'),code.indexOf('  build() {'))
    .replace('struct Index','class Index').replaceAll('@State ','')+'}\nIndex'
  const timers = new Map()
  const Page = runInNewContext(stripTypeScriptTypes(script), { ...site(), webview:{WebviewController}, hilog:{info(){}},
    setTimeout(fn,ms){assert.equal(ms,30000);timers.set(1,fn);return 1}, clearTimeout(id){timers.delete(id)} })
  const page = new Page()
  page.ready = true
  const request = (path, main=true) => ({ isMainFrame:()=>main, getRequestUrl:()=>origin+path })
  return {page, log, request, timers}
}
test('slow main document has a manual recovery and no timeout when hidden or already visible', () => {
  const {page, log, timers} = pageFixture()
  page.started(origin+'/ar')
  page.onPageHide()
  assert.equal(timers.size,0)
  page.onPageShow()
  timers.get(1)()
  assert.equal(page.problem,true)
  assert.deepEqual(log,[true,false])
  page.retry()
  page.shown(origin+'/ar')
  assert.equal(timers.size,0)
  assert.equal(page.loading,false)
  assert.equal(page.problem,false)
})
test('API and image errors stay with the website, failed main page retries only on demand', () => {
  const {page, log, request} = pageFixture()
  assert.equal(page.block(request('/member.css',false)),false)
  assert.equal(page.block(request('/member.css')),true)
  page.failed(request('/me/v1/bootstrap',false))
  assert.equal(page.problem,false)
  page.started(origin+'/en')
  page.failed(request('/en'))
  assert.equal(page.problem,true)
  assert.deepEqual(log,[])
  page.retry()
  page.retry()
  assert.deepEqual(log,[origin+'/en'])
  assert.equal(page.problem,false)
})
test('render process loss replaces the controller on explicit retry and keeps the allowed entry', () => {
  const {page, log} = pageFixture()
  const old=page.controller
  page.started(origin+'/en')
  page.started('https://example.org/')
  page.exited()
  assert.equal(page.problem,true)
  page.retry()
  assert.notEqual(page.controller,old)
  assert.equal(page.entry,origin+'/en')
  assert.deepEqual(log,[])
})
test('returning to foreground restores the same Web instance without replaying any navigation', () => {
  const {page, log} = pageFixture()
  const old=page.controller
  page.onPageHide()
  page.onPageShow()
  assert.equal(page.controller,old)
  assert.deepEqual(log,[true,false])
  assert.equal(page.onBackPress(),false)
  page.controller.history=true
  assert.equal(page.onBackPress(),true)
  assert.equal(log.at(-1),'back')
})
test('isolated package, only internet permission, no signing material or old app resources', async () => {
  const { projectFiles } = await import('./prepare.mjs')
  const files=projectFiles()
  const app=JSON.parse(files.get('AppScope/app.json5')).app
  const mod=JSON.parse(files.get('entry/src/main/module.json5')).module
  assert.equal(app.bundleName,'com.qiyu.companion.me.dev')
  assert.equal(app.versionName,'0.1.2')
  assert.equal(app.versionCode,3)
  assert.equal(mod.abilities.length,1)
  assert.deepEqual(mod.requestPermissions,[{name:'ohos.permission.INTERNET'}])
  assert.equal(files.has('AppScope/resources/base/media/qiyu_me.svg'), false)
  for(const [name, body] of files){
    assert.doesNotMatch(name, /rawfile|\.sign|\.env|\.pem|\.p12|qiyu_mint/)
    assert.doesNotMatch(body.toString(), /qiyu\.qualisense|\.companion\.dev|membertest|alipay|keyPassword|storePassword/i)
  }
})
test('launcher and entry share the Samarna name, with local Arabic and English labels', async () => {
  const {projectFiles}=await import('./prepare.mjs')
  const files=projectFiles()
  const app=JSON.parse(files.get('AppScope/app.json5')).app
  const main=JSON.parse(files.get('entry/src/main/module.json5')).module.abilities[0]
  assert.equal(app.label,'$string:app_name')
  assert.equal(main.label,app.label)
  for(const [locale,value] of [['base','Samarna'],['en','Samarna'],['ar','سَمَرنا']]){
    const strings=JSON.parse(files.get(`AppScope/resources/${locale}/element/string.json`)).string
    assert.deepEqual(strings,[{name:'app_name',value}])
  }
  const page=files.get('entry/src/main/ets/pages/Index.ets')
  assert.match(page,/Samarna is unavailable/)
  assert.match(page,/تعذّر فتح سَمَرنا/)
  assert.doesNotMatch(page,/قِيو|Qiyu is unavailable/)
})
test('home and splash keep the graphite PNG while the retry screen uses text only', async () => {
  const {projectFiles}=await import('./prepare.mjs')
  const files=projectFiles()
  const app=JSON.parse(files.get('AppScope/app.json5')).app
  const main=JSON.parse(files.get('entry/src/main/module.json5')).module.abilities[0]
  assert.equal(app.icon,'$media:samarna')
  assert.equal(main.icon,app.icon)
  assert.equal(main.startWindowIcon,app.icon)
  assert.doesNotMatch(files.get('entry/src/main/ets/pages/Index.ets'),/app\.media\.samarna/)
  const png=files.get('AppScope/resources/base/media/samarna.png')
  assert.ok(Buffer.isBuffer(png))
  assert.equal(createHash('sha256').update(png).digest('hex'),'5c8a4777433e06ddb95b796a19ab77f5cbeab565cc4fb0788f968b618539853c')
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[1254,1254])
})
