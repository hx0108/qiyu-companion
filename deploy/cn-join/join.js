'use strict'

const share = document.querySelector('#share')
const panel = document.querySelector('dialog')
const status = document.querySelector('#status')
const canonical = document.querySelector('link[rel=canonical]').href
const tabs = [...document.querySelectorAll('.switch button')]
const scenes = [...document.querySelectorAll('.scene')]

function showScene(active) {
  tabs.forEach((tab, i) => {
    tab.setAttribute('aria-pressed', String(i === active))
    scenes[i].hidden = i !== active
  })
}
tabs.forEach((tab, index) => tab.addEventListener('click', () => showScene(index)))
showScene(0)
document.querySelector('.switch').hidden = false

if (/HarmonyOS|OpenHarmony/i.test(navigator.userAgent)) {
  document.querySelector('#availability').textContent = '鸿蒙版邀请测试暂未开放'
}

if (typeof panel.showModal === 'function') {
  share.hidden = false
  share.addEventListener('click', () => {
    status.textContent = ''
    panel.showModal()
  })
  document.querySelector('#close').addEventListener('click', () => panel.close())
  panel.addEventListener('click', event => {
    if (event.target === panel) panel.close()
  })
  document.querySelector('#copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(canonical)
      status.textContent = '链接已复制'
    } catch {
      status.textContent = '请长按或选中上方链接复制'
    }
  })
}
