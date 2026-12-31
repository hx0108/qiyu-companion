// Local checks for the shared artwork and the pure decisions in these pages.
// Device layout, keyboard and rendering still require a HarmonyOS build.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import { runInNewContext } from 'node:vm'

const read = path => readFileSync(new URL(path, import.meta.url))
const media = name => read('../entry/src/main/resources/base/media/' + name)

function method(page, name, context = {}) {
  const source = read('../entry/src/main/ets/pages/' + page + '.ets').toString()
  const start = source.indexOf('  private ' + name + '()')
  assert.ok(start >= 0)
  const end = source.indexOf('\n  }', start)
  assert.ok(end > start)
  const code = source.slice(start, end + 4).replace('private ', 'function ')
  return runInNewContext('(' + stripTypeScriptTypes(code) + ')', context)
}

test('未发码只校验邮箱输入，发码后需六位，忙时键盘和按钮均不能重复提交', () => {
  const canSubmit = method('Welcome', 'canSubmit')
  const model = { busy: false, issued: false, email: '  ', code: '123456' }
  assert.equal(canSubmit.call(model), false)
  model.email = 'example@example.invalid'
  assert.equal(canSubmit.call(model), true)
  model.busy = true
  assert.equal(canSubmit.call(model), false)
  model.busy = false
  model.issued = true
  model.code = '12345'
  assert.equal(canSubmit.call(model), false)
  model.code = '123456'
  assert.equal(canSubmit.call(model), true)
  model.busy = true
  assert.equal(canSubmit.call(model), false)
})

test('此刻按网页版时间边界问候，有服务端提供的问候时优先显示', () => {
  let hour = 0
  const hello = method('Moment', 'hello', { Date: class { getHours() { return hour } } })
  for (const [at, expected] of [[10,'早上好'], [11,'中午好'], [13,'中午好'], [14,'下午好'],
    [17,'下午好'], [18,'晚上好']]) {
    hour = at
    assert.equal(hello.call({ greeting: '' }), expected)
  }
  assert.equal(hello.call({ greeting: '指定问候' }), '指定问候')
})

test('欢迎照片、双联话题素材和快捷图标与国内邮箱网页版一致', () => {
  assert.ok(media('sunlit.webp').equals(read('../../../deploy/email-pilot/welcome.webp')))
  assert.ok(media('home_topics.webp').equals(read('../../web/assets/album-topics.webp')))
  const album = read('../../web/morning-album.js').toString()
  const apricot = read('../../web/apricot-ui.js').toString().replaceAll('\\"','"')
  for (const name of ['voice','moment','play','room','bell','hide']) {
    const shapes = [...media('home_' + name + '.svg').toString().matchAll(/ d="([^"]+)"/g)]
    assert.ok(shapes.length > 0, name)
    for (const [, path] of shapes) assert.ok(album.includes(path) || apricot.includes(path), name)
  }
})
