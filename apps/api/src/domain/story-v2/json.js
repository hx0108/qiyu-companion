'use strict';
const requireOk=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code,status:400})};
// JSON.parse discards duplicate keys. Walk lexical tokens too, decoding escaped key names.
function strictParse(s){
  requireOk(typeof s==='string'&&s.length<=131072,'INVALID_JSON')
  let data
  try{data=JSON.parse(s)}catch{throw new Error('INVALID_JSON')}
  requireOk(data&&typeof data==='object'&&!Array.isArray(data),'INVALID_JSON')
  const stack=[]
  for(const match of s.matchAll(/"(?:[^"\\]|\\.)*"|[{}\[\]]/gs)){
    const token=match[0]
    if(token==='{'||token==='['){requireOk(stack.length<32,'INVALID_JSON');stack.push(new Set())}
    else if(token==='}'||token===']')stack.pop()
    else if(s.slice(match.index+token.length).trimStart().startsWith(':')){
      const k=JSON.parse(token), keys=stack.at(-1)
      requireOk(keys&&!keys.has(k)&&!['__proto__','constructor','prototype'].includes(k),'INVALID_JSON')
      keys.add(k)
    }
  }
  return data
}


module.exports={strictParse};
