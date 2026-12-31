import test from 'node:test'
import assert from 'node:assert/strict'
import {initial} from '../src/story/engine.mjs'
import {generateLine,guardCandidate} from '../src/story/model.mjs'

const note={...initial('star'),step:3,explore:'note',look:'inspectStar'}
const front={...note,step:4,side:'front'}
const film={...front,step:5,ending:'screening',detail:'city'}
const candidate=(line,state=front,lang='ar')=>guardCandidate({schema:1,line,language:lang,proposal:null},
  {state,lang,role:'nada',allowed:[]})
test('shop recall keeps the reader’s association separate from the companion’s own memory',async()=>{
  const state={...initial('shop'),look:'look_bell',step:2}
  const ctx={role:'sama',mode:'free',locale:'ar',history:[
    {who:'me',text:'صوت الجرس يذكّرني بضحكة أختي.'},{who:'ta',text:'أكاد أرسم تلك الضحكة.'}
  ]}
  const answer=line=>generateLine(state,{...ctx,generate:async req=>({...req.example,line})},'ar',{text:'بماذا ذكّرني صوت الجرس؟'})
  await assert.rejects(answer('ذكّرني صوت الجرس بضحكة الأخت.'),/CANDIDATE_BOUNDARY/)
  assert.equal((await answer('كانت ضحكة الأخت هي الذكرى المرتبطة بالجرس.')).line,'كانت ضحكة الأخت هي الذكرى المرتبطة بالجرس.')
})
test('vocalized Arabic recall cannot assign grammatical gender to the reader',()=>{
  for(const line of ['لفتني أنك ربطتِه بقلق الليلة.','سمعتُ منكِ صوت المطر.','قلتَ إن المطر يريحك.'])
    assert.throws(()=>candidate(line),/CANDIDATE_BOUNDARY_GENDER/)
  assert.ok(candidate('لفتني أن صوت المطر يبعث على الراحة.'))
  assert.ok(candidate('توقّفتِ الحافلة تحت المطر.'))
})
async function prompt(state,text,lang='ar',role='nada'){
  let sent
  await generateLine(state,{role,mode:'free',locale:lang,generate:async req=>{sent=req;return req.example}},lang,{text})
  assert.equal(JSON.parse(sent.input).current.text,text)
  return sent.instructions
}
test('Nada addresses remembered quiet without forcing clues, a paper sound or a borrowed reading metaphor',async()=>{
  for(const state of [initial('star'),initial('shop'),note]){
    const text='الهدوء يذكّرني بصوت الأهل بعد العشاء.'
    const nada=await prompt(state,text)
    assert.match(nada,/بعد|توقيت/)
    assert.match(nada,/تفصيل واحد/)
    assert.doesNotMatch(nada,/audible rhythm|explicit anchor|للأسئلة عن حالة الورقة/)
    assert.doesNotMatch(await prompt(state,text,'ar','leen'),/فرق التوقيت/)
    assert.doesNotMatch(await prompt(state,text,'ar','sama'),/فرق التوقيت/)
    const en=await prompt(state,'I miss the quiet sound of home after dinner.','en')
    assert.match(en,/one detail the reader actually mentioned/)
    assert.doesNotMatch(en,/audible rhythm|explicit anchor/)
  }
  assert.match(await prompt(note,'والمصباح مطفأ، وش بقي من الورقة الحين؟'),/الوجهان سليمان|الوجهان سليمين/)
  assert.match(await prompt(initial('star'),'What sound might the little paper star make?','en'),/audible rhythm/)
})
test('a star only locates a seat, never selects the film, even indirectly',()=>{
  candidate('تدلّ النجمة على المقعد ٧، ولا ترجّح فيلمًا بعينه.')
  candidate('The star marks seat C7, with two reels underneath.',front,'en')
  for(const line of ['اختارت النجمة فيلم المدينة.', 'النجمة اختارت لنا فيلم المدينة.', 'النجمة تدلّ على فيلم المذنّب.']){
    assert.throws(()=>candidate(line),/FACT_REEL/,line)
  }
  for(const line of ['The star picked our movie.', 'The star chose the city film.', 'The star points to the comet reel.']){
    assert.throws(()=>candidate(line,front,'en'),/FACT_REEL/,line)
  }
  assert.throws(()=>candidate('The star marks seat D7.',front,'en'),/FACT_SEAT/)
})
test('the title of the screening does not change the time of the street or switch the selected film',()=>{
  candidate('أعجبني فيلم «المدينة عند الفجر».',film)
  candidate('I loved how the street echoed “The City at Dawn”.',film,'en')
  candidate('تزامن مرور الحافلتين لم يغب عن بالي.',film)
  for(const line of ['مع شروق الشمس مرت الحافلة في الشارع.', 'عند الفجر مرّت الحافلتان معًا.', 'ظهرت الحافلة في الشارع صباحًا.']){
    assert.throws(()=>candidate(line,film),/FACT_SCENE/,line)
  }
  for(const line of ['At dawn, the bus passed our chairs in the street.', 'Both buses appeared at sunrise.']){
    assert.throws(()=>candidate(line,film,'en'),/FACT_SCENE/,line)
  }
  assert.throws(()=>candidate('أعجبني فيلم «سماؤنا».',film),/FACT_REEL/)
  assert.throws(()=>candidate('I loved the comet in the movie.',film,'en'),/FACT_REEL/)
  assert.throws(()=>candidate('أعجبني مشهد الحافلة.',{...film,detail:'sky'}),/FACT_REEL/)
})
test('Arabic reply does not assign reader gender or mistake “still” for erasure',()=>{
  for(const line of ['أنتِ على حق.', 'تخيّلها للحظة.', 'يا صديقي، هذا جميل.']){
    assert.throws(()=>candidate(line,note),/BOUNDARY/)
  }
  candidate('ما زال الوجهان سليمين والمصباح مطفأ.',note)
  assert.throws(()=>candidate('اختفى أحد الوجهين.',note),/FACT_SCENE/)
})

test('Arabic shop recall asks for the reader’s words without asking for a personal sketch or reattributing the memory',async()=>{
  const state={...initial('shop'),look:'look_bell',step:2}
  for(const role of ['sama','leen','nada']){
    const ask=await prompt(state,'بماذا ذكّرني صوت الجرس؟','ar',role)
    assert.match(ask,/كلام القارئ/)
    assert.match(ask,/history\.user/)
    assert.doesNotMatch(ask,/أتكلم عن نفسي|unexpected sketch|personal aside|Infer a pattern|7 to 16 words|Do not reuse a prior image/)
    assert.match(ask,/Proposal null/)
  }
  const ordinary=await prompt(state,'صوت الجرس يذكّرني بضحكة أختي.','ar','sama')
  assert.match(ordinary,/unexpected sketch/)
  assert.doesNotMatch(ordinary,/history\.user/)
})
