"use strict";
const {sharedSourcesFor}=require('./companion-share-grants');
const {sharedDependencies,sharedDependenciesValid}=require('./room-shared-provenance');
function privateSharedContext(store,account,conversation,messages){
 const sources=sharedSourcesFor(store,{accountId:account.account_id,targetCharacterId:conversation.character_id});
 const eligible=messages.filter(message=>sharedDependenciesValid(message,sources));
 return {sources,messages:eligible,dependencies:sharedDependencies([...sources,...eligible]),hasDerived:messages.some(message=>message.shared_dependencies?.length)};
}
function assertPrivateSharedContext(store,account,conversation,context){
 const dependencies=context?.shared_dependencies||[];
 if(!dependencies.length)return;
 const sources=sharedSourcesFor(store,{accountId:account.account_id,targetCharacterId:conversation.character_id});
 if(!sharedDependenciesValid({shared_dependencies:dependencies},sources))throw Object.assign(Error('SHARED_CONTEXT_CHANGED'),{code:'SHARED_CONTEXT_CHANGED',status:409});
}
module.exports={privateSharedContext,assertPrivateSharedContext};
