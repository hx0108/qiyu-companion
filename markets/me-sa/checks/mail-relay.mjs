// Local-only mail relay. No external addresses, redirects, delivery credentials or readable HTTP inbox.
import {randomBytes} from 'node:crypto'
import {createServer,request} from 'node:http'
import {once} from 'node:events'
import {idValid} from '../src/content.mjs'
import {verificationEmail} from '../src/verification-mail.mjs'

export async function startMailbox(){
  const host='127.0.0.1',access=randomBytes(32).toString('hex')
  const messages=new Map()
  const server=createServer({requestTimeout:4000},async(req,res)=>{
    res.setHeader('Cache-Control','no-store')
    if(req.method!=='POST'||req.url!=='/test/mail'||req.headers.host!==host+':'+server.address().port||
      req.headers['x-local-mail']!==access||req.headers['content-type']!=='application/json'){
      res.writeHead(404);return res.end()
    }
    try{
      const parts=[]
      let size=0
      for await(const chunk of req){
        size+=chunk.length
        if(size>6144)throw Error('SIZE')
        parts.push(chunk)
      }
      const data=JSON.parse(Buffer.concat(parts))
      const {id,to,message}=data
      const locale=message.html.includes('lang="ar-SA"')?'ar-SA':'en'
      const code=message.text.match(/\u2066(\d{6})\u2069/)?.[1]
      if(!idValid(id)||typeof to!=='string'||!/^guest[1-5]@example\.invalid$/.test(to)||
        Object.keys(data).length!==3||JSON.stringify(message)!==JSON.stringify(verificationEmail(locale,code)))throw Error('INVALID')
      if(!messages.has(id))messages.set(id,{...data,created:Date.now()})
      res.writeHead(200,{'Content-Type':'application/json'})
      res.end(JSON.stringify({id,state:'ACCEPTED'}))
    }catch{
      res.writeHead(400)
      res.end()
    }
  })
  server.listen(0,host)
  await once(server,'listening')
  const port=server.address().port
  async function send(envelope,signal){
    const req=request({host,port,path:'/test/mail',method:'POST',agent:false,signal,
      headers:{'content-type':'application/json','x-local-mail':access}})
    const incoming=once(req,'response')
    req.end(JSON.stringify(envelope))
    const [res]=await incoming
    if(res.statusCode!==200){res.resume();throw Error('MAIL_UNAVAILABLE')}
    let raw=''
    for await(const part of res){
      raw+=part.toString()
      if(raw.length>256)throw Error('RECEIPT_LENGTH')
    }
    return JSON.parse(raw)
  }
  function purge(){
    for(const [id,row] of messages)if(Date.now()-row.created>=600000)messages.delete(id)
  }
  const timer=setInterval(purge,1000)
  return {send,
    take(id){
      purge()
      const row=messages.get(id)
      messages.delete(id)
      return row
    },
    count(){purge();return messages.size},
    async close(){
      clearInterval(timer)
      messages.clear()
      await new Promise(resolve=>{server.close(resolve);server.closeAllConnections()})
    }}
}
