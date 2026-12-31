'use strict';

const { randomUUID, randomInt } = require('node:crypto');
const { getCandidate, selectFive } = require('./interaction-candidate-v1');
const { createStoryRegistry, storyContentHash } = require('../domain/interaction-story-graph');

// Operator approval of the complete reviewed text, including every branch and ending.
const approvedHash = '9751414458c8f33136d9b2a404f66a458f2682430b04aa395c6053b1c703d40e';
function emailActivityContent() {
  const content = getCandidate();
  if (storyContentHash(content) !== approvedHash) throw Error('EMAIL_CONTENT_REVIEW_REQUIRED');
  const packs = content.stories.map(story=>({...story, review_status:'APPROVED', exposure:'ENABLED'}));
  const storyRegistry = createStoryRegistry({packs,reviewReceipts:packs.map(pack=>({
    content_id:pack.id,version:pack.version,status:'APPROVED',content_hash:storyContentHash(pack),
    reviewer_id:'qiyu-project-operator',reviewed_at:'2026-11-28T15:01:22Z'
  }))});
  const games = [
    {content_id:'choice-v1',type:'CHOICE',title:'默契二选一'},
    {content_id:'clues-v1',type:'CLUES',title:'三条线索'},
    {content_id:'chain-v1',type:'CHAIN',title:'接龙故事'}
  ];
  return { storyRegistry, games, getGame(id) {
    const game=games.find(row=>row.content_id===id);
    if (!game) throw Object.assign(Error('内容不存在'),{code:'CONTENT_NOT_FOUND',status:404});
    const questions=game.type==='CHAIN' ? [content.openings[randomInt(content.openings.length)].text] :
      selectFive(game.type==='CHOICE'?'choices':'clues',randomUUID());
    return {type:game.type,version:content.version,content:questions};
  }};
}
module.exports = { emailActivityContent };
