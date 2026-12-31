import { test } from 'node:test'
import assert from 'node:assert/strict'
import { destination, statusError, SendGate } from '../entry/src/main/ets/data/Device.ts'

const pilot = 'https://qiyu.qualisense.top/api/email-pilot'
test('邮箱入口和业务入口分开，刷新登出使用正式代理', () => {
  assert.equal(destination('POST', '/auth/email-challenges', ''), pilot + '/email-challenges')
  assert.equal(destination('POST', '/auth/email-sessions', ''), pilot + '/email-sessions')
  assert.equal(destination('POST', '/auth/email-sessions/logout', ''), pilot + '/app/api/v1/auth/email-sessions/logout')
  assert.equal(destination('GET', '/home-bootstrap', 'access'), pilot + '/app/api/v1/home-bootstrap')
  assert.equal(destination('GET', '/story-runs/catalog?character_id=abc', 'access'), pilot + '/app/api/v1/story-runs/catalog?character_id=abc')
})
test('不把会话、验证码发给其他来源，无凭证不读取私聊', () => {
  for (const path of ['https://outside.example', '//example', '/../other', '/%2e%2e', '/?url=http://x', '/abc\\x', '/abc#x', '/a\nb', '/auth/email-sessions']) {
    assert.throws(() => destination('POST', path, 'access'))
  }
  assert.throws(() => destination('GET', '/home-bootstrap', ''))
  assert.throws(() => destination('DELETE', '/characters', 'access'))
  assert.throws(() => destination('GET', '/auth/email-challenges', ''))
})
test('按错误状态提示，原始响应不可见，冲突不会提示重新发送', () => {
  assert.equal(statusError(401, true), '请重新登录栖语。')
  assert.match(statusError(409, true), /刷新/)
  assert.match(statusError(429, false), /稍后/)
  assert.doesNotMatch(statusError(503, true), /重发/)
})
test('在途双击、切换角色、后台恢复与迟到回包均不得推动其他会话', () => {
  const g = new SendGate()
  const first = g.start()
  assert.equal(g.start(), 0)
  assert.equal(g.owns(first), true)
  g.invalidate()
  const fresh = g.start()
  assert.equal(g.owns(first), false)
  assert.equal(g.finish(first), false)
  assert.equal(g.owns(fresh), true)
  assert.equal(g.finish(fresh), true)
  assert.equal(g.owns(fresh), false)
})
