// Read-only deployment check for this one site, before and after allowing the new port.
import assert from 'node:assert/strict'
import {lookup} from 'node:dns'
import {request,Agent} from 'node:https'
import {rootCertificates} from 'node:tls'
import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
const inventory=JSON.parse(await readFile(process.argv[2],'utf8'))
const host='me.qualisense.top'
const pool=new Agent({keepAlive:true,maxSockets:2})
function address(name,_,done){
  assert.equal(name,host)
  lookup(name,{family:4,all:true},(error,records)=>{
    if(error||records?.length!==1||records[0].address!=='104.233.148.6')return done(Error('UNEXPECTED_DNS'))
    done(null,records[0].address,4)
  })
}
const times=[]
async function check(path,file,method='GET'){
  const start=performance.now()
  await new Promise((ok,bad)=>{
    const r=request({hostname:host,servername:host,port:18443,method,path,lookup:address,autoSelectFamily:false,
      family:4,ca:rootCertificates,rejectUnauthorized:true,agent:pool,signal:AbortSignal.timeout(20000)},res=>{
      const hash=createHash('sha256')
      const tls=res.socket.getProtocol(),authorized=res.socket.authorized
      let size=0
      res.on('data',chunk=>{size+=chunk.length;hash.update(chunk)})
      res.on('error',bad)
      res.on('end',()=>{
        try{
          assert.equal(authorized,true)
          assert.equal(tls,'TLSv1.3')
          assert.equal(res.statusCode,file?200:404)
          assert.equal(res.headers['set-cookie'],undefined)
          assert.ok(res.headers['content-security-policy'].includes("connect-src 'none'"))
          if(file){
            assert.equal(hash.digest('hex'),inventory[file])
            assert.equal(size,Number(res.headers['content-length']))
            if(file.endsWith('.html'))assert.equal(res.headers['cache-control'],'no-store')
          }else assert.equal(size,0)
          const ms=Math.round(performance.now()-start)
          console.log('PASS',method,path,res.statusCode,tls,'bytes',size,'ms',ms)
          if(file?.endsWith('.html'))times.push(ms)
          ok()
        }catch(e){bad(e)}
      })
    })
    r.on('error',bad)
    r.end()
  })
}
try{
  for(const [path,file] of [['/','ar.html'],['/en','en.html'],['/ar','ar.html'],['/entry.css','entry.css'],
      ...(inventory['samarna.png']?[['/samarna.png','samarna.png']]:[]),['/entry-scenes.webp','scenes.webp'],['/entry-oasis.webp','oasis.webp']])await check(path,file)
  for(const p of ['/me/v1/state','/me/v1/auth/email-challenges','/me/v1/auth/email-sessions','/me/v1/turns','/resend/events'])
    await check(p,null,'HEAD')
  console.log('PASS all public resources identical, no cookies, 5 unavailable endpoints. HTML over one second',times.filter(v=>v>1000).length)
}finally{pool.destroy()}
