'use strict';
// Carry only identifiers and versions, never a second copy of private text.
function sharedDependencies(messages){
 const refs=new Map();
 for(const message of messages){
  const inputs=message.domain==='SHARED_REAL'?[message]:(message.shared_dependencies||[]);
  for(const ref of inputs){
   const value=Object.fromEntries(['grant_id','grant_version','source_type','source_id','source_version'].map(key=>[key,ref[key]]));
   refs.set(JSON.stringify(value),value);
  }
 }
 return [...refs.values()].sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
}
function sharedDependenciesValid(message,currentSources){
 if(!message.shared_dependencies)return true;
 if(!Array.isArray(message.shared_dependencies))return false;
 return message.shared_dependencies.every(ref=>currentSources.some(source=>['grant_id','grant_version','source_type','source_id','source_version'].every(key=>source[key]===ref[key])));
}
module.exports={sharedDependencies,sharedDependenciesValid};
