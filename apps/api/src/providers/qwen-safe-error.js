'use strict';
const ALLOWED=new Set(['AccessDenied','access_denied','Model.AccessDenied','App.AccessDenied','Workspace.AccessDenied','Endpoint.AccessDenied','Arrearage','AllocationQuota.FreeTierOnly','InvalidApiKey','invalid_api_key','ModelNotFound','NotFound']);
// Only inspect a bounded error body and retain an exact allowlisted code.
async function safeQwenErrorCode(response){
 const reader=response?.body?.getReader?.();if(!reader)return null;
 const chunks=[];let size=0;
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>8192){await reader.cancel();return null;}chunks.push(value);}
  const data=JSON.parse(Buffer.concat(chunks.map(x=>Buffer.from(x))).toString('utf8'));const code=data?.error?.code??data?.code;
  return typeof code==='string'&&ALLOWED.has(code)?code:null;
 }catch{return null;}finally{reader.releaseLock?.();}
}
function isSafeQwenErrorCode(code){return typeof code==='string'&&ALLOWED.has(code);}
module.exports={safeQwenErrorCode,isSafeQwenErrorCode};
