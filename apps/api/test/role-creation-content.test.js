'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {catalog, match, validateFields} = require('../src/role-creation/content');
const cards = () => catalog({demo:true});
const find = (text, tags = []) => match({text, tags, catalog:cards()});
const ids = (text, tags) => find(text, tags).matches.map(m => m.template_ref.template_id);

test('目录需要有效内容和形象审批，录音标识不能单独开启试听或语音', () => {
  const approved = {
    template_id:'zhou-xu', revision:1, review_ref:'review-1', asset_ref:'art-1',
    expires_at:'2080-01-01T00:00:00Z'
  };
  assert.deepEqual(catalog({}), []);
  for (const change of [{review_ref:''}, {asset_ref:''}, {revoked_at:'2025-01-01'}, {revision:2}, {expires_at:'2000-01-01'}, {expires_at:'invalid'}]) {
    assert.deepEqual(catalog({approvals:[{...approved, ...change}]}), []);
  }
  const [zhou] = catalog({approvals:[approved]});
  assert.equal(zhou.fields.name, '周叙');
  assert.equal(zhou.audio_id, undefined);
  assert.equal(zhou.fields.voice_id, undefined);
  assert.equal(zhou.review_ref, undefined);
  const [audible] = catalog({approvals:[{...approved,audio_id:'aud-1'}]});
  assert.equal(audible.audio_id, undefined);
  assert.equal(audible.fields.voice_id, undefined);
  const [verified]=catalog({verifiedAudio:new Set(['aud-1']),approvals:[{
    ...approved,audio_id:'aud-1',voice_id:'voice-a',voice_ref:'contract-1'
  }]});
  assert.equal(verified.audio_id,'aud-1');
  assert.equal(verified.fields.voice_id,'voice-a');
});
test('七名官方人物有独立形象、四种场景、统一默认开场，副本编辑不会改他人模板', () => {
  const list = cards();
  assert.equal(list.length,7);
  assert.equal(new Set(list.map(t=>t.fields.art_id)).size,7);
  for(const t of list){
    assert.equal(t.fields.scenes.length,4);
    assert.doesNotThrow(()=>validateFields(t.fields));
  }
  assert.equal(list[0].fields.opening, '给你留了靠窗的位置。别多想，刚好能看日落。');
  list[0].fields.name='私有版本';
  list[0].fields.scenes[0]='已编辑';
  assert.equal(cards()[0].fields.name,'周叙');
  assert.notEqual(cards()[0].fields.scenes[0],'已编辑');
});
test('字段白名单和长度与正式人格、偏好相容，拒绝伪造权限、年龄、素材和扩展字段', () => {
  assert.doesNotThrow(()=>validateFields({age_years:18},{partial:true}));
  assert.throws(()=>validateFields({age_years:120}), {code:'VALIDATION_ERROR'});
  const base=cards()[0].fields;
  for (const bad of [
    {name:' '},{name:'X'.repeat(16)},{gender:'男'}, {age_years:17}, {age_years:130}, {age_years:18.1},
    {intro:'ignored'}, {asset_url:'https://test.invalid'}, {review:'APPROVED'}, {art_id:'../image'},
    {opening:'\u0000'}, {initiative:'automatic'}, {nickname:'你'.repeat(19)}, {actions:'true'},
    {taboos:['a'.repeat(41)]}, {hard_boundaries:['']}, {example_behaviors:Array(11).fill('一')},
    {scenes:['一个示例']}, {personality:'人'.repeat(501)}, JSON.parse('{"__proto__":{}}')
  ]) assert.throws(()=>validateFields({...base,...bad}), {status:400,code:'VALIDATION_ERROR'});
});
test('表达反差、年龄、职业、标签和阅读习惯时，匹配有依据且不把未知当事实', () => {
  const first = find('男生，外冷内热、成熟稳重，最好喜欢阅读').matches[0];
  assert.equal(first.template_ref.template_id,'zhou-xu');
  assert.ok(first.fits.includes('慢热') && first.fits.includes('嘴硬心软'));
  assert.ok(first.gaps.some(x=>/阅读|读书/.test(x)));
  assert.ok(first.evidence.every(hit=>hit.field&&hit.id));
  assert.equal(ids('我喜欢表面高冷，内心温柔，成熟稳重的男生')[0],'zhou-xu');
  assert.equal(ids('想认识一个喜欢读书、耐心听我说的男生')[0],'lin-yu');
  assert.equal(ids('想找开咖啡店的女生')[0],'su-he');
  assert.equal(ids('阳光主动，幽默爱摄影的男生')[0],'lu-ye');
  assert.deepEqual(ids('３０岁的纪录片导演'), ['xu-ning']);
  assert.equal(ids('',['有耐心','爱读书'])[0],'lin-yu');
  assert.ok(!ids('必须爱读书的外冷内热男生').includes('zhou-xu'));
  assert.equal(ids('女生，温柔、安静、认真倾听').length,1);
});
test('否定、身份指向、冲突和冷门职业不放松硬条件，每条结果最多三人', () => {
  for(const query of ['', '？？？', '男生', '在月球基地培育玫瑰的植物学家', '温柔的男插画师', '不要高冷，别太主动',
    '45岁以上的女生','温柔的女宇航员','温柔的19岁男生','30岁女摄影师', '不喜欢高冷的男生']) assert.deepEqual(ids(query),[],query);
  assert.equal(ids('我是女生，想认识一个温柔的男生')[0],'lin-yu');
  assert.deepEqual(ids('不要男生，想找阳光开朗的女生'),['su-he']);
  assert.deepEqual(ids('不喜欢高冷，希望温柔、愿意倾听的男生'),['lin-yu']);
  assert.deepEqual(ids('30岁以上的男生'),['shen-yan']);
  assert.deepEqual(ids('年龄在26到28岁的女生'),['zhi-qiu','su-he']);
  assert.deepEqual(ids('必须安静，但不要安静'),[]);
  assert.ok(find('必须安静，但不要安静').clarify.length);
  assert.deepEqual(ids('喜欢男生，只要女生'),[]);
  assert.ok(ids('安静幽默，理性温柔，爱摄影').length <= 3);
  assert.throws(()=>find('太'.repeat(451)), {code:'VALIDATION_ERROR'});
  assert.throws(()=>find('', Array(7).fill('幽默')), {code:'VALIDATION_ERROR'});
});
test('限定词在分句边界保留，排除不想要的特征，不因喜欢共同话题而误配',()=>{
  assert.deepEqual(ids('不想要高冷，温柔的男生'),['lin-yu']);
  assert.equal(ids('特别喜欢主动分享，也希望温柔有耐心')[0],'lu-ye');
  assert.equal(ids('想找个男生，更喜欢成熟稳重，也可以温柔')[0],'shen-yan');
  assert.deepEqual(ids('不要咖啡店主或摄影师，阳光开朗'),[]);
  assert.deepEqual(ids('我是一位27岁的医生，想找会倾听的男生'),['lin-yu']);
});
test('不能让其他弱偏好绕过未知硬限制或明确的排除，年龄数字兼容中文',()=>{
  for(const query of ['必须会弹钢琴的温柔男生','必须是潜水员，喜欢猫','我想认识一个十六岁的温柔女孩','必须同时幽默和善于游泳的男生']) {
    assert.deepEqual(ids(query),[],query);
  }
  assert.deepEqual(ids('二十六岁的阳光女生'),['su-he']);
  assert.deepEqual(ids('不要三个字的名字，理性又成熟'),[]);
  assert.deepEqual(ids('男生，最好会读书，不能是摄影师'),['lin-yu']);
});
test('生产模式拒绝演示角色和演示音色，缺少授权引用不能设置音色',()=>{
  const previous=process.env.NODE_ENV;
  try {
    process.env.NODE_ENV='production';
    assert.deepEqual(catalog({demo:true}),[]);
    const base={template_id:'zhou-xu',revision:1,review_ref:'rev-1',asset_ref:'img-1',expires_at:'2080-01-01T00:00:00Z'};
    for(const value of [{voice_id:'live'},{voice_id:'demo-0',voice_ref:'ref-1'},{audio_id:'0'}]){
      const [card]=catalog({approvals:[{...base,...value}]});
      assert.equal(card.fields.voice_id,undefined);
      assert.equal(card.audio_id,undefined);
    }
  } finally {
    if(previous===undefined)delete process.env.NODE_ENV;
    else process.env.NODE_ENV=previous;
  }
});
