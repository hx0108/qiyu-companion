'use strict';

// Production email requests are authenticated by the same reader as activities.
// The legacy policy remains separate. Never match unknown descendants by prefix.
const base='/api/v1/story-runs';
const id='[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const reads=new RegExp('^/(?:catalog|grants|deletion-jobs/'+id+'|'+id+
  '(?:/(?:messages|export|ending|deletion-impact|commands/'+id+'))?)$');
const writes=new RegExp('^/(?:grants|'+id+
  '/(?:actions|turns|lookup|stop|forks|deletion|journal(?:/remove)?|commands/'+id+'/cancel))$');
function storyRoute({method,pathname}){
  if((method!=='GET'&&method!=='POST')||!pathname.startsWith(base))return false;
  const suffix=pathname.slice(base.length);
  return !suffix||(method==='GET'?reads:writes).test(suffix);
}
module.exports={storyRoute};
