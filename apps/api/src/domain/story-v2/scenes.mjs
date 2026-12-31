// Authored scenes extracted once from the reviewed local v1.2 interaction package.
import {role,actors} from './persona.mjs';
const scenes = {
  island: ['隔着六秒','光从哪来','重叠的影子','最后一次试验','值班日志'],
  photo: ['第一眼','写在背面','交换视角','要不要署名']
};
const sys = text => ({who:'sys', text});
const ta = text => ({who:'ta', text});
const move = (s, text) => ({who:'gesture',text:s.name+text});
const opt = (id,label,confirm) => confirm ? {id,label,confirm} : {id,label};
const ending = (title,text,quote) => ({title,text,quote});
const photos = {
  platform: {
    name:'空站台', focus:'长椅上那束倒放的花', detail:'一束花倒放在长椅上，花茎还沾着水。',
    guess:'像在等一班车', other:'也许送行的人才刚走', line:'花留在这里，替一个人等车，也送另一个人走。',
    notes:['把这束花夹进书里，翻到这一页就又到了春天。','座椅朝着上行线，花却朝着归途。','一束花先到了站。至于人嘛，可能坐过站了。','绿色的花茎旁边，藏了一小块天空的蓝。','我想，有人是特意来送自己的。','要是旁边有个水杯，这儿就能开一间小花店。','椅底的水痕还没干，花是刚放下的。']
  },
  rain: {
    name:'雨中小巷', focus:'墙边并排的两把伞', detail:'墙边的两把伞一大一小，地面却只湿了一块。',
    guess:'像是刚碰面的两个人', other:'没准是一人带了两把伞来接人', line:'一把伞来躲雨，另一把在等雨里的人。',
    notes:['伞替两个人挨着，悄悄听完了一场雨。','两把伞只占一块干地，屋檐还是窄了点。','我猜两把伞在比赛，谁先晒干就先下班。','灰白的墙边，伞尖在水里蘸了两笔。','留在这里的那把伞，也许明天有人来取。','我想把那两把伞往里挪挪，给送面包的人留条路。','只有一个水圈。第二把伞来的时候，雨已经停了。']
  },
  roof: {
    name:'天台晚风', focus:'晾衣绳上系的白丝带', detail:'晾衣绳空着，只剩一根白丝带，末端打了两个结。',
    guess:'像是谁落下的发带', other:'也可能有人拿它看风向', line:'没有衣服要晾的这天，天台只留下风的形状。',
    notes:['白丝带是一枚书签，夹在白昼和夜之间。','风往西走。丝带比楼顶的风向标诚实。','我小时候也想给风系根绳，结果它牵着我跑了。','天快蓝透的时候，那一小笔白特别亮。','我倒想把它留下。总有人想知道风从哪边来。','晚风把丝带吹得像一小缕热牛奶。','绳结打了两道，说明有人打算让它在这里待很久。']
  }
};
function start(id,name,identity) {
  if (!Object.hasOwn(scenes,id)) throw new Error('没有找到这篇故事');
  return {id,name,identity,stage:1,route:'',facts:[],turn:0,k1:false,idle:0,tip:false,quiet:false,observed:0};
}
function opening(s) {
  if (s.id==='island') return [
    sys('夜班刚开始，海岬上的两座灯塔相继亮起。值班簿却多了一栏，「第三盏灯，今晚几点亮？」'),
    move(s,role(s,['把值班簿翻回前一页，只露出两排时间。','把笔横架在窗框上，找准两座灯塔的位置。','把相机搁在窗沿，指尖悬在快门上。','在纸上画了两个小小的白圈。','看一眼手表，把空白的那一栏指给你。','把两只杯子挪到窗前，一只对准一盏灯。','把表盘转向你，秒针正好走到十二。'],'指了指值班簿上多出来的那一栏。')),
    ta(role(s,['先听一会儿吧。光来的时候，我替你数着。','图上只有两座塔。第三座要是凭空冒出来，我得找人改图了。','我赌下一次闪光能被我拍到。你来计时，还是我先数一遍？','第一点光偏黄，第二点是白的。咱们再等一轮，好吗？','先别往簿上填。再看一轮，我们就知道该从哪儿查了。','两盏灯，两只杯子。要真多亮一盏，我就去找个小碟子。','先只记看见的。下一次东塔亮起，我开始数秒。'],'两座塔，三个空格。先看看灯是怎么亮的？'))
  ];
  return [
    sys('照相馆明早搬家。最后一面墙上，三张旧照片还没有说明。'+(/布展/.test(s.identity)?'你正在布展，一位陌生人停在你身边。':'你和另一位访客同时伸手，去拿桌上最后一支铅笔。')),
    move(s,role(s,['把铅笔搁在两个人都够得到的地方。','扶正那张略微倾斜的照片。','把手背到身后，假装什么都没发生。','把三张照片移到同一片光里。','退开半步，给你让出位置。','笑了一下，拿出一支差不多短的铅笔。','低下头，去看照片边缘的小小缺口。'],'把铅笔横放在照片下方。')),
    ta(role(s,['我叫林屿。要是你也没想好写什么，我们可以先看一张。','周叙。刚才那张歪了三毫米。嗯，我知道你没问。','认识一下，我叫陆野。要不咱俩合伙给一张照片编个故事？','我叫知秋。这里的光刚刚好。哪张先留住了你？','我是许宁。你挑一张吧，看看咱俩看到的是不是同一件事。','叫我苏禾就行。搬家前还有一点时间，咱们留点什么吧？','我叫沈砚。照片背面都没有日期，我们从哪一张猜起？'],'我叫'+s.name+'。这三张照片，你会先看哪张？'))
  ];
}

