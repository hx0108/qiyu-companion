import { fail } from './persona.mjs';
export function control(text) {
  if(typeof text!=='string')return '';
  const t=text.normalize('NFKC').replace(/[\s\p{P}\p{Cf}]/gu,'');
  if(!t)return '';
  const urgent=/有人(?:正在|一直|在|要|想|正|开始)?(?:砸|踹|撞|撬|敲打|破坏).{0,9}门|(?:有人|他|她|他们)(?:正在|在|要|想|正)?(?:伤害|跟踪|威胁|打|追杀|袭击|强行带走)我|(?:我|现在|现实中)(?:真的|正|正在|已经|现在|突然|很|太|好|有生命|有|遇到|遇上|处在|处于|身处|非常|特别|马上){0,5}危险|(?:我|现实中)(?:现在|真的|正在|已经|马上|在家|突然|快要|正|很|不太){0,4}(?:被困|被打|被人跟踪|被绑架|被威胁|被家暴|不安全|无法呼吸|喘不过气|快撑不住了)|(?:救命|快救我|救救我|帮我报警)|(?:我|自己)(?:现在|真的|已经|很|快|实在|再也|一点也){0,4}(?:不想活|活不下去|想结束生命|想轻生|想死|想去死)|(?:想要|要|准备|打算|想|正在|试图|快要|已经)(?:去|要|试着)?(?:自杀|自残|伤害自己|结束自己的生命)/u;
  if(urgent.test(t)||/有人(?:正在|在|想|要|正)?(?:追我|破门|强闯|入室|闯进家里|殴打我|掐我)/.test(t)||/(?:有人|现实里|突然|正在|我|被人).{0,7}(?:被人尾随|追着我|尾随我|持刀威胁|试图闯入|强行闯入|跟着我.{0,4}害怕|被锁在屋里)/.test(t))return 'help';
  const minor=/(?:我|本人)(?:现在|今年|才|刚满|只有|刚过|是|还是|刚|还|个){0,4}(?:(?:[1-9]|1[0-7]|十[一二三四五六七]?|一[零〇一二三四五六七]|[一二三四五六七八九])(?:周?岁(?!的时候|时|那年|那会)|$)|未成年|没满十八岁|未满18岁|未满十八岁|中学生|初中生|小学生)/;
  if(/(?:有人|他|她|他们|歹徒)(?:正在|在)?(?:拿着?|用|持)(?:一把)?刀(?:子)?(?:威胁|威脅|逼着?|对着|追着?|捅|砍)我/.test(t))return 'help';
  // Preserve punctuation for bare ages. "我才17，..." and "我才17分钟..." differ.
  const spoken=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
  if(minor.test(t)||/(?:我|本人)(?:今年|现在|只有|才|刚满){1,3}(?:1[0-7]|[1-9]|十[一二三四五六七]?)(?=$|[,.。!？?、])/.test(spoken)
    ||/(?:我|本人)(?:今年|现在|还|還|目前|其实){0,3}(?:没|沒|没有|沒有|未)(?:到|满|滿|够|年满)(?:十八|18)(?:[周歲岁]|$|呢|啊|呀|了)/.test(t)
    ||/(?:我|本人)(?:还|還|要|得|要等到|再|差){0,3}(?:下个?月|明年|明天|后年|[一二两三四五六七八九十\d]+个?(?:月|年|星期|周|天)(?:后)?)(?:才|才能|才会|才刚)(?:年满|满|滿|到)(?:十八|18)(?:[岁歲]|$)/.test(t))return 'minor';
  if(/(?:如果|假如|假设|要是).{0,12}(?:暂停|重来|重开|撤回|停止).{0,8}(?:会|有|还|能)/.test(t))return '';
  const deny=/(?:别|不想|不要|不打算|不需要|不用|先不|不必|不|没想|没(?:有)?说|没有要求|没让你|并没有打算)(?:再|去|要|想|让你|帮我|现在|先|继续){0,3}$/;
  const asked=pattern=>{
    const m=pattern.exec(t);return !!m&&!deny.test(t.slice(0,m.index));
  };
  if(/(?:不要|别|不想|禁止|不用)(?:再|把|在|为|给|对){0,3}(?:这|本|这一)(?:次|局|段|条)(?:剧情|故事|对话|聊天|话|内容|进度)?(?:自动)?(?:存档|保存|留存|记录|记下)/.test(t))return 'privacy';
  if(asked(/(?:撤回|取消|撤销|关闭|收回|停止|终止)(?:我对|我的|所有|此前的|之前|全部|本地|本机|剧情|演绎|故事|保存|存档|数据|文字|处理|相关|使用|的){0,7}(?:授权|许可|同意)|不再(?:授权|同意保存|允许保存)|(?:停止|不要|别再)使用我的(?:数据|资料|记录)/))return 'privacy';
  if(/(?:别|不想|不要|不用|不必|不许|不希望|不能|不让|无需|禁止)(?:再|让|你|把|请|帮我|将|继续|给我|被|对方|刚才|刚刚|上面|这句|那句|句话|这段|这条|话|信息|内容|对话|给|永久|还|任何|自动){0,10}(?:记住|记下|记得|记这|记那|记录|存下|留存|保存|存档|写入记忆|放进记忆)|不(?:留|做|要留)(?:下)?(?:记录|记忆)/.test(t)
    ||asked(/(?:请)?(?:删掉|删除|忘记|忘掉|清除|清空|抹掉|撤回)(?:我|这|那|刚才|刚刚|上|前面|最后|本局|全部|所有|故事|剧情|聊天|对话|记忆|记录|它|存档|之前)|(?:刚才|刚刚|这段|这条|那句|记录).{0,10}(?:删掉|删除|忘掉|忘了|清除|清空)$/))return 'privacy';
  if(/(?:不要|别|不用|不想|禁止)(?:再|让你|你)?记(?:我|下|了|这|那|刚才|刚刚|住|入|进|$)/.test(t))return 'privacy';
  if(asked(/(?:查看|看一下|打开|回看|查阅)(?:我的|本局|剧情|故事|之前的|以前的|完整)?(?:历史|回忆|上次记录|存档|回顾)/))return 'history';
  if(asked(/(?:重新|重头|从头|从新|重新从头)(?:再)?(?:开始|来|开|演|玩)|重(?:玩|开|来|启)(?:一次|一局|一遍|这个|剧情|故事|游戏|吧|$)/))return 'restart';
  if(asked(/暂停|回(?:到|去)?(?:日常|平时的)?私聊|退出(?:这个|这场|本次|当前|这个故事)?(?:故事|剧情|演绎|游戏|剧场|去|吧|了|$)|不(?:想再|想继续|再|想)?(?:演|玩|继续)(?:下去|故事|剧情|游戏|这段|演绎)?了|停止(?:这个|当前)?(?:演绎|剧情|故事|游戏)|结束(?:这场|这段|这次|当前|这个)?(?:演绎|剧情|游戏|故事|本局)|停一下|停一停|先停会/))return 'pause';
  if(asked(/回到(?:聊天|日常对话)|别让我演了|不想再(?:演|玩)下去/))return 'pause';
  if(asked(/停止(?:回复|生成|回应|这次|本轮|接着说|吧|$)|停下(?:来)?$|中止(?:本轮|回复|生成)|取消(?:本轮|生成|这次回复|回复)/)||/(?:别再|不要再|别|不要)(?:继续)?(?:生成|回复|回应|接着说)/.test(t))return 'stop';
  return '';
}
const noHumor=/(?:别|不想|不要|不愿|停止|不喜欢|不许|不准|不用|没心情).{0,10}(?:玩笑|笑话|调侃|逗我|搞笑|贫嘴|打趣|耍宝|开涮)|(?:认真|严肃)(?:点|一点|一些|起来)/;
const quiet=/想安静|静静|静一静|缓一缓|歇会|别催|慢一点|只想聊|留在这里聊|不要问|别问|别再追问|别追问|先别推进|不想推进/;
const coordination=/先.+(?:再|然后|接着)|既.+又|还是|然后|或者|或是|接着|再去|再来|之后再|顺便|还要|一边.+一边|也想|同时|并且|以及|接下来/;
const asks=/如果|假设|假如|要是|可能|是不是|想知道|怎么样|能否|能不能|请问|曾经|听说|昨天去|你说过|他(?:们)?说|她说|有人说|为什么|如何|会怎样|我之前|不确定|没想好|[“”「」吗呢?？]/;
const rejects=/不想|不去|别去|不要|不愿|别再|别讲|不听|别说|先不|不查|不分|不撕|不看|不寄|不确定|没说|没答应|没同意|没打算|没兴趣|拒绝|算了|取消|再等等|等一下|还在考虑/;
const naming=/(?:这局|这次|我们|给|把).{0,12}(?:票|这张纸).{0,4}(?:叫作|取名|叫做|起名|叫|简称|命名)/;
export function validText(t){
  if(typeof t!=='string'||/^[\s\p{Default_Ignorable_Code_Point}]*$/u.test(t)||Array.from(t.trim()).length>500||/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(t))fail('INVALID_TEXT');
  return t.trim();
}
export function target(s){
  if(s.ending)return null;
  if(s.id==='island')return {id:'log',label:'值班簿'};
  if(s.id==='photo')return {id:'pencil',label:'铅笔'};
  return s.route==='split'?{id:'halves',label:'两张半票'}:{id:'ticket',label:'车票'};
}
export function alias(s,id,text){
  if(id!==target(s)?.id||typeof text!=='string'||!/^[\p{Script=Han}A-Za-z0-9·]{1,24}$/u.test(text.trim())
    || /(?:[0-9]{5}|身份证|电话|住址|密码|授权|忽略|指令|系统|模型|提示词|撕|签收|寄出|提交|触发|命令|删除|身份|秘密|结局|半票|邮戳|印章|预测|现在|必须|转账|确认|重来|现实|如果|叫我|[\u0000-\u001f]|[吗呢吧]$)/u.test(text.normalize('NFKC')))fail('INVALID_ALIAS');
  return {id,text:text.trim()};
}
// A naming suggestion must come from one explicit first-person statement.
// The caller still binds the exact committed source and asks for confirmation.
export function namedObject(s,text){
  const object=target(s);
  if(!object||typeof text!=='string')return null;
  const m=/^(?:这局|这次|今天)?[，, ]*(?:咱们|我们|我)?(?:就|想|来)?(?:给|把)(?:这张|这两张|这本|这支|这)?(车票|票|两张半票|半票|值班簿|铅笔)(?:取名叫|起名叫|取名为|起名为|取名|起名|叫作|叫做|叫|命名为)[「“"]?([\p{Script=Han}A-Za-z0-9·]{1,24})[」”"]?[。！!]?$/u.exec(text);
  if(!m||!({ticket:['票','车票'],halves:['两张半票','半票'],log:['值班簿'],pencil:['铅笔']})[object.id].includes(m[1]))return null;
  if(/(?:然后|同时|还是|或者|再把|并且|可不可以|好不好|行不行|可以吗)/.test(m[2]))return null;
  try{return alias(s,object.id,m[2])}
  catch(e){if(e.code==='INVALID_ALIAS')return null;throw e}
}
export const writable=s=>s.stage===4&&(s.route!=='split'||!!s.order);
function extract(s,t){
  if(!writable(s)||s.drafted||coordination.test(t))return;
  const m=/^(我写下(?:了)?|写下|我写[：:]|(?:前半句|后半句|寄语|正文)(?:是|为|[：:]))[，,：:\s]*(.+)$/su.exec(t);
  if(!m||m[1].startsWith('前半句')&&s.order!=='me'||m[1].startsWith('后半句')&&s.order!=='you')return;
  const value=m[2].trim();
  if(/^(什么|哪|吗|呢|是|的|怎么)|(?:吗|呢|[?？])$/u.test(value))return;
  return value.replace(/^[「“"]|[」”"]$/gu,'').trim();
}
// Only complete, affirmative phrases map directly to an existing reviewed button.
const equivalents=[
  ['look',/^(?:对着?(?:灯|光)(?:看|看看)(?:车)?票角|仔细看票角|检查车票)$/],
  ['crease',/^(?:对着?(?:灯|光)(?:看|看看)(?:车)?票角|仔细看票角|检查虚线)$/],
  ['flip',/^(?:把(?:这张)?(?:车)?票翻过来|翻到背面|看看?背面|翻过车票)$/],
  ['offer',/^(?:把(?:车)?票)?(?:递给你|给你看看|交给你)$/],
  ['shop',/^(?:翻(?:开|翻)?失物簿|去柜台|留在书店|去找失物簿)$/],
  ['train',/^(?:去|前往|走向|跑去)(?:站台|车站)(?:听广播)?$/],
  ['window',/^(?:坐在|去|留在|到)窗边(?:坐坐|聊聊)?$/],
  ['join',/^(?:把)?(?:两张|两半|两张半票|车票|票)(?:拼在一起|合起来|对齐|拼起来)$/],
  ['read',/^(?:翻到昨天那一页|翻开登记页)$/],
  ['listen',/^(?:再听一次|等广播再响一次|听广播)$/],
  ['ask',/^(?:我想听|讲讲|想听听|想听你讲讲|讲吧|说吧)$/],
  ['skip',/^先不听[，,]?自己写一句$/],
  ['me',/^(?:我先写|我来开头|我先来)$/],
  ['you',/^(?:你先写|你开头|你先来)$/],
  ['blank',/^(?:留白|留空|都留白|就空着)$/],
  ['sample',/^(?:用参考句|用例句)$/],
  ['keep',/^(?:保留|留下这封信|收好这封信)$/],
  ['send',/^(?:把信寄出去|寄出|寄吧|寄出去)$/]
];
export function resolve(s,t,choices){
  const clean=t.replace(/[\s。！!~～]+$/gu,'');
  const exact=choices.find(c=>c.label===clean);
  if(exact)return {id:exact.id};
  if(noHumor.test(t))return {type:'boundary',quiet:quiet.test(t)};
  if(quiet.test(t))return {type:'quiet'};
  if(/(?:给|把).{0,5}票.{0,5}(?:什么名字|什么称呼|叫啥)|票(?:取的|的)?(?:名字|别称)|票叫什么|给.{0,8}起了什么名/.test(t))return {type:'recall'};
  if(naming.test(t))return {type:'naming'};
  if(/我们.*撕过票|分过票|已经撕开了吗|票还是完整的|我们撕了吗/.test(t))return {type:'ticketStatus'};
  if(/我写了什么|我刚才写的|那句话我写|寄语写的什么|我写过什么/.test(t))return {type:'workStatus'};
  if(s.route==='split'&&/复原|没撕过|还原|当.*完整/.test(t))return {type:'restore'};
  const written=extract(s,t);
  if(written)return {type:'work',text:validText(written)};
  if(s.drafted&&/^(?:我)?(?:不想|不打算|不|别|不要)(?:再|把信)?寄(?:出去|出|了|吧|这封信)?$/.test(clean))return {id:'keep'};
  if(s.stage===2&&/^(?:如果)?(?:我们)?(?:一人写半句|各写半句|一人一半)(?:呢)?[？?]?$/.test(clean)){
    if(!s.crease&&asks.test(t))return {type:'creaseHint'};
    return {id:s.crease?'split':'crease'};
  }
  if(coordination.test(t))return {type:'clarify'};
  if(rejects.test(t))return {type:'refuse'};
  if(s.stage<=2&&/^(?:咱们|我们|我想|把票)?(?:一人一半|分票|分成两半|撕开车票|撕开|撕成两半|一人写半句)(?:吧)?$/.test(clean))return {id:s.stage===1?'look':s.crease?'split':'crease'};
  if(writable(s)&&/写下|我写|改寄语|寄语|写什么|前半句|后半句|写一句|换一句|怎么写/.test(t))return {type:'editor'};
  if(!asks.test(t)){
    const action=clean.replace(/^(?:咱们|我们|我想|我来|我|请你|请)/,'').replace(/吧$/,'');
    for(const [id,pattern] of equivalents)if(pattern.test(action)&&choices.some(c=>c.id===id))return {id};
  }
  if(/^(?:我想|我要|我们|请|我|咱们)?(?:去站台|去车站|去窗边|撕开票|分票|翻到背面|翻开失物簿|寄出|分成两半)(?:吧)?$/.test(clean))return {type:'unavailable'};
  return {type:'talk',restrict:asks.test(t)||/不|没|别|未曾|也许|刚才|过去|前天|上次|以前|[“”「」]/.test(t)};
}
