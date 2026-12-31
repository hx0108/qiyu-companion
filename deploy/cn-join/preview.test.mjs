import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'

const base = 'output/cn-join/dist'
const read = name => readFileSync(join(base, name))
const html = () => read('index.html').toString()

test('推广页仅含完整的静态预览，禁用脚本仍可看示例', () => {
  assert.match(html(), /18 岁/)
  assert.match(html(), /AI 角色/)
  assert.match(html(), /暂未开放/)
  assert.match(html(), /有些话，/)
  for (const label of ['陪伴', '剧场', '回忆']) assert.ok(html().includes(label))
  assert.doesNotMatch(html(), /\b(?:style|on\w+)=|<(?:iframe|form|input|base|object|style)\b/i)
})
test('任何设备均不引导登录或安装，无跳转参数、统计、远程资源', () => {
  for (const name of readdirSync(base).filter(f => /\.(?:css|js|html)$/.test(f))) {
    const src = read(name).toString().replaceAll('https://qiyu.qualisense.top/join/', '')
    assert.doesNotMatch(src, /https?:|\/api\/|\.hap\b|\.app\b|fetch\(|sendBeacon|[sS]torage|cookie|location\.|XMLHttpRequest|WebSocket|import\(/i)
  }
})
test('所有静态文件在白名单内，文件名与内容一致，首屏小于 350 KiB', () => {
  const files = readdirSync(base)
  const expected = [...html().matchAll(/(?:src|href|data-src)="([^"]+)"/g)]
    .map(m => m[1]).filter(n => !n.startsWith('#') && !n.startsWith('https:'))
  assert.deepEqual([...new Set(expected)].sort(), files.filter(f => f !== 'index.html').sort())
  for(const f of expected) {
    const digest = createHash('sha256').update(read(f)).digest('hex').slice(0,12)
    assert.ok(f.includes('-'+digest+'.'))
  }
  const bytes = list => list.reduce((sum, f) => sum + read(f).length, 0)
  assert.ok(bytes(files.filter(f => !/^(chat|stage|memory|qr)-/.test(f))) < 350*1024)
  assert.ok(bytes(files) < 640*1024)
})
