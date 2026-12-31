import {loadEncryptedSession, saveEncryptedSession} from './app/encrypted-session.js';
const sessionKey = 'qiyu.email.session.v1';
if ((await loadEncryptedSession(sessionKey).catch(() => null))?.refresh_token) location.replace('app/');
const dialog = document.querySelector('dialog');
const form = dialog.querySelector('form');
const { email, code } = form.elements;
const submit = form.querySelector('.primary');
const change = form.querySelector('.minor');
const title = document.querySelector('#title');
const hint = document.querySelector('#hint');
const status = document.querySelector('#status');
let challenge = '';

function message(text) {
  status.textContent = text;
  status.hidden = !text;
}

function showCode(id) {
  challenge = id;
  document.querySelector('#address').hidden = Boolean(id);
  document.querySelector('#verify').hidden = !id;
  email.required = !id;
  code.required = Boolean(id);
  code.value = '';
  change.hidden = !id;
  change.textContent = '修改邮箱或重新获取';
  title.textContent = id ? '输入验证码' : '邮箱登录';
  submit.textContent = id ? '验证并登录' : '获取验证码';
  hint.textContent = id ? '验证码已发送至 ' + email.value : '首次登录将自动创建栖语账号。';
  message('');
  (id ? code : email).focus();
}

document.querySelector('.start').onclick = () => {
  dialog.showModal();
  if (!submit.hidden) (challenge ? code : email).focus();
};
dialog.querySelector('.close').onclick = () => dialog.close();
change.onclick = () => showCode('');

form.onsubmit = async event => {
  event.preventDefault();
  if (submit.disabled || submit.hidden) return;
  submit.disabled = change.disabled = true;
  email.readOnly = code.readOnly = true;
  const verifying = Boolean(challenge);
  const body = { email: email.value.trim() };
  if (verifying) Object.assign(body, { challenge_id: challenge, code: code.value });
  message(verifying ? '正在验证…' : '正在发送…');
  try {
    const response = await fetch(verifying ? 'email-sessions' : 'email-challenges', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    });
    const data = await response.json();
    if (!response.ok) throw Error(data.error?.message || '请求失败，请稍后重试。');
    if (!verifying) {
      if (!data.challenge_id) throw Error('未获取验证码，请重新发送。');
      showCode(data.challenge_id);
      return;
    }
    if (!data.tokens?.access_token || !data.tokens.refresh_token) throw Error('登录未完成，请重试。');
    code.value = '';
    await saveEncryptedSession(sessionKey, data.tokens);
    message('正在进入栖语…');
    location.replace('app/');
  } catch (error) {
    message(error instanceof TypeError || error instanceof SyntaxError ? '网络请求失败，请稍后重试。' : error.message);
  } finally {
    email.readOnly = code.readOnly = submit.disabled = change.disabled = false;
  }
};
function positionSheet() {
  const viewport = window.visualViewport;
  if (!viewport) return;
  dialog.style.setProperty('--visible-height', viewport.height + 'px');
  dialog.style.setProperty('--keyboard-inset', Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop) + 'px');
}
window.visualViewport?.addEventListener('resize', positionSheet);
window.visualViewport?.addEventListener('scroll', positionSheet);
positionSheet();
