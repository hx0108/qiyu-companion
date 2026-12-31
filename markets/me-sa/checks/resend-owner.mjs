// Explicit opt-in, interactive Windows acceptance. Never read .env, argv or a browser-provided API key.
import {chromium} from 'playwright-core'
import {createInterface} from 'node:readline'
import {Writable} from 'node:stream'
import {lstat} from 'node:fs/promises'
import {join,isAbsolute} from 'node:path'
import {pathToFileURL} from 'node:url'
import {claimGrant,ownerAddress,ownerTrial,resendPost} from '../src/resend-owner.mjs'
import {withPG} from './isolated-pg.mjs'
import {startLab} from '../src/lab.mjs'

export async function ownerPage(browser,lab,trial,width=390){
  const page=await browser.newPage({viewport:{width,height:844},serviceWorkers:'block'})
  // Bind even bootstrap to this isolated browser. Do not put the ticket in a URL or page storage.
  await page.route('**/*',route=>{
    const request=route.request()
    if(new URL(request.url()).origin!==lab.origin)return route.abort()
    return route.continue({headers:{...request.headers(),'x-sa-owner':trial.ticket}})
  })
  await page.goto(lab.origin)
  await page.locator('[data-do="start"]').first().waitFor({timeout:10000})
  return page
}

async function setup(){
  // Keep one raw console session across prompts. Reopening stdin between answers
  // can restore Windows console echo or close the input stream prematurely.
  const muted=new Writable({write(_chunk,_enc,cb){cb()}})
  const rl=createInterface({input:process.stdin,output:muted,terminal:true,historySize:0})
  function hidden(prompt){
    process.stdout.write(prompt)
    return new Promise((resolve,reject)=>{
      const cancel=()=>reject(Error('CANCELLED'))
      rl.once('SIGINT',cancel)
      rl.once('close',cancel)
      rl.question('',line=>{
        rl.off('SIGINT',cancel)
        rl.off('close',cancel)
        process.stdout.write('\n')
        resolve(line.trim())
      })
    })
  }
  try{
    if(await hidden('确认后输入 FREE，其他输入取消  ')!=='FREE')throw Error('CANCELLED')
    const recipient=await hidden('请输入本人收件邮箱  ')
    ownerAddress(recipient)
    const post=resendPost(await hidden('粘贴中东专用 Resend API Key  '))
    return {recipient,post}
  }finally{
    rl.close()
    process.stdin.unref?.()
  }
}

async function interactive(){
  const local=process.env.LOCALAPPDATA
  if(process.argv.length!==3||process.argv[2]!=='--owner-one-mail'||process.platform!=='win32'||
    !process.stdin.isTTY||!process.stdout.isTTY||!local||!isAbsolute(local)||
    process.env.NODE_TLS_REJECT_UNAUTHORIZED==='0'||process.env.NODE_DEBUG||process.env.DEBUG||process.env.PWDEBUG)
    throw Error('PRIVATE_CONSOLE_REQUIRED')
  const marker=join(local,'Qiyu-SA-Owner-20261227-01.used')
  try{
    await lstat(marker)
    throw Error('GRANT_SPENT')
  }catch(error){if(error.code!=='ENOENT')throw error}
  console.log('栖语中东版 · 本人邮箱登录验收 · 每项输入均隐藏，输入后按回车。')
  console.log('只允许自己的邮箱，最多一封。先确认 Resend Free 额度可用，邮件打开和点击跟踪已关闭。')
  console.log('点发码后会将邮箱和验证码交给 Resend。其他体验均为本机模拟，关闭窗口后清除临时站点。')
  const {recipient,post}=await setup()
  const trial=ownerTrial({recipient,post,claim:()=>claimGrant(marker)})
  console.log('正在启动本机临时数据库和 Chrome。此时尚未发信。')
  await withPG(async stores=>{
    let lab,browser
    try{
      lab=await startLab(stores,{ownerTrial:trial})
      browser=await chromium.launch({channel:'chrome',headless:false})
      const page=await ownerPage(browser,lab,trial)
      console.log('在中东登录页输入同一邮箱，点获取验证码。请保留这个窗口，收到后在原页面输入六位码。')
      console.log('已使用的额度不会因重启而恢复。关闭独立的 Chrome 窗口以结束。')
      const stop=Promise.withResolvers()
      const done=()=>stop.resolve()
      page.on('response',res=>{
        const path=new URL(res.url()).pathname
        if(path==='/me/v1/auth/email-challenges'){
          if(res.status()===200)console.log('登录请求已受理，请查收邮件，未重复发信。')
          else if(res.status()===422)console.log('邮箱与本次设置不符，请检查输入。')
          else console.log('无法确认有效投递，请检查 Resend 发信记录。不要重发。')
        }
        if(path==='/me/v1/auth/email-sessions'&&res.status()===201)console.log('邮箱验证码已通过，已创建本机临时会话。')
      })
      page.once('close',done)
      browser.once('disconnected',done)
      process.once('SIGINT',done)
      process.once('SIGTERM',done)
      if(page.isClosed()||!browser.isConnected())done()
      try{await stop.promise}finally{process.off('SIGINT',done);process.off('SIGTERM',done)}
    }finally{
      try{await lab?.close()}finally{await browser?.close()}
    }
  })
  console.log('本机临时站点已关闭。')
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
  try{await interactive()}catch(error){
    const hints={GRANT_SPENT:'本次单封额度已占用，请查看 Resend 记录，不会再发信。',
      PRIVATE_CONSOLE_REQUIRED:'请从 Windows 专用启动器手动运行。',CANCELLED:'已取消。',
      OWNER_ADDRESS:'邮箱格式不支持，请输入个人邮箱。',OWNER_KEY:'密钥格式不正确。请只输入中东专用密钥。'}
    console.error(Object.hasOwn(hints,error.message)?hints[error.message]:
      '验收未完成。请检查本机 Chrome、Docker Desktop 和 PostgreSQL 16 镜像。若已发起请求，请先查 Resend 记录。')
    process.exitCode=1
  }
  // Windows can leave one outstanding console read after readline closes.
  // interactive() has already awaited the browser, HTTP listener and disposable PG cleanup.
  process.exit(process.exitCode??0)
}
