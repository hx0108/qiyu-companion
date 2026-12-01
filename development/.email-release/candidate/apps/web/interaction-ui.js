const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const titles = {CHOICE:'默契二选一',CLUES:'三条线索',CHAIN:'接龙故事',STORY:'短篇剧情'};
const storyLabels = {quiet:'安静地待一会儿',talk:'聊聊这本书',farewell:'在这里道别',continue:'再走一小段',next:'继续故事'};
const rules = {CHOICE:'五题，双方选好再揭晓。',CLUES:'每题三次机会，也可以直接查看答案。',CHAIN:'你一句，我一句，共五组。',STORY:'选择故事走向，随时暂停续玩。'};
const control = (action,label,busy,extra='') => `<button type="button" class="btn btn-line" data-action="activity-action" data-activity-action="${action}" ${extra} ${busy?'disabled':''}>${label}</button>`;

export function interactionSelection({catalog=[],characterName='',busy=false,development=false}={}) {
 return `<section class="card" aria-labelledby="interaction-title"><h2 id="interaction-title">和${escape(characterName)}一起玩</h2>${development?'<p class="muted">体验内容</p>':''}<div class="flow-actions">${catalog.map(item=>`<button type="button" class="btn btn-line" data-action="start-activity" data-content-id="${escape(item.content_id)}" ${busy?'disabled':''}>${escape(item.title??titles[item.type]??'活动')}</button>`).join('')}</div>${catalog.length?'':'<p role="status">暂时没有可开始的活动。</p>'}</section>`;
}

export function interactionActivity({activity,busy=false,error='',draft=''}={}) {
 if(!activity)return '<section class="card"><p role="status">请选择一个活动。</p></section>';
 const a=activity,ended=['COMPLETED','CANCELLED','EXPIRED','INVALIDATED'].includes(a.state);
 let content='';
 if(a.state==='READY')content=`<p>${rules[a.type]??''}</p>${control('START','开始',busy)}`;
 else if(a.state==='PAUSED')content=`<p role="status">已暂停，进度已保留。</p>${control('RESUME','继续',busy)}`;
 else if(ended)content=`<p role="status">${a.state==='COMPLETED'?'本次活动已完成。':a.state==='CANCELLED'?'已退出本次活动。':'本次活动已不可继续。'}</p>${a.type==='CHOICE'&&a.state==='COMPLETED'?`<p>有 ${escape(a.matches)} 题选择一致。</p>`:''}<button type="button" class="btn btn-line" data-action="activity-selection">${a.type==='STORY'?'重新选择剧情或活动':'选择其他活动'}</button>`;
 else if(a.type==='CHOICE')content=`<p>第 ${Number(a.round)+1} / 5 题</p><h3>${escape(a.question?.text)}</h3><div class="flow-actions">${(a.question?.options??[]).map((text,i)=>control('ANSWER',escape(text),busy,`data-answer="${i}"`)).join('')}</div>`;
 else if(a.type==='CLUES')content=`<ol>${(a.question?.clues??[]).map(text=>`<li>${escape(text)}</li>`).join('')}</ol><p>还可猜 ${Math.max(0,3-Number(a.attempts??0))} 次</p>${inputForm('GUESS','你的答案',draft,200,busy)}${control('REVEAL','查看答案',busy)}`;
 else if(a.type==='CHAIN')content=`<p>${escape(a.question)}</p><p>第 ${Number(a.round)+1} / 5 组</p>${(a.turns??[]).length%2?(error?'<p role="status">本轮暂未完成。</p>':'<p role="status">正在等待角色接续…</p>'):inputForm('USER_LINE','接着写一句',draft,500,busy)}`;
 else if(a.type==='STORY')content=`<p>${escape(a.node?.text)}</p><div class="flow-actions">${(a.node?.choices??[]).map(choice=>control('CHOOSE',escape(typeof choice==='string'?(storyLabels[choice]??choice):choice.label),busy,`data-choice-id="${escape(typeof choice==='string'?choice:choice.id)}"`)).join('')}</div>`;
 const turns=(a.turns??[]).map(turn=>`<li>${escape(turn.text??(turn.answer?`答案：${turn.answer}`:turn.user_answer!==undefined?`你的选择：${turn.user_answer+1}，角色选择：${turn.character_answer+1}`:turn.guess??''))}</li>`).join('');
 return `<section class="card" data-activity-id="${escape(a.activity_id)}" data-activity-version="${escape(a.version)}" data-round="${escape(a.round)}" aria-labelledby="activity-title" aria-busy="${busy}"><h2 id="activity-title">${titles[a.type]??'互动活动'}</h2>${a.domain==='FICTION'?'<p class="muted">虚构剧情</p>':''}${error?`<p role="alert">${escape(error)}</p>`:''}${content}${a.type==='STORY'&&a.result?.text?`<p>${escape(a.result.text)}</p>`:''}${a.type==='STORY'&&a.state==='COMPLETED'?(a.memento?`<section aria-label="已保存的剧情纪念卡"><h3>剧情纪念卡 · 已保存</h3><p>${escape(a.memento.text)}</p></section>`:a.result?.memento?.save==='OPT_IN'?`<section aria-label="剧情纪念卡"><h3>剧情纪念卡</h3><p>${escape(a.result.memento.text)}</p>${control('SAVE_MEMENTO','保存纪念卡',busy)}</section>`:''):''}${turns?`<ol aria-label="已提交的轮次">${turns}</ol>`:''}<div class="flow-actions">${a.domain==='FICTION'?'<button class="btn btn-line" data-action="activity-journal">剧情手记</button>':''}${a.state==='ACTIVE'?control('PAUSE','暂停',busy):''}${!ended?control('CANCEL','退出活动',busy):''}</div></section>`;
}
function inputForm(action,label,draft,max,busy){return `<form data-activity-form="${action}"><label>${label}<input name="answer" value="${escape(draft)}" maxlength="${max}" required ${busy?'disabled':''}></label><button class="btn btn-primary" type="submit" ${busy?'disabled':''}>提交</button></form>`;}
