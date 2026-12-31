import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

// Execute the component's own logic without claiming that Node renders ArkUI.
const main = new URL('../entry/src/main/', import.meta.url)
const file = readFileSync(new URL('ets/pages/Collections.ets', main), 'utf8')
const source = file.slice(file.indexOf('struct Collections'), file.indexOf('  @Builder'))
  .replace('struct Collections', 'class Collections').replaceAll(/@(State|Prop|Watch\('reset'\)) /g, '') + '}'
let clock
const View = runInNewContext(stripTypeScriptTypes(source) + '\nCollections', {
  $r: () => null, setTimeout(cb) { clock = cb; return 1 }, clearTimeout() { clock = undefined }
})

test('只有点开存档才请求，重复点按和离开后的回包不改变当前视图', async () => {
  const view = new View()
  let calls = 0
  let complete
  view.onArchive = () => {
    calls++
    return new Promise(resolve => { complete = resolve })
  }
  assert.equal(calls, 0)
  const pending = view.archives()
  await view.archives()
  assert.equal(calls, 1)
  assert.equal(view.loading, true)
  view.reset()
  complete([{ title: '先前角色的存档' }])
  await pending
  assert.equal(view.saved.length, 0)
  assert.equal(view.mode, 'list')
  assert.equal(view.loading, false)
})

test('三个存档标签仅按服务端返回的纪念卡和手记状态筛选，换角色清空数据', async () => {
  const view = new View()
  view.onArchive = async () => [
    { title:'甲', archive:{ card:true, journals:0 } },
    { title:'乙', archive:{ card:false, journals:2 } }
  ]
  await view.archives()
  assert.equal(view.filtered().length, 2)
  view.filter = 1
  assert.deepEqual(view.filtered().map(row => row.title), ['甲'])
  view.filter = 2
  assert.deepEqual(view.filtered().map(row => row.title), ['乙'])
  view.reset()
  assert.equal(view.saved.length, 0)
  assert.equal(view.filter, 0)
})

test('回忆搜索仅匹配获准投影的字段，切换时清除检索状态', () => {
  const view = new View()
  const group = { title:'最近的事', records:[
    {label:'近期事项', source:'由你保存', created:'2026/1/2', evidence:'私聊原文'},
    {label:'阶段目标', source:'自动记住', created:'2026/2/3'}
  ] }
  for (const word of ['近期','由你','1/2']) {
    view.findText = word
    assert.equal(view.matches(group).length,1)
  }
  view.findText = '私聊原文'
  assert.equal(view.matches(group).length,0)
  view.expanded = '最近的事0'
  view.reset()
  assert.equal(view.expanded, '')
  assert.equal(view.findText, '')
})

test('鸿蒙剧场与国内 Web 使用相同的三联画资源', () => {
  const png = readFileSync(new URL('resources/base/media/lib_covers.png', main))
  assert.deepEqual(png, readFileSync(new URL('../../web/assets/story-covers.png', import.meta.url)))
  assert.equal(png.readUInt32BE(16) * 3, png.readUInt32BE(20) * 2)
})

test('查看摘要重新请求，自动遮挡清除摘要和查询，离页后不接收迟到结果', async () => {
  const view = new View()
  const rows = [{ title: '关于你', records: [
    { label:'兴趣与偏好', source:'由你保存', created:'今天', summary:'偏爱红茶' }
  ] }]
  view.onReveal = async () => rows
  assert.equal(view.groups().length, 0)
  await view.reveal()
  view.findText = '红茶'
  assert.equal(view.matches(view.groups()[0]).length, 1)
  clock()
  assert.equal(view.groups().length, 0)
  assert.equal(view.findText, '')
  const late = view.reveal()
  view.aboutToDisappear()
  await late
  assert.equal(view.revealed, false)
  assert.equal(view.groups().length, 0)
})
