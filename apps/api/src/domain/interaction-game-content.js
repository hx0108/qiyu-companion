'use strict';
// Development-only authored fixtures: not reviewed production content.
const PACKS = {
  'choice-dev-v1': {type:'CHOICE',version:'dev-v1',review_status:'UNREVIEWED',content:[
    {text:'周末散步去哪里？',options:['公园','海边']},{text:'今天想喝什么？',options:['茶','果汁']},
    {text:'雨天想做什么？',options:['读书','听歌']},{text:'喜欢哪种光线？',options:['晨光','夕阳']},
    {text:'旅行怎么记录？',options:['照片','文字']} ]},
  'clues-dev-v1': {type:'CLUES',version:'dev-v1',review_status:'UNREVIEWED',content:[
    {aliases:['月亮','月球'],clues:['常在夜空出现','形状看起来会变化','绕着地球运行']},
    {aliases:['雨伞','伞'],clues:['可以收起来','手里握着它','下雨时遮在头顶']} ]},
  'chain-dev-v1': {type:'CHAIN',version:'dev-v1',review_status:'UNREVIEWED',content:['一封没有署名的信，落在了小镇书店门口。']}
};
function getContent(contentId) {
  const content=PACKS[contentId];
  if(!content) throw Object.assign(new Error('CONTENT_NOT_FOUND'),{code:'CONTENT_NOT_FOUND',status:404});
  return structuredClone({...content,content_id:contentId});
}
module.exports={getContent};
