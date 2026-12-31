// Start a fresh local member fixture, then close and reopen it. No real transport is configured.
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {setTimeout as wait} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {startStoryMember} from './story-member-local.mjs'
import {decision} from '../src/consent.mjs'

const dir=fileURLToPath(new URL('../../../output/story-product/sa-verify-'+randomUUID(),import.meta.url))
let saved
const config={port:0,dbPath:dir}
for(const first of [true,false]){
  const app=await startStoryMember(config)
  try{
    const headers={}
    const call=async(path,body,status=200)=>{
      const res=await fetch(app.url+'me/v1'+path,{method:body?'POST':'GET',
        headers:{...headers,...(path.startsWith('/stor')?{'x-sa-locale':'en'}:{}),
          ...(body?{'content-type':'application/json',origin:app.url.slice(0,-1),'idempotency-key':body.kind?body.id:randomUUID()}:{})},
        body:body?JSON.stringify(body):undefined,redirect:'error'})
      const data=await res.json()
      assert.equal(res.status,status,path.split('/')[1]+' '+(data.code??'')+' status '+res.status)
      if(data.csrf)headers['x-csrf-token']=data.csrf
      if(data.display)headers['x-sa-display']=data.display
      if(res.headers.get('set-cookie'))headers.cookie=res.headers.get('set-cookie').split(';')[0]
      return data
    }
    const bootstrap=await call('/bootstrap')
    assert.ok(bootstrap.localSession&&bootstrap.stories)
    for(const name of ['','member.mjs','member.css','story.mjs','story.css','samarna.png','story.png','story-faces.webp',
      'welcome-oasis.webp','welcome-scenes.webp','story-art-small.webp','story-faces-small.webp']){
      const resource=await fetch(app.url+name)
      assert.equal(resource.status,200,name)
      await resource.arrayBuffer()
    }
    const email='nada@example.test'
    const {id}=await call('/auth/email-challenges',{email,locale:'en'})
    await call('/auth/email-sessions',{email,id,code:'123456'},201)
    if(first){
      await call('/age/declarations',{adult:true,version:'SA-18-v1',locale:'en'})
      await call('/consents',decision('SERVICE',true,0,'en'))
      await call('/characters',{template:'nada',selfStyle:'FEMININE'},201)
      await call('/conversations',{mode:'NO_MEMORY'},201)
      const {consent:{notice,version}}=await call('/stories')
      await call('/story-consents',{allowed:true,expected:0,version,notice,locale:'en'})
      const {lineId}=await call('/story-roots',{storyKey:'star',revision:1,storyConsentRevision:1,personaVersion:1},201)
      const path='/story-lines/'+lineId
      const result=await call(path+'/turns',{id:randomUUID(),expectedVersion:1,settingsRevision:1,kind:'TEXT',uiLocale:'en',text:'How would that page sound?'})
      assert.equal(result.chargedRounds,1)
      await call(path+'/pause',{expectedVersion:2})
      saved=await call(path)
      console.log('Local full member sign-in, role, free dialogue, balance and pause passed')
    }else{
      const {lines}=await call('/story-roots')
      assert.equal(lines.length,1)
      assert.equal(lines[0].id,saved.id)
      const path='/story-lines/'+saved.id
      const restored=await call(path)
      assert.equal(restored.status,'paused')
      assert.deepEqual(restored.lines,saved.lines)
      assert.equal(restored.expires,saved.expires)
      assert.equal(restored.remaining,99)
      await call(path+'/resume',{expectedVersion:restored.version})
      assert.equal((await call(path)).status,'active')
      assert.equal((await call('/state')).turns.length,0)
      console.log('Reopened persisted member state, unchanged transcript, quota, expiry and resume passed')
    }
  }finally{await app.close()}
  // Keep the member service login cooldown unchanged.
  if(first)await wait(61000)
}
