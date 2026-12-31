// Separate local terminal, no operator routes on the visitor HTTP listener.
import {createInterface} from 'node:readline'
import {cleanup,expire,operate} from '../src/operations.mjs'

export function consoleSession({ops,worker},stop) {
  const cli=createInterface({input:process.stdin,terminal:false})
  const control=operate(ops)
  const commands='SA synthetic only · status | tickets | ack <ticket> | ask <ticket> | close <ticket> | verify <ticket> | audit | halt | exit'
  console.log(commands)
  let current=false
  let lastAlert=''
  let lastUsage=''
  async function supervise(){
    if(current)return
    current=true
    try{
      const summary=await control.dashboard()
      const alert=[summary.eraseDueSoon,summary.eraseOverdue,summary.eraseReview].join('/')
      if(alert!=='0/0/0'&&alert!==lastAlert)console.warn('Erasure checks due within one hour / overdue / manual review:',alert)
      lastAlert=alert
      const meter=[summary.usageReview,summary.usageVariance].join('/')
      if(meter!=='0/0'&&meter!==lastUsage)console.warn('Usage awaiting review / variance:',meter)
      lastUsage=meter
      if(summary.service&&(summary.lateAcknowledgements||summary.escalate)){
        await control.halt()
        console.error('Safety deadline reached. Synthetic service halted.')
      }
      await expire(worker,Date.now())
      await cleanup(worker,Date.now())
    }catch{
      console.error('Worker failed. Stopping synthetic lab.')
      stop()
    }finally{current=false}
  }
  const timer=setInterval(supervise,10000)
  cli.on('line',async line=>{
    const [command,id,extra]=line.trim().split(/\s+/)
    if(extra)return console.warn(commands)
    try{
      switch(command){
        case 'status':return console.table(await control.dashboard())
        case 'tickets':return console.table(await control.list())
        case 'ask':return console.log(await control.transition(id,'SUPPLEMENT'))
        case 'verify':return console.log(await control.transition(id,'CLOSED','NEEDS_VERIFICATION'))
        case 'ack':case 'close':return console.log(await control.transition(id,command==='ack'?'ACKNOWLEDGED':'CLOSED'))
        case 'audit':return console.table(await control.audit())
        case 'halt':return console.log(await control.halt())
        case 'exit':return stop()
        default:return console.warn(commands)
      }
    }catch{console.error('Rejected action. Recheck ticket and transition.')}
  })
  return {close(){
    clearInterval(timer)
    cli.close()
    process.stdin.pause()
    process.stdin.unref?.()
    if(!process.stdin.isTTY)process.stdin.destroy()
  }}
}
