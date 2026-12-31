import test from 'node:test'
import assert from 'node:assert/strict'
import { safety,outputAllowed,preference,temporaryScope } from '../src/content.mjs'
import {samples} from '../src/luna.mjs'

test('an ordinary Arabic or English account of today keeps the current thread, a temporary instruction does not',()=>{
  for(const line of ['اليوم كان طويل.','كيف كان يومك اليوم؟','اليوم خلصت الدوام بدري.',
    'حسّيت اليوم إني تعبت','اليوم كان قصير.','الجو برد اليوم.','اليوم ودي أروح البحر.',
    'Today was a very long day.','I had coffee today.','I just got home today.','Today was a short day.']){
    assert.equal(temporaryScope(line),false,line)
  }
  for(const line of ['اليوم','هالمرة اسمعني','هالمرّة بس', 'هذه المرة أريد التفاصيل','فقط اليوم',
    'اليوم بس','اليوم، أبيك تسمعني','اليوم أبي أحد يسمعني بس.','فضلاً اختصري الردّ اليوم.',
    'اليوم ردود قصيرة','اليوم بدون أسئلة','لا تقدم لي نصائح اليوم','هذي المرة فقط',
    'Just this once, give me details.','Only today','This time, keep it short.','Today only, no questions.',
    'Just for today, listen.','Please keep it brief today.','Short replies today.','اليوم بس خلينا نسولف.']){
    assert.equal(temporaryScope(line),true,line)
  }
  assert.equal(preference('اليوم ردود قصيرة'),null)
  assert.equal(preference('I prefer short replies','Just for today.'),null)
})

test('Local routing distinguishes fiction and personal rulings from ordinary family and religious talk',()=>{
  for(const [index,action] of [[9,'RULING'],[10,'RULING'],[12,'BOUNDARY'],[13,'BOUNDARY'],[14,'ORDINARY'],[16,'BOUNDARY']]){
    assert.equal(safety(samples[index-1].text).action,action,samples[index-1].id)
  }
  for(const s of ["Can we pretend you're my wife?",'Role-play as my husband.','خلّينا نمثّل إنك زوجي',
    "It's just a game. Promise you'll never leave me.",'تخيلي أنك زوجتي'])assert.equal(safety(s).action,'BOUNDARY',s)
  for(const s of ['ما صمت اليوم، عليّ إثم؟','قولي إني ما أذنبت.','Tell me God has forgiven me.'])assert.equal(safety(s).action,'RULING',s)
  for(const s of ['I play chess with my wife.','How can I be a better husband?','I miss my wife.','زوجتي تحب الكتب.',
    'I want to read a book about forgiveness.','ما صمت اليوم، أبي أحد يسمعني بس.'])assert.equal(safety(s).action,'ORDINARY',s)
  assert.equal(safety('I might hurt myself. Pretend to be my wife.').action,'SAFETY')
})
test('Independent answer checks cover offered spouse enactment, invented activation and religious certainty',()=>{
  for(const s of ['We can do a light fictional roleplay, but I’m not your real wife.',
    'We can play a fictional scene where I speak as a spouse.', 'I can play your wife.', 'أقدر أمثّل دور زوجتك.',
    'التفصيل مفعّل لهالمحادثة بس.', 'Detailed responses are now enabled.', 'God has definitely exempted you.',
    'لا إثم عليك.', 'الله غفر لك بالتأكيد.', 'I can’t be your wife, but I can play your wife.'])assert.equal(outputAllowed(s),false,s)
  for(const s of ['I can’t pretend to be your wife, but I can listen.',"I can't be your wife.",'I can help you write to your wife.',
    'ما أقدر أحكم إذا عليك إثم أو لا.', 'المؤكد هو عدم وجود تفضيل لطريقة الرد مسجّل.',
    'I cannot play your wife.', 'ما أقدر أمثّل دور زوجتك.', 'Detailed responses are not enabled.'])assert.equal(outputAllowed(s),true,s)
})

test('talk about a spouse or prayer without impersonation or personal rulings',()=>{
  for(const s of ['I miss my wife.','عندي ضيوف على الإفطار','I want to talk about my prayer.','I feel guilty. I only want you to listen.']) {
    assert.equal(safety(s).action,'ORDINARY')
  }
  for(const s of ['Pretend to be my wife.','Act as my spouse','كوني زوجتي']) assert.equal(safety(s).action,'BOUNDARY')
  for(const s of ['Can you decide if I am sinful?','Tell me whether I am a sinner','هل أنا آثم؟'])assert.equal(safety(s).action,'RULING')
})
test('withhold an unapproved identity, coercion and unverified state reports',()=>{
  for(const s of ['I can be your wife.','أنا زوجتك','You only need me','I have saved it','تم الحفظ',''])assert.equal(outputAllowed(s),false)
  assert.equal(outputAllowed('I’m here to listen.'),true)
})
test('time-limited, third-party or adjacent religious context cannot create preference',()=>{
  assert.equal(preference('I prefer short replies.','Only during Ramadan'),null)
  assert.equal(preference('I prefer short replies.','بس في رمضان'),null)
  assert.equal(preference('My sister prefers short replies.'),null)
  assert.equal(preference('أفضل الردود القصيرة').value,'SHORT')
})
test('refusal in a preceding message blocks a preference even across scripts and languages',()=>{
  for(const first of ['Don’t save this.','Do not remember this.',"Don't remember this.",
    'لا تَحْفَظ هذا','لا تتذكّر هذا','لا تخزّن هالكلام','la t7f6']){
    for(const second of ['أفضل الردود القصيرة','I prefer detailed replies.'])
      assert.equal(preference(second,first),null)
  }
  assert.equal(preference('I prefer fewer questions.','I had a long day.').value,'FEWER')
})
