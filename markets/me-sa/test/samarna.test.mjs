import test from 'node:test'
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {emptyProfile,createStories} from '../src/story/service.mjs'
import {startStoryLocal} from '../checks/story-local.mjs'

test('Samarna · text-only page branding with the approved HarmonyOS artwork as favicon',async t=>{
  for(const file of ['member','index','lab']){
    const read=ext=>readFile(new URL('../web/'+file+'.'+ext,import.meta.url),'utf8')
    const html=await read('html'),js=await readFile(new URL('../web/'+(file==='index'?'app':file)+'.mjs',import.meta.url),'utf8')
    for(const value of [html,js]){
      assert.doesNotMatch(value,/Qiyu|قِ?يو/)
      assert.match(value,/سَمَرنا/)
      assert.match(value,/Samarna/)
      assert.doesNotMatch(value,/(?:src\s*=\s*["']|url\(\s*["']?)\/samarna\.png/i)
    }
    assert.match(html,/rel="icon"[^>]+href="\/samarna\.png"/)
    assert.match(html,/rel="apple-touch-icon"[^>]+href="\/samarna\.png"/)
    assert.doesNotMatch(html.split('<body>')[1],/samarna\.png/i)
    assert.doesNotMatch(js,/samarna\.png/i)
  }
  for(const file of ['story.mjs','story.css','member.css','lab.css','style.css']){
    assert.doesNotMatch(await readFile(new URL('../web/'+file,import.meta.url),'utf8'),/samarna\.png/i)
  }
  const app=await startStoryLocal({port:0})
  t.after(()=>app.close())
  const result=await fetch(new URL('/samarna.png',app.url))
  assert.equal(result.status,200)
  assert.equal(result.headers.get('content-type'),'image/png')
  const png=Buffer.from(await result.arrayBuffer())
  assert.equal(createHash('sha256').update(png).digest('hex'),'2f781f07139cb1eb5d09ae87a5aa55d297bc42bb1314d2b8e109d7c08a931b2a')
  assert.equal((await fetch(new URL('/other.png',app.url))).status,404)
})

// Receipt digests from the six pre-rename notices. Use synthetic in-memory profiles only.
for(const [live,publicMember,locale,prior] of [
  [false,false,'ar-SA','18a81d86ffae77e101b7983f629240209942937fe741ba467dd628357db5388e'],
  [false,false,'en','e8ffb2a210690e998a4b2b5894f5f48cc6353102b9da414ef6c9daea86105709'],
  [true,false,'ar-SA','8cdf636f5a640528c3781c037a01a393f3a02e9e860230f9491c5cceb6190021'],
  [true,false,'en','0ee2f38bcb6c16fbc8dd4d478c847dd667371c624f14be36c4a44ad17d7b3920'],
  [true,true,'ar-SA','cd04f31c86c0855313fdf7fe07c9b5c306c9454a03097d1966c78f03f0e8d5ef'],
  [true,true,'en','609907783399a368867f9751a83f29923870f577144aad68c03b6509b86ef4a6']
])test('Samarna · only identical prior story terms survive '+[publicMember,live,locale].join('/'),async()=>{
  const profile=emptyProfile()
  const channel={market:'sa',live,publicMember,generate(){assert.fail('No generation')}}
  const run=createStories({channel,transact:(_,work)=>work(profile,{eligible:true,role:'nada'})})
  const read=async()=> (await run({method:'GET',path:'/stories',locale})).body.consent
  const version=publicMember?'SA-STORY-PUBLIC-1':'SA-STORY-B2-LOCAL-1'
  const original={version,live,locale,notice:prior,allowed:true,revision:3,at:123}
  profile.consent={...original}
  const current=await read()
  assert.equal(current.allowed,true)
  assert.deepEqual(profile.consent,original)
  assert.ok(current.text.includes(locale==='en'?'Samarna':'سَمَرنا'))
  assert.doesNotMatch(current.text,/Qiyu|قِ?يو/)
  assert.notEqual(current.notice,prior)
  const post=notice=>run({method:'POST',path:'/story-consents',locale,key:randomUUID(),
    body:{version,expected:profile.consent.revision,allowed:true,notice,locale}})
  for(const change of [{notice:'0'.repeat(64)},{version:'other'},{live:!live},{locale:locale==='en'?'ar-SA':'en'}]){
    profile.consent={...original,...change}
    assert.equal((await read()).allowed,false)
    assert.equal(profile.consent.revision,4)
  }
  assert.equal((await post(prior)).status,409)
  assert.equal((await post(current.notice)).status,200)
  assert.equal((await read()).allowed,true)
})