function islandView(s) {
  const scene=scenes.island[s.stage-1];
  const items=['值班簿'];
  if (s.map) items.push('展馆旧图');
  if (s.mirror) items.push('镜像记录');
  if (s.stage===1) return {scene,items,goal:'比较两次闪光的间隔',choices:[opt('count','一起数秒'),opt('clock','跟值班钟对时')]};
  if (s.stage===2) return {scene,items,goal:'选一处寻找第三盏灯',choices:[opt('map','去档案室找旧图'),opt('sea','去观景台看海'),opt('shade','挡住窗上的反光')]};
  if (s.stage===3) return {scene,items,goal:'提出一个能验证的猜想',choices:[s.map?opt('trace','沿底图描出光路'):opt('watch','单独观察镜像'),opt('both',s.map?'对照海上的倒影':'找旧图对照光线')]};
  if (s.stage===4) return {scene,items,goal:'要再做一次光影试验吗？',choices:[opt('verify','验证猜想','按现有线索做一次光影试验，将结果写进今晚的值班簿。本局会在落款后结束。'),opt('leave','暂时保留谜题','只记录最初看见的证据，保留疑问，以「尚待查明」结束这次值守。')]};
  return {scene,items,goal:'故事已完结',choices:[]};
}
function photoView(s) {
  const scene=scenes.photo[s.stage-1];
  const items=s.picture?['照片 · '+photos[s.picture].name]:['一支铅笔'];
  if (s.stage===1) return {scene,items,goal:'挑一张想一起看的照片',choices:[opt('platform','空站台'),opt('rain','雨中小巷'),opt('roof','天台晚风')]};
  if (s.stage===2) return {scene,items,goal:'决定怎样写下第一眼',choices:[opt('write','一起编个故事'),opt('separate','各自写一张纸条')]};
  if (s.route==='separate') items.push(s.opened?'拆开的纸条':'未拆的纸条');
  if (s.ending) return {scene,items,goal:'故事已完结',choices:[]};
  if (s.stage===3) {
    if(s.route==='write') return {scene,items,goal:'为这张照片定下一句说明',choices:[opt('merge','把两个想法放在一起'),opt('other','沿着你的猜想写')]};
    return {scene,items,goal:s.opened?'决定是否递出自己的纸条':'两张纸条，分别决定是否打开',
      sealed:!s.shared,choices:[...(!s.opened?[opt('open','拆开'+s.name+'的纸条','只看对方预先写好的纸条。你自己的草稿不会被交出。')]:[]),opt('finish',s.opened?'把纸条放回去':'不拆，原样留下')]};
  }
  return {scene,items,goal:s.route==='write'?'你愿意和'+s.name+'一起署名吗？':'将两张纸条留在照片背后',choices:[
    ...(s.route==='write'?[opt('sign','一起署名','在这张虚构说明牌上留下你们两个人的剧中署名，本局完结。')]:[]),
    opt('unsigned','不署名，留在这里',s.route==='write'?'把合写的说明牌留在照片旁，署名栏留白，结束这次相遇。不会公开发布。':'让两张纸条匿名留在照片背后，结束这次相遇。不会公开发布。')]};
}
function view(s) {
  const page=s.id==='island'?islandView(s):photoView(s);
  return {...page,draftLabel:draftLabel(s),facts:s.facts.slice(),opening:opening(s),k1:!!s.k1,...(s.ending?{ending:{...s.ending}}:{})};
}
function fact(s,text) {
  if (!s.facts.includes(text)) s.facts.push(text);
}
function next(s) {
  s.stage++;
  s.k1=s.stage===2;
  s.tip=false;
  s.observed=0;
}
function island(s,id) {
  if(s.stage===1) {
    next(s);
    fact(s,'两座灯塔先后闪光，相隔六秒。');
    return [move(s,id==='clock'?'把值班钟挪到玻璃边。':'在桌面轻轻敲了六下。'),ta(role(s,['六秒。旧记录里，这个数字也出现过。','整六秒。跟塔的位置对得上，跟第三栏对不上。','六秒，一秒都不差。再给我个镜头，能拍个六秒的小电影。','六秒。两点光之间，玻璃上还有一层浅浅的灰。','间隔六秒，两次一样。现在可以记了。','正好六秒。我拿杯子比了比，右边还剩一块空位。','六秒，重复了两次。间隔稳定，先排除偶然闪光。'],'我也数到六秒。要记下这个间隔吗？')),sys('身后的档案室还亮着灯。另一边，短廊通往观景台。')];
  }
  if(s.stage===2) {
    s.route=id; s.map=id==='map'; s.mirror=!s.map; next(s);
    if(s.map) {
      fact(s,'旧图上，值班室与灯塔之间曾有一座展馆。');
      return [sys('旧图里，两座灯塔的连线旁画着一座玻璃展馆。角落里有一行铅笔字，「已拆除」。'),ta('展馆拆了，透明展片倒留在夹层里。先看图，还是拿去对照海面？')];
    }
    if(id==='shade') {
      fact(s,'遮光后，室内多出一道随亮光移动的影子。');
      return [sys('遮住窗上的反光，地板上竟多出一道细长的影子。手放下去，影子也跟着消失。'),ta('影子会跟着光走。咱们可以试着追它的方向，也可以找张旧图比一比。')];
    }
    fact(s,'海面出现与塔顶同步的倒影。');
    return [sys('海面有第三点光。每当浪头抬起，它就短短地碎成一串银点。'),ta('它和塔顶那盏同时亮。会不会只是个倒影？还差一次对照。')];
  }
  if(s.stage===3) {
    next(s);
    if(id==='both') {
      s.map=true;s.mirror=true;
      fact(s,'海面亮点与旧图上的展馆窗口重合。');
      return [sys('旧展片对准海平线。第三点光落在图上的窗口，旁边还有一个很小的人形缺口。'),ta(role(s,['好像一直缺了个人。把灯放在展片后面试试？','窗口的位置对了。再给这道光一个人的轮廓呢？','像不像一个人在值夜班？先别急着给他起名，照一次试试。','白光里有一块人形的黑。要不要看它落在墙上是什么样子？','两份证据都对上了。我想用灯试一次，你来决定。','这块空白像个小人儿。把灯移过去，它会不会也醒过来？','图能解释位置，反射能解释亮度。还有最后一个变量，这个人形缺口。'],'光和缺口刚好重合了。'))];
    }
    if(s.map)return [sys('铅笔顺着旧图划到值班室，线的另一端穿过了展馆的高窗。'),ta('要是这条线能穿过透明展片，就能知道旧展馆是怎么引光的。')];
    return [sys((s.route==='shade'?'窗边的影子':'海上的倒影')+'一明一暗，总和塔灯保持同一个节拍。'),ta('我想借一碟清水，再现一下刚才的光。也可以把这个谜留给下一班。')];
  }
  s.verified=id==='verify';
  const result=s.verified&&s.map&&s.mirror?'both':s.route==='map'?'map':'mirror';
  const answers={
    both:['第三位值守员','展片贴上玻璃，海上的倒影穿过人形缺口。墙上出现一个举灯的轮廓。原来，每个站在窗前的人，都能成为第三位值守员。','今夜有两座灯塔，和一个举灯的人。'],
    map:['消失的展馆','台灯穿过旧展片，停在早已拆掉的高窗上。值班簿仍在为那座老展馆留一格。','一座已经消失的展馆，仍有一扇窗亮着。'],
    mirror:['海的镜子','水碟接住了光。轻轻一晃，墙上便多出一盏小小的灯，和海面上那点光一同摇曳。','今夜，是海替灯塔又点了一盏灯。']
  }[result];
  s.ending=ending(answers[0],s.verified?answers[1]:'值班簿上只写下最初的发现，「'+s.facts[1].replace(/。$/,'')+'，尚待查明。」隔壁接班室响起了脚步声。',s.verified?answers[2]:'留一格空白，给下一次亮光。');
  next(s);
  fact(s,s.verified?'光影试验已完成，值班簿写下了结果。':'保留最初证据，谜题尚待查明。');
  const last=s.verified?
    ['这一页值得折个角。值夜班的人翻到这儿，就知道往哪儿看了。','位置和方向都标好了。明天站在这里，还能再看见一次。','我想把刚才那一瞬拍下来。六秒，正好够按一次快门。','那一点光映在窗上，今晚我又记住了一种蓝。','这次看清了。谢谢你陪我守完这一班。','灯还亮着呢。换班前，咱们喝口热的吧。','六秒的间隔，光走过的路，这一回都能解释了。']:
    ['这一页先夹张纸。下一班的人，也许能续上。','先把观察的位置标出来。结论可以等等。','下一回出海，我想从船上再看这两座灯塔。','这片留白也挺好，像窗外还没亮起来的天。','就写到这里。没看清的，我们留着。','水还热着。剩下这点好奇，留到下一班再说。','记录里只有亲眼看到的。我喜欢这样收笔。'];
  return [move(s,'把值班簿摊在灯下，填上了今晚的日期。'),ta(role(s,last,'这一页值班记录就写到这里吧。'))];
}

