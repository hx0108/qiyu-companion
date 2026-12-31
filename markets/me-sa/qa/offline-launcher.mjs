import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

// On Windows inherited Chrome pipes can outlive the process. Wait for the real
// child exit, then release only that launch's remaining parent-side pipe handles.
export async function offlineLauncher(options) {
  const server = await chromium.launchServer({...options,host:'127.0.0.1',port:0})
  const child = server.process()
  if (process.platform === 'win32') {
    child.once('exit', () => {
      for (const pipe of child.stdio) if (pipe && !pipe.destroyed) pipe.destroy()
    })
  }
  let browser
  let closed=false
  async function close() {
    if(closed)return
    closed=true
    try { if (browser) await browser.close() } finally {
      const timer = setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) child.kill()
      }, 5000)
      try {
        await server.close()
        assert.ok(child.exitCode !== null || child.signalCode !== null)
      } finally { clearTimeout(timer) }
    }
  }
  try {
    browser = await chromium.connect(server.wsEndpoint())
    return {browser,close}
  } catch (err) { await close(); throw err }
}
