'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const {slug}=require('./content/fields');

// A release-owned, read-only mount. Verify actual bytes once at startup.
// A bare catalog entry, a demo number or a stale digest cannot publish a clip.
function verifyAudio(dir,approvals) {
  const verified=new Set();
  if (!dir || !path.isAbsolute(dir)) return verified;
  for(const {audio_id:id,audio_sha256:expected} of approvals) {
    if(!slug(id)||/^[0-6]$/.test(id)||!expected||!/^[a-f0-9]{64}$/.test(expected)||
       approvals.filter(a=>a.audio_id===id).length!==1)continue;
    const file=path.join(dir,id+'.mp3');
    try {
      const stat=fs.lstatSync(file);
      if(!stat.isFile()||stat.size<4||stat.size>4*1024*1024)continue;
      const bytes=fs.readFileSync(file);
      if(bytes.toString('ascii',0,3)!=='ID3' && !(bytes[0]===255&&(bytes[1]&224)===224))continue;
      if(createHash('sha256').update(bytes).digest('hex')===expected)verified.add(id);
    } catch(error) {
      if(error.code!=='ENOENT')throw error;
    }
  }
  return verified;
}
module.exports={verifyAudio};