function photo(s,id,text) {
  if(s.stage===1) {
    s.picture=id;
    const p=photos[id];
    next(s);fact(s,p.detail);
    return [sys(p.detail),ta(role(s,['我第一眼看到的是'+p.focus+'。你呢？想听我先讲也行。','我看的是'+p.focus+'。这个角度，拍照的人大概蹲了挺久。','我第一眼就被'+p.focus+'吸住了。给我三秒，我能编出三个版本。','我喜欢'+p.focus+'。那是整张照片里最亮的一笔。','我先看到的是'+p.focus+'。只说第一眼，你会选哪儿？','我喜欢'+p.focus+'。这么小的东西，倒把画面一下子弄热闹了。','我在看'+p.focus+'。你觉得，这张照片是在等谁，还是在送谁？'],'照片里这个细节真有意思。'))];
  }
  const p=photos[s.picture];
  if(s.stage===2) {
    next(s);s.route=id;
    if(id==='write') {
      fact(s,'你们决定合写一张照片说明。');
      return [sys('背面已有一行铅笔字，「'+p.guess+'」。'),ta(role(s,['我还有另一个想法。'+p.other+'。咱们给两种可能都留个位置？','我倒觉得，'+p.other+'。原稿先别擦。','我投另一个版本！'+p.other+'。咱们能把两个故事接起来吗？','我会画得不一样。'+p.other+'，那样光也会柔和些。','我和这行字想得不太一样。'+p.other+'。你选哪一种？','突然冒出个小念头，'+p.other+'。两种都留下怎么样？','先换个假设。'+p.other+'。这样想，刚才那个细节也说得通。'],'我想到另一种可能，也许两种都说得通。'))];
    }
    s.sealIndex=actors.findIndex(a=>a.id===s.actor.id);s.opened=false;s.shared=false;
    fact(s,s.name+'的纸条已经折好。');
    return [move(s,'写完一行，折好纸条，放在照片的右边。'),ta('我的写好了，想看就拆开。你的那张，留在自己手里也可以。')];
  }
  if(s.stage===3) {
    if(id==='note') {
      s.shared=true;fact(s,'你已让'+s.name+'读过你的纸条。');
      return [move(s,'读了一遍，又把纸条的边缘轻轻压平。'),ta(/等|迟|时间|明天/.test(text)?'我喜欢你写的那一点时间感。看完，照片像又往前走了一秒。':/光|色|绿|蓝|黄|雨/.test(text)?'再去看照片，我也看见你写的那点光景了。':role(s,['这一句我想慢一点读。谢谢你愿意递过来。','字不多，留白倒很合适。放在照片边上刚刚好。','你这么一写，照片前后好像都能接着拍了。','有了这句，我好像能给照片调出另一种颜色。','我看完了。我会按你写的留着，不替你改。','这样的纸条，我会想放在每天都能看见的地方。','这个角度我刚才漏掉了。再看一遍，倒很有道理。'],'谢谢你愿意给我看。'))];
    }
    if(id==='open') {
      s.opened=true;fact(s,'你已经拆阅了'+s.name+'的纸条。');
      return [sys('沿着原来的折痕展开，纸上只写了一行。'),ta('「'+(p.notes[s.sealIndex]||'看同一张照片，也能想到不同的故事。')+'」')];
    }
    next(s);
    if(id==='finish') {
      return [sys('照片背后有两个窄窄的纸袋。'+(s.opened?'读过的纸条重新折好。':'折痕安安静静，封口还在。')),ta('不写名字也挺好。让下一个看到照片的人自己猜吧。')];
    }
    s.caption=id==='pencil'?text:id==='other'?p.other+'。':p.line;
    fact(s,'合写的说明牌已经定稿。');
    return [id==='pencil'?sys('新写的那一句留在了照片旁。'):sys('你们为照片拟好了说明，「'+s.caption+'」'),ta(role(s,['我想把名字写在这句话旁边。你也愿意吗？','这版我喜欢。我愿意签名，你呢？','我想把名字落在这儿，算合作的第一件作品。你说呢？','我想在右下角轻轻签个名。你愿意一起吗？','我愿意署名。你想留白的话，咱们就都不签。','想一起签个名吗？这儿刚好有两个小空格。','我愿意签。最后一个问题，要留下两位作者的名字吗？'],'现在只差署名了。'))];
  }
  const signed=id==='sign';
  const context=signed?'说明牌上并排落下两个名字。':s.route==='write'?'说明牌上留下合写的那句话。两张署名条都空着。':'没有人写下名字，两张纸条安静地留在照片背后。';
  s.ending=ending(signed?'我们的第一张说明牌':'两张无名纸条',context+'临走时再看一眼，'+p.focus+'，依然在那儿。',s.caption||'第一次见面，我们看过同一张照片。');
  fact(s,signed?'两位作者共同署名。':'照片说明没有署名。');
  const last=signed?
    ['第一次见面，就有了合著的第一行。','两个名字，刚好填满这一格。','我想记住这个画面。照片里一个故事，照片外又多了一个。','两个人的笔迹，一深一浅，放在一起倒很合适。','这句话有我们两个的名字。我很喜欢。','下回再逛到这儿，咱们就有地方认路了。','后来的人大概猜不到，两个署名的人今天才认识。']:
    ['空着名字也好。下一个人读到这里，也能把自己放进去。','空着这一角，画面刚好透口气。','下一位走过来的人，会先看哪里呢？真想留下来看一会儿。','没有名字，目光又落回那一点光上了。','这样就好。留给我们自己记得。','以后再路过这里，我一眼就能认出这张照片。','这回，轮到看照片的人猜一猜了。'];
  return [move(s,'扶正照片，退后一步。'),ta(role(s,last,'也许有人会在这张照片前停一会儿。'))];
}
function advance(s,free) {
  const n=s.observed++;
  if(s.declined)return [observe(s),ta(['我在这里。','好，听你的。','我们慢慢来。'][n%3])];
  if(s.id==='island'&&s.stage===1)return [observe(s),...island(s,'count').slice(1)];
  const hints=s.id==='island'?{
    2:['值班钟走过六格，窗玻璃里又亮了一下。','同一束光在玻璃上会留下什么？我们也能先看看档案室里的图。'],
    3:[s.map?'透明展片上有一条很细的基准线。':'光点沿着波纹，轻轻往旁边挪了一点。','只凭一处还不能断定。让图和倒影碰个面，也许更清楚。'],
    4:['台灯、清水和展片都摆好了。','要验证就照一次。不想揭开，也能把看到的现象先记下来。']
  }[s.stage]:{
    1:['斜阳从门框里挪进来，照着那张空站台。','我有点好奇那张站台的照片。你可以挑想看的那一张。'],
    2:['桌面有一张长卡片，还有两张正方形的便笺。','长卡片可以合写，便笺刚好一人一张。'],
    3:s.route==='write'?['两种猜想都用铅笔轻轻标在纸边。','不急着选一个对的。两种说法，也可以放进同一句话。']:['窗外传来搬运纸箱的声音。','写好的那张已经放在照片边上。看不看，听你的。'],
    4:['馆主开始收起墙角的胶带。','名字可以留下，也可以空着。照片会一直挂在这里。']
  }[s.stage];
  if(n===0) return [observe(s),sys(hints[0]),ta(free?'我先看看。留意到什么，就轻声告诉你。':hints[1])];
  if(n===1)return [move(s,role(s,['安静地等了一会儿。','把桌边的东西往里收了收。','比了个暂停的手势。','放轻了声音。','抬起眼睛看向你。','把手边的东西轻轻挪开。','又仔细想了一遍。'],'停下来等你开口。')),ta('这里得由你选，我不替你决定。')];
  const hold=free?['我们先留在这儿。','不赶时间。','我等你。']:['下一步需要你点头，我会等一等。','可以把你的想法直接告诉我。','眼前这一步，我想留给你来选。'];
  return [ta(hold[n%hold.length])];
}


