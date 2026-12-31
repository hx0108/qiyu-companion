'use strict';

const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const assert=require('node:assert/strict');
const {isRoleRoute}=require('../src/role-creation/routes');
const {FIELD_NAMES,CUSTOM_FIELDS}=require('../src/role-creation/content');
const yaml=fs.readFileSync(path.resolve(__dirname,'../../../contracts/openapi.yaml'),'utf8').replace(/\r/g,'');
const matrix={
  'privacy/role-creation':'get post',
  'role-catalog':'get',
  'role-imports':'get',
  'role-matches':'post',
  'role-matches/{matchId}':'get',
  'role-drafts':'get post',
  'role-drafts/{draftId}':'get patch delete',
  'role-drafts/{draftId}/review':'post',
  'role-drafts/{draftId}/rehearsals':'post',
  'role-drafts/{draftId}/commit':'get post',
  'role-proposals':'post',
  'role-proposals/{proposalId}':'get delete',
  'role-proposals/{proposalId}/apply':'post',
  'role-rehearsals/{rehearsalId}':'get delete',
  'role-rehearsals/{rehearsalId}/turns':'post',
  'role-operations/lookup':'get',
  'role-operations/{operationId}':'get',
  'role-adjustments/{adjustmentId}/undo':'post',
  'characters/{characterId}/adjustment-state':'get',
  'conversations/{conversationId}/intro':'get',
  'conversations/{conversationId}/intro/{itemId}':'delete',
  'role-creation-events':'post'
};
function route(s){
  const header='  /api/v1/'+s+':\n';
  assert.equal(yaml.split(header).length,2,'Unique path '+s);
  return yaml.split(header)[1].split(/\n  \/\S+:\n|\ncomponents:\n/)[0];
}
function schema(s){
  const header='    RoleV3'+s+':\n';
  assert.equal(yaml.split(header).length,2,'Unique schema '+s);
  return yaml.split(header)[1].split(/\n    [A-Za-z0-9_]+:\n|\n  \S+:\n/)[0];
}
test('V3 public paths and methods match the strict application/edge route policy',()=>{
  for (const [s,expected] of Object.entries(matrix)){
    const target='/api/v1/'+s.replace(/\{\w+\}/g,'opaque-id');
    const found=Array.from(route(s).matchAll(/^    (post|get|put|patch|delete):$/gm),m=>m[1]);
    assert.deepEqual(found.sort(),expected.split(' ').sort(),s);
    for(const verb of ['get','post','put','patch','delete']) {
      assert.equal(isRoleRoute(verb.toUpperCase(),target),found.includes(verb),verb+' '+target);
    }
  }
});
test('Email bootstrap retains the age/notice gate, account capacity and optional role projections',()=>{
  const home=route('home-bootstrap');
  assert.match(home,/in: query, name: character_id/);
  assert.match(home,/#\/components\/schemas\/RoleV3Home/);
  const fields=schema('Home');
  assert.match(fields,/required: \[access, features, age, notices, notifications\]/);
  assert.match(fields,/const: AGE_PASS/);
  assert.match(fields,/const: DISPLAYED/);
  assert.match(fields,/active_capacity: .*enum: \[1, 3\]/);
  assert.match(fields,/role_creation: .*RoleV3Flags/);
  assert.match(fields,/role_presentation: .*RoleV3Presentation/);
  assert.match(schema('Flags'),/required: \[enabled, catalog, generation, rehearsal, commit, adjustment\]/);
  assert.match(schema('Presentation'),/has_intro: .*boolean/);
});
test('Existing preference writes support unguarded old clients and version zero with optimistic conflict handling',()=>{
  const preferences=route('characters/{characterId}/preferences');
  assert.match(preferences,/^    get:/m);
  assert.match(preferences,/^    put:/m);
  assert.match(preferences,/#\/components\/parameters\/IdempotencyKey/);
  assert.match(preferences,/VERSION_CONFLICT/);
  assert.match(preferences,/TURN_IN_PROGRESS/);
  assert.equal(preferences.match(/schemas\/RoleV3PreferenceResult/g).length,2);
  assert.match(schema('PreferenceResult'),/version: .*minimum: 0/);
  assert.match(schema('PreferenceWrite'),/expected_version: .*minimum: 0/);
  assert.match(schema('PreferenceWrite'),/required: \[preferences\]/);
  assert.match(schema('PreferenceValues'),/reply_length: .*enum: \[short, balanced, null\]/);
});
test('Text and realtime voice use separate versioned notices, independent from creation and private reading',()=>{
  const feature=route('privacy/companion-features');
  assert.match(feature,/^    get:/m);
  assert.match(feature,/^    post:/m);
  assert.doesNotMatch(feature,/IdempotencyKey/);
  assert.equal(feature.match(/schemas\/RoleV3CompanionFeatures/g).length,2);
  const input=schema('CompanionFeatureChange');
  assert.match(input,/required: \[feature, enabled, version\]/);
  assert.match(input,/const: text.*const: bailian-tencent-v1/);
  assert.match(input,/const: text.*const: bailian-kimi-tencent-v2/);
  assert.match(input,/const: voice.*const: volcengine-tencent-v1/);
  assert.doesNotMatch(input,/role-creation-v1|private-tencent-reply-v1/);
});
test('V3 preview changes can be saved with edits or discarded alone at the expected revision',()=>{
  const edit=schema('EditDraft'),draft=schema('Draft');
  assert.match(edit,/required: \[expected_rev\]/);
  for(const action of ['save_preview','discard_preview']) {
    assert.ok(edit.includes(action+': { type: boolean, const: true }'));
  }
  assert.match(edit,/if: \{ required: \[discard_preview\] \}\n\s+then: \{ maxProperties: 2 \}/);
  assert.match(draft,/required: \[.*has_preview_changes.*\]/);
  assert.match(draft,/has_preview_changes: \{ type: boolean \}/);
  assert.match(draft,/import_ref: \{ type: string, minLength: 1 \}/);
});
test('V3 writes and lost-receipt reads require the idempotency header, and all success/error refs resolve',()=>{
  assert.match(yaml,/^    RoleV3IdempotencyKey: .*Idempotency-Key.*required: true.*maxLength: 160/m);
  for(const s of Object.keys(matrix)) {
    const methods=route(s).split(/^    (?=(?:get|post|delete|patch):\n)/m).slice(1);
    for(const operation of methods){
      const verb=operation.split(':')[0];
      assert.equal(operation.includes('#/components/parameters/RoleV3IdempotencyKey'),verb!=='get'||s==='role-operations/lookup',s);
      assert.match(operation,/'20[012]':/);
      assert.match(operation,/#\/components\/responses\/RoleV3Error/);
      if(['patch','post'].includes(verb)) assert.match(operation,/requestBody:\n\s+required: true/);
    }
  }
  for(const [,group,key] of yaml.matchAll(/#\/components\/(schemas|parameters|responses)\/(RoleV3\w+)/g)) {
    const block=yaml.split('\n  '+group+':\n')[1].split(/\n  \w+:\n/)[0];
    assert.match(block,new RegExp('^    '+key+':','m'),group+'/'+key);
  }
});
test('V3 field allowlists mirror executable validation and never allow browser-written approval, account or status',()=>{
  const fields=schema('Fields'),custom=schema('CustomField');
  assert.match(fields,/additionalProperties: false/);
  const names=Array.from(fields.matchAll(/^        (\w+):/gm),m=>m[1]);
  assert.deepEqual(names.sort(),[...FIELD_NAMES].sort());
  assert.deepEqual(custom.match(/enum: \[([^\]]+)\]/)[1].split(', ').sort(),[...CUSTOM_FIELDS].sort());
  for(const item of ['CreateDraft','EditDraft','Start','Commit','RequestProposal','Apply','TurnInput','Undo','Event']){
    const shape=schema(item);
    assert.match(shape,/additionalProperties: false/);
    assert.doesNotMatch(shape,/^        (account_id|status|approved|reviewed|approval|credits|memory):/m);
  }
  assert.match(schema('Commit'),/enum: \[direct, carry, fresh\]/);
  assert.match(schema('Consent'),/const: role-creation-v1/);
  assert.match(schema('Operation'),/UNKNOWN/);
});
test('Restoring a draft when leaving rehearsal is bound to both client-observed revisions',()=>{
  const input=schema('DiscardTrial');
  assert.match(input,/required: \[expected_version\]/);
  assert.match(input,/draft_rev: \{ type: integer, minimum: 1 \}/);
  assert.match(input,/if: .*required: \[discard_adjustments\].*discard_adjustments: \{ const: true \}/);
  assert.match(input,/then: \{ required: \[draft_rev\] \}/);
  assert.match(route('role-rehearsals/{rehearsalId}'),/VERSION_CONFLICT/);
});
