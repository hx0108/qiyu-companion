// Drive the real lab UI without handing the preview an account or access to any service.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {runInNewContext} from 'node:vm'
const code=await readFile(new URL('../web/lab.mjs',import.meta.url),'utf8')
async function visitor(en){
  const events={},calls=[],posts=[]
  const main={dataset:{},innerHTML:'',focus(){},replaceChildren(){this.innerHTML=''},
    querySelector:q=>q==='select'?{value:'1'}:{checked:false},
    addEventListener:(k,f)=>{events[k]=f},setAttribute(){},removeAttribute(){}}
  const document={querySelector:()=>main,documentElement:{},addEventListener:(k,f)=>{events[k]=f}}
  const fetch=async url=>{
    calls.push(url)
    assert.equal(url,'/me/v1/bootstrap')
    return {ok:true,json:async()=>({market:'SA',environment:'SYNTHETIC'})}
  }
  await runInNewContext('(async()=>{'+code+'\n})()',{
    fetch,crypto:{randomUUID},document,AbortSignal,addEventListener:(k,f)=>{events[k]=f},
    setInterval(){},BroadcastChannel:class{postMessage(x){posts.push(x)}}
  })
  const go=async(...keys)=>{
    for(const key of keys){
      assert.ok(main.innerHTML.includes('data-do="'+key+'"'),'missing control '+key+' on '+main.dataset.view)
      await events.click({target:{closest:()=>({dataset:{do:key}})}})
    }
    assert.deepEqual(calls,['/me/v1/bootstrap'])
    assert.doesNotMatch(main.innerHTML,/role="alert"/)
  }
  if(en)await go('locale')
  return {main,go,document,posts,hide(){document.hidden=true;events.visibilitychange();document.hidden=false}}
}

for(const en of [false,true]){
  const prefix=en?'en · ':'ar · '
  test(prefix+'postcards and language switch show only the selected editorial sample',async()=>{
    for(const who of ['leen','nada']){
      const {main,go}=await visitor(en)
      await go('look-'+who)
      assert.equal(main.dataset.view,'preview')
      assert.match(main.innerHTML,new RegExp('class="art '+who+'"'))
      const initial=main.innerHTML
      await go('locale')
      assert.match(main.innerHTML,new RegExp('class="art '+who+'"'))
      await go('locale')
      assert.equal(main.innerHTML,initial)
      const question=()=>main.innerHTML.match(/class="mine"[^>]*>([^<]+)/)?.[1]
      const answer=()=>main.innerHTML.match(/class="theirs"[^>]*>([^<]+)/)?.[1]
      const q=question(),a=answer()
      assert.ok(q&&a)
      await go('look-sama')
      assert.equal(question(),q)
      assert.ok(answer()&&answer()!==a)
      await go('start')
      assert.equal(main.dataset.view,'invite')
      assert.doesNotMatch(main.innerHTML,/class="messages"|class="art |aria-pressed/)
    }
  })
  test(prefix+'all six optional cues rank just the fixed companions, selection and matching survive language changes',async()=>{
    const {go,main}=await visitor(en)
    await go('browse')
    for(const [cue,who] of Object.entries({listen:'leen',cheer:'sama',reflect:'nada',short:'sama',warm:'leen',few:'leen'})){
      await go('cue-'+cue)
      assert.match(main.innerHTML,new RegExp('data-do="cue-'+cue+'" aria-pressed="true"'))
      assert.match(main.innerHTML,new RegExp('data-suggestion="'+who+'"'))
      assert.equal((main.innerHTML.match(/data-do="look-/g)||[]).length,3)
      await go('locale')
      assert.match(main.innerHTML,new RegExp('data-suggestion="'+who+'"'))
      await go('cue-'+cue)
      assert.doesNotMatch(main.innerHTML,/data-suggestion="/)
    }
    await go('cue-reflect','cue-warm','look-sama','browse')
    assert.match(main.innerHTML,/data-suggestion="nada"/)
    await go('return-welcome','browse')
    assert.doesNotMatch(main.innerHTML,/data-suggestion="|aria-pressed="true"/)
  })
  test(prefix+'help never signs in and a hidden preview clears selections without persisting account state',async()=>{
    const {go,main,hide,posts}=await visitor(en)
    await go('browse','cue-few','look-leen','help','back')
    assert.equal(main.dataset.view,'preview')
    hide()
    assert.equal(main.dataset.view,'concealed')
    assert.doesNotMatch(main.innerHTML,/class="messages"|class="art |aria-pressed|data-suggestion="/)
    // Clearing a guest sample cannot request a lock on a different authenticated tab.
    assert.deepEqual(posts,['hide-preview'])
    await go('reset','browse')
    assert.doesNotMatch(main.innerHTML,/data-suggestion="|aria-pressed="true"/)
    await go('hide')
    assert.equal(main.dataset.view,'concealed')
    assert.deepEqual(posts,['hide-preview','hide-preview'])
  })
}