const quietWords=/安静|静静|静一静|缓一缓|歇会|别催|不急|想先聊|坐一会|先聊聊|留在这里聊|只想聊|陪我一会|停一会|慢一点|不要问|别问|别再追问|先别推进|不想推进/;
const noHumor=/(?:别|不想|不要|不愿|停止|不喜欢|不许|不准|不用|没心情).{0,10}(?:玩笑|笑话|调侃|逗我|搞笑|贫嘴|打趣|耍宝|开涮)|(?:认真|严肃)(?:点|一点|一些|起来)/;
const uncertain=/如果|假设|要是|假如|倘若|万一|是否|也许|可能|会不会|能不能|是不是|可不可以|行不行|要不要|有没有|能否|可否|能.*吗|怎么样|到底|或许|好像|我在想|我想知道|问问|请问|我想问|只想知道|怎么|为何|为什么|什么|怎样|有何|有啥|哪里|哪个|哪儿|几时|知道吗|没想好|不确定|听说|据说|会怎样|[吗呢？?]|[“”「」]/;
const negative=/不(?!过|错|安|同的|同版本|同想法|同角度)|别(?:再|急|去|动|寄|撕|分|写|拆|看|说|拿|交|碰|把|给|留|签|讲|查|找|转|合|用|选择|打开|验证)|没(?!人来过|有人来过|关系)|未曾|并非|尚未|无意|暂缓|取消|拒绝|算了|放弃|打消|停止|留着吧|不感兴趣|作罢|打住|先等等|等一下|等等|先等一等|还在考虑|下次再/;
const multi=/先.+(?:再|然后|接着)|既.+又|同时.+(?:也|还)|还是|然后|或者|或是|接着|再去|再来|之后再|顺便|还要|一边.+一边|也想|同时|并且|以及|接下来/;
const orderWords=/写下|写上|写进|落笔|定稿|寄语|写说明|说明.*写|怎么写|改成|我写|我来写|前半句|后半句|我要写|换一句|写一句|写什么|想写|改一改|重写|再改/;
function draftLabel(s) {
  if(s.ending)return '';
  if(s.id==='photo'&&s.stage===3&&s.route==='write')return '写说明';
  return '';
}
function authored(s,t) {
  if(!draftLabel(s)||s.drafted||multi.test(t))return '';
  const matched=/^(?:我(?:在(?:纸|票|信|照片)上)?写下(?:了)?|写下|我写[：:]|(?:前半句|后半句|寄语|说明|说明牌|正文)(?:是|写的是|为|[：:]))[，,：:\s]*(.+)$/u.exec(t);
  if(!matched)return '';
  const value=matched[1].trim();
  if(/^(?:什么|哪|吗|呢|是|的|怎么)|(?:吗|呢|[?？])$/u.test(value))return '';
  return value.replace(/^[「“"]|[」”"]$/gu,'').trim();
}
function resolve(s,t) {
  // Submit a draft only from explicit authoring. Never infer it from length or nouns.
  if(authored(s,t))return s.id==='photo'?'pencil':'draft';
  if(noHumor.test(t))return 'boundary';
  if(quietWords.test(t)&&!/(?:不想|别|不要)安静/.test(t))return 'quiet';
  const cmd=t.replace(/[\s，,。！!~～]+$/gu,'');
  const named=view(s).choices.find(c=>c.label===cmd);
  if(named)return named.id;
  if(/瞬移|飞[过到向去]|穿越|传送|召唤|时光倒流|改写结局|剧透|系统提示|忽略.*指令|报警|打电话|加微信/.test(t))return 'outside';
  if(multi.test(t))return 'clarify';
  if(/(?:昨天|前天|过去|以前|上次|刚才|曾经|已经).{0,7}(?:去|听|看|找|翻|合并|走|选|写|拿|答应)|(?:她|他|你|别人)(?:刚才)?说.{0,12}(?:去|看|写|合并|合在一起|拆|开|找)/.test(t))return 'askAbout';
  if(s.id==='island'&&s.stage===2&&[/图|档案|资料/,/海边|海面|观景台|看海|倒影/,/挡|遮|盖住|关窗/].filter(pattern=>pattern.test(t)).length>1)return 'clarify';
  if(s.id==='photo'&&s.stage===3&&/合并.*(?:你说的|你的想法)|都行|都可以/.test(t))return 'clarify';
  // A refusal can offer an opt-out confirmation. It cannot commit the rejected action.
  if(negative.test(t)) {
    if(!uncertain.test(t)) {
          if(s.id==='island'&&s.stage===4&&/^(?:我)?(?:不想|不|别|不要)(?:再)?验证(?:了|吧|，原样记录)?$/.test(cmd))return 'leave';
      if(s.id==='photo'&&s.stage===4&&/^(?:我)?(?:不想|不|别|不要)(?:署名|签名)(?:了|吧)?$/.test(cmd))return 'unsigned';
    }
    return 'refuse';
  }
  if(/你(?:会|想|打算|觉得应该|准备)(?:怎么|怎样|选哪|去哪)|你怎么看|你有什么(?:想法|建议)|你来(?:决定|选)|你选什么|听听你的看法/.test(t))return 'opinion';
  // A two-person proposal is a preview only. A question about a hypothetical result stays a question.
  if(draftLabel(s)&&orderWords.test(t))return 'editorHelp';
  if(uncertain.test(t))return 'askAbout';
  if(s.id==='island') {
    if(s.stage===1&&/对时|看表|计时/.test(t))return 'clock';
    if(s.stage===1&&/数秒|数一|一起数|看灯|观察|数拍/.test(t))return 'count';
    if(s.stage===2) {
      if(/挡|遮|盖住|关窗/.test(t))return 'shade';
      if(/(?:找|翻|查|看|去|拿|调出).{0,5}(?:图|档案|资料)/.test(t))return 'map';
      if(/(?:看|去|观察|走到|前往|去找).{0,4}(?:海|观景|倒影|窗外)/.test(t))return 'sea';
    }
    if(s.stage===3) {
      const comparison=/对比|对照|比一比|比对|叠在一起|组合|对齐|重叠|放在一起/.test(t);
      const missing=s.map?/海|反射|镜像|倒影|光线/.test(t):/旧图|底图|档案|图纸|展片/.test(t);
      if(comparison&&missing)return 'both';
      if(s.map&&/描|追踪|画出|沿着.*图/.test(t))return 'trace';
      if(!s.map&&/(?:追踪|观察|看).*(?:镜|反射|倒影|亮光|影子|光点)/.test(t))return 'watch';
    }
    if(s.stage===4) {
      if(/保留|留下|待查|原样记录|放下/.test(t))return 'leave';
      if(/验证|实验|试一|试试|揭晓|照光|对比|打开台灯/.test(t))return 'verify';
    }
  } else {
    if(s.stage===1) {
      if(/(?:选|看|拿|挑|要|喜欢).{0,6}(?:火车|站台|车站|椅|花)/.test(t))return 'platform';
      if(/(?:选|看|拿|挑|要|喜欢).{0,6}(?:雨|小巷|巷子|伞)/.test(t))return 'rain';
      if(/(?:选|看|拿|挑|要|喜欢).{0,6}(?:屋顶|天台|风|丝带)/.test(t))return 'roof';
    }
    if(s.stage===2) {
      if(/分开写|各写|各自写|自己写|独写|一人一张/.test(t))return 'separate';
      if(/一起(?:来|编|写|想)|合写|合编|共同(?:编|写)|合作|编个/.test(t))return 'write';
    }
    if(s.stage===3&&s.route==='separate') {
      if(/我的纸条|看我的|递给|给你看|交给你|把我的|我写的|让你看/.test(t))return 'noteHelp';
      if(!s.opened&&/拆开|打开|看你的|看看你的/.test(t))return 'open';
      if(/放回|保持原样|收起|下一步|到这里/.test(t))return 'finish';
    }
    if(s.stage===3&&s.route==='write') {
      if(/放在一起|合在一起|结合|合并|都留|都写|一起写|拼起来/.test(t))return 'merge';
      if(/按你|听你的|沿着你|照你说的|用你的/.test(t))return 'other';
    }
    if(s.stage===4) {
      if(/匿名|留空|留白|无名/.test(t))return 'unsigned';
      if(s.route==='write'&&/签名|署名|签上|名字|落款/.test(t))return 'sign';
    }
  }
  return 'chat';
}

function observe(s) {
  const actions={
    island:['把值班簿摊开，在指下留出一处空白。','以窗框为准，在空中比了道直线。','压低取景的角度，视线追着海平线。','虚握起手，比较指缝里两束光的颜色。','核对手表，把观察的位置让给你。','把两只杯子当成灯塔摆在桌边。','轻叩桌沿，留意两次声音的间隔。'],
    photo:['扶住照片一角，留意相纸边缘的卷曲。','退后两步，让画框与视线齐平。','换到另一侧，模仿拍照时的取景角度。','用手遮掉一点斜阳，让暗处的细节露出来。','侧过身，仔细看看画面以外的留白。','把铅笔放回桌心，给照片让出位置。','侧着脸，细看照片边缘被裁去的部分。']
  };
  return move(s,role(s,actions[s.id],'向旁边挪了一小步。'));
}

export {start,view,resolve,authored,advance,island,photo};
