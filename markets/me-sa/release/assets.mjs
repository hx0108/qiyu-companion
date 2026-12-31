// A private TLS marker for this deployment. This is not a production object storage adapter.
import {createServer} from 'node:https'
import {readRegular,insist,sha,bindings} from './manifest.mjs'
import {marker} from './gateway.mjs'
import {join} from 'node:path'
async function run(){
  const dir=process.argv[2]
  const load=name=>readRegular(join(dir,name),8192)
  const b=bindings(JSON.parse(await load('binding.json')))
  const stamp=(await load('stamp')).toString().trim()
  const cert=await load('assets.pem')
  insist(sha(cert)===b.assetCA&&/^[a-f0-9]{64}$/.test(stamp),'STAMP')
  const body=marker(b,stamp)
  const server=createServer({key:await load('assets.key'),cert,minVersion:'TLSv1.2',requestTimeout:5000},(req,res)=>{
    if(req.method!=='GET'||req.headers.host!=='assets.'+b.domain||
       req.url!=='/.well-known/qiyu-sa/'+stamp+'.json'){
      res.writeHead(404);return res.end()
    }
    res.writeHead(200,{'cache-control':'no-store','content-type':'application/json'})
    res.end(body)
  })
  server.listen(b.assetPort,'127.0.0.1')
}
run().catch(()=>{console.error('STAGE_ASSET_REFUSED');process.exitCode=2})
