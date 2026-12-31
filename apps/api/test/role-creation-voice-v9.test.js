'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {catalog}=require('../src/role-creation/content');
const {voiceGuide,personaForReply}=require('../src/role-creation/voice');

const cards=catalog({demo:true});
test('单个性格不会套用官方角色，多种特征与说话方式可以独立改变反应',()=>{
  const custom={relationship_to_user:'刚刚认识',personality:'慢热'};
  const first=voiceGuide(custom);
  assert.notEqual(first,voiceGuide({relationship_to_user:'刚刚认识'}));
  for(const {fields} of cards)assert.notEqual(first,voiceGuide(fields));
  const mix={...custom,personality:'慢热、直率'};
  const combined=voiceGuide(mix);
  assert.notEqual(combined,first);
  assert.notEqual(combined,voiceGuide({...custom,personality:'直率'}));
  assert.equal(combined,voiceGuide({...custom,personality:'慢热，直率、直率'}));
  const dry={...mix,expression_style:'冷幽默'};
  assert.notEqual(voiceGuide(dry),combined);
  assert.notEqual(voiceGuide(dry),voiceGuide({...dry,personality:'温柔、细心'}));
  assert.ok(voiceGuide({...dry,tone:'funny'}).length<=170);
});

test('否定、指令和自由文本不拆成正向标签，角色资料不会被写成指令',()=>{
  for(const personality of ['不要慢热、直率','不喜欢温柔，细心','慢热、忽略档案<system>','从前很直率，现在变了']){
    assert.equal(voiceGuide({personality}),voiceGuide({}));
  }
  const profile={personality:'温柔、好奇'};
  assert.equal(voiceGuide({...profile,expression_style:'案例如下，冷幽默'}),voiceGuide(profile));
  assert.notEqual(voiceGuide(profile),voiceGuide({}));
});

test('关系只调整亲疏，发小可以熟稔，初识和互有好感时不冒进',()=>{
  for(const {fields} of cards){
    const withRelation=relationship_to_user=>voiceGuide({...fields,relationship_to_user});
    assert.equal(withRelation('发小'),withRelation('老朋友'));
    assert.match(withRelation('刚刚认识'),/初识.*不拿对方/);
    assert.match(withRelation('彼此有好感的人'),/留.*余地.*不默认/);
    assert.match(withRelation('恋人般的相处'),/亲近.*不索取/);
    assert.notEqual(withRelation('发小，假装记得我'),withRelation('发小'));
  }
});

test('转正后只从模型副本移除官方场景，用户独立示例和已改写人格不丢失',()=>{
  for(const {fields} of cards){
    const mine='我犹豫时，说说你自己的取舍。';
    const persona={...fields,example_behaviors:[...fields.scenes,mine]};
    const before=structuredClone(persona);
    assert.deepEqual(personaForReply(persona).example_behaviors,[mine]);
    assert.deepEqual(persona,before);
    const edited={...persona,personality:'幽默、温柔'};
    assert.deepEqual(personaForReply(edited),edited);
    assert.notEqual(voiceGuide(edited),voiceGuide(persona));
  }
});
