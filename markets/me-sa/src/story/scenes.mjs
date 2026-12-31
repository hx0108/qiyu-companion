// Fixed bilingual scenes adapted from the project’s offline star-map script.
// This file contains no user data or transport. Choices only describe visible actions.
import {shopScene} from './shop.mjs'
export const roles = Object.freeze(['leen','sama','nada'])
export const aliasNames = Object.freeze(['Raindrop','قطرة','Firefly','يراعة','Whisper','همسة'])

export function voice(lang, persona) {
  const t=(en,ar)=>lang==='ar'?ar:en;
  const i=Math.max(0,roles.indexOf(persona))*2;
  const p=(...pairs)=>t(pairs[i],pairs[i+1]);
  return {t,p};
}

export function scene(s,lang,persona) {
  const {t,p}=voice(lang,persona)
  if(s.story==='shop')return shopScene(s,{t,p})
  const folded=s.explore==='fold', front=s.side==='front'
  const cinema=t('Blue Window','النافذة الزرقاء')
  const choices=[], facts=[]
  const option=(id,label,confirm)=>choices.push({id,label,confirm})
  let stage, scene, line, recap, ending='', hint
  const clue=folded?cinema:t('Light instructions','تعليمات الإضاءة');
  if(s.step>1) facts.push(t('Two-sided sheet','ورقة بوجهين'));
  if(s.explore) facts.push(clue);
  if(s.side) facts.push(front?t('Roof · Row C · Seat 7','السطح · الصف ج · المقعد ٧'):t('Unfinished letter','رسالة غير مكتملة'));
  if(s.step===1) {
    stage=t('Between the pages','بين الصفحات');
    scene=t('A sheet slips out of an old star atlas. The binding skips from page 42 to 44. The desk lamp is off.',
      'تنساب ورقة من أطلس نجوم قديم. بعد الصفحة ٤٢ تأتي ٤٤، ومصباح الطاولة مطفأ.');
    line=p('Someone left a bookmark exactly where a page is missing. Shall we take a closer look?','هناك علامة عند الصفحة المفقودة بالضبط. هل نلقي نظرة؟',
      'That little star looks hand-drawn. I wonder what’s on the other side.','تبدو النجمة مرسومة باليد. ماذا على الوجه الآخر؟',
      'Page 43 is missing. There’s a star on this loose sheet. Could this be it?','الصفحة ٤٣ مفقودة. وعلى الورقة نجمة. هل هي الصفحة الناقصة؟');
    option('inspectStar',t('Inspect the star','تفحّص النجمة'));
    option('inspectEnvelope',t('Turn the sheet over','قلب الورقة'));
    hint=t('I’ll tilt the sheet, just enough to see its edge.','سأميل الورقة قليلًا حتى نرى طرفها.');
  } else if(s.step===2) {
    stage=t('Last light','آخر خيط من الضوء');
    scene=s.look==='inspectStar'?t('Two notches flank the star. On the back, an envelope is drawn in pencil. A note runs along the spine.',
      'على جانبي النجمة شقّان، وعلى الظهر رسم ظرف بقلم رصاص. ثمة ملاحظة على كعب الكتاب.'):
      t('The back bears a tiny envelope. Its outline nearly touches two notches in the paper. A note runs along the spine.',
        'على الظهر ظرف صغير يكاد طرفاه يلامسان شقّين في الورقة. ثمة ملاحظة على كعب الكتاب.');
    line=p('I know this handwriting from the little slip inside the cover. We have daylight for one thing.','هذا الخط نفسه على قصاصة داخل الغلاف. الضوء يكفينا لشيء واحد فقط.',
      'Those corners look like puzzle pieces. One last patch of light, one little experiment.','الزاويتان كأنهما قطعتان من أحجية. بقي لنا ضوء يكفي لتجربة واحدة.',
      'The cuts line up. We can test the fold or use the last daylight to read the note.','الشقّان متقابلان. يمكننا تجربة الطيّ أو قراءة الملاحظة قبل أن يختفي الضوء.');
    option('fold',t('Align the corners','مطابقة الزاويتين'),
      t('Use the last daylight to fold the corners together? The note will be too dark to read.','نستخدم آخر ضوء لطيّ الزاويتين معًا؟ بعدها لن نتمكن من قراءة الملاحظة.'));
    option('note',t('Read the note','قراءة الملاحظة'),
      t('Read the note while there’s light? You won’t be able to try the fold in this playthrough.','نقرأ الملاحظة في الضوء الباقي؟ لن نتمكن من تجربة الطيّ في هذه الجولة.'));
    hint=t('The cuts are identical. A fold might bring the two halves of a word together.','الشقّان متطابقان. ربما تجمع طيّة واحدة نصفي كلمة.');
  } else if(s.step===3) {
    stage=t('One exposure','فرصة واحدة');
    scene=folded?t('The folded corners spell “Blue Window.” Beneath them, a warning says the lamp will reveal one side and erase the other.',
      'تلتقي الزاويتان فتظهر عبارة «النافذة الزرقاء». تحتهما تحذير يقول إن المصباح سيكشف وجهًا ويمحو الآخر.'):
      t('The note reads, “Light the star for a map, or the envelope for a letter.” The other side will fade. The window is dark now.',
      'تقول الملاحظة «أضيئوا النجمة للخريطة أو الظرف للرسالة». سيختفي الوجه الآخر. أظلمت النافذة الآن.');
    line=p('A place someone wanted to share, or words they left behind. We can sit with that for a moment.','مكان أراد أحدهم أن نعرفه، أو كلمات تركها لنا. يمكننا التمهّل.',
      'I’ve got my hand over the switch. The star or the little envelope?','يدي عند المفتاح. نختار النجمة أو الظرف الصغير؟',
      'The lamp is still off. The star gives us a location. The envelope gives us a message.','المصباح ما زال مطفأ. النجمة تدلّنا على مكان، والظرف على رسالة.');
    option('front',t('Reveal the map','إظهار الخريطة'),t('Light the star side? The letter on the back will disappear.','نضيء وجه النجمة؟ ستختفي الرسالة على الظهر.'));
    option('back',t('Reveal the letter','إظهار الرسالة'),t('Light the envelope side? The map on the front will disappear.','نضيء وجه الظرف؟ ستختفي الخريطة على الوجه الآخر.'));
    hint=t('The choice can wait. The lamp stays off until you decide.','لا داعي للعجلة. سيبقى المصباح مطفأ إلى أن نختار.');
    recap=folded?t('We found the name Blue Window. The lamp is still off.','وجدنا اسم النافذة الزرقاء. المصباح ما زال مطفأ.'):t('We read the instructions. Neither side has been revealed.','قرأنا التعليمات. لم نكشف أيّ وجه بعد.');
  } else if(s.step===4 && front) {
    stage=t('Row C, seat 7','الصف ج، المقعد ٧');
    scene=t('A seating chart appears. A star marks seat C7 in an old rooftop cinema. Under that seat are two film reels.',
      'تظهر خريطة مقاعد سينما قديمة على السطح. نجمة تشير إلى المقعد ٧ في الصف ج، وتحته بكرتا فيلم.');
    line=p('The labels say “Our Sky” and “The City at Dawn.” Which one feels like tonight?','على البكرتين «سماؤنا» و«المدينة عند الفجر». أيّهما يناسب ليلتنا؟',
      'Look at the film strips! One has a comet, the other a sleepy bus.','يا للعجب! في بكرة مذنّب، وفي الثانية حافلة ناعسة.',
      'One reel follows a comet. The other captures the first bus of the day. What shall we watch?','بكرة تتبّع مذنّبًا، والثانية تصوّر أول حافلة في الصباح. ماذا نشاهد؟');
    option('sky',t('Choose the comet film','اختيار فيلم المذنّب'));
    option('city',t('Choose the city film','اختيار فيلم المدينة'));
    hint=t('We can pick a reel now and decide what to do with it afterwards.','نقدر نختار بكرة الآن ونقرر بعدها ماذا نفعل بها.');
  } else if(s.step===4) {
    stage=t('To the next reader','إلى القارئ التالي');
    scene=t('A letter emerges, “To whoever finds this page, leave one thing worth looking for…” A blank line follows.',
      'تظهر رسالة «إلى من يجد هذه الصفحة، اترك شيئًا يستحقّ البحث عنه…» وتحتها سطر فارغ.');
    line=p('I’ll stop at the blank line. What would you like the next reader to find?','سأتوقف عند السطر الفارغ. ماذا نترك لمن يقرأ بعدنا؟',
      'I could draw a little moon in the margin. A wish or a question beside it?','يمكنني رسم هلال صغير على الهامش. نكتب بجانبه أمنية أو سؤالًا؟',
      'The writer left us space for a single thought. A wish might comfort someone. A question might send them looking.','ترك الكاتب مكانًا لفكرة واحدة. قد تمنح الأمنية بعض الطمأنينة، وقد يفتح السؤال باب البحث.');
    option('wish',t('Write a wish','كتابة أمنية'));
    option('question',t('Leave a question','ترك سؤال'));
    hint=t('The writer left the last line for us. We can be brief.','ترك الكاتب السطر الأخير لنا. تكفي كلمات قليلة.');
  } else if(s.step===5) {
    const reel=s.detail==='sky'?t('Our Sky','سماؤنا'):t('The City at Dawn','المدينة عند الفجر');
    const phrase=s.detail==='wish'?t('May the next sky surprise you.','عسى أن تُفاجئك السماء في المرة المقبلة.'):t('Which star would you name first?','أيّ نجمة تستحق اسمًا أولًا؟');
    facts.push(front?reel:phrase);
    stage=t('The last page','الصفحة الأخيرة');
    scene=front?t('Two chairs face the blank screen. “'+reel+'” is ready on the projector.','كرسيّان أمام الشاشة البيضاء. فيلم «'+reel+'» جاهز للعرض.'):
      t('In the space beneath the letter, the last line now reads, “'+phrase+'”','في المساحة أسفل الرسالة أصبح السطر الأخير يقول «'+phrase+'»');
    line=p('I’d love for someone else to stumble on this, the way we did.','أتمنى أن يعثر أحد على هذا بالمصادفة، مثلنا.',
      'This feels like the last frame. What should it look like?','أحسّ أنها اللقطة الأخيرة. كيف نختمها؟',
      'We’ve followed the clue as far as it goes. We can decide how the story ends.','تتبّعنا الدليل حتى آخره. الآن يمكننا اختيار النهاية.');
    if(front) option('screening',t('Start the screening','بدء العرض'),t('Show “'+reel+'” tonight and end this path?','نعرض «'+reel+'» الليلة ونختم هذا المسار؟'));
    else option('letter',t('Tuck the letter away','إعادة الرسالة إلى الكتاب'),t('Leave the reply for the next reader and end this path?','نترك الردّ للقارئ التالي ونختم هذا المسار؟'));
    if(folded) option('poster',t('Draw the Blue Window poster','رسم ملصق النافذة الزرقاء'),t('Use the name from the fold to make a poster without an address? This ends this path.','هل نستخدم الاسم الذي وجدناه في الطيّة لرسم ملصق بلا عنوان؟ هنا ينتهي هذا المسار.'));
    hint=folded?t('The name we found in the fold is enough to make a poster.','الاسم الذي وجدناه في الطيّة يكفي لرسم الملصق.'):t('There’s one ending here. Another path starts before the lamp comes on.','أمامنا نهاية واحدة هنا. يبدأ المسار الآخر قبل إضاءة المصباح.');
    if(s.ending==='screening'){
      ending=t('One night only','ليلة واحدة فقط');
      scene=s.detail==='sky'?t('A comet crosses the screen. Beyond the two chairs, the city lights look like another sky.','يعبر مذنّب الشاشة. خلف الكرسيّين تبدو أضواء المدينة كسماء أخرى.'):
        t('The first bus rolls across the screen. Below the two chairs, a bus in the real street follows its path.','تمرّ أول حافلة على الشاشة. وفي الشارع أسفل الكرسيّين تتبعها حافلة أخرى.');
      recap=t('You chose the map and brought “'+reel+'” back to the rooftop.','اخترت الخريطة، فعاد فيلم «'+reel+'» إلى السطح.');
    } else if(s.ending==='letter'){
      ending=t('For the next reader','للقارئ التالي');
      scene=t('“'+phrase+'” A corner of the letter peeks out from the empty space between pages 42 and 44.','«'+phrase+'» يطلّ طرف الرسالة من الفراغ بين الصفحتين ٤٢ و٤٤.');
      recap=t('You chose the envelope. The next reader will find your last line.','اخترت الظرف. سيجد القارئ التالي سطرك الأخير.');
    } else if(s.ending==='poster'){
      ending=t('The Blue Window poster','ملصق النافذة الزرقاء');
      scene=t('No address. Just the words “Blue Window” and two folded corners opening like shutters.','لا عنوان على الملصق. فقط «النافذة الزرقاء» وزاويتان مطويّتان تنفتحان كمصراعي نافذة.');
      recap=t('You aligned the corners before sunset. That’s how the poster got its name.','التقت الزاويتان قبل الغروب. هكذا وجد الملصق اسمه.');
    }
  }
  if(ending) {
    stage=t('The end','النهاية');
    choices.length=0;
    hint='';
    if(s.ending==='screening')line=p(
      'I love this part. The projector stops, but we both stay in our seats.','أحبّ هذه اللحظة. يتوقّف العرض ونبقى في مقعدينا.',
      'I’ll sketch our two chairs under the last frame.','سأرسم كرسيّينا تحت آخر لقطة.',
      'Row C, seat seven. The map really did lead to a cinema in the sky.','الصف ج، المقعد السابع. قادتنا الخريطة فعلًا إلى سينما في السماء.');
    if(s.ending==='letter')line=p(
      'I’ll leave the corner showing. I’d want to find a letter like ours.','سأترك طرفها ظاهرًا. كم أتمنّى أن أجد رسالة مثل رسالتنا.',
      'That little triangle of paper looks like a sail between the pages.','مثلّث الورق الصغير يبدو كشراع بين الصفحات.',
      'Forty-two, then forty-four. Now I know what belongs between them.','اثنتان وأربعون، ثم أربع وأربعون. الآن عرفت ما يملأ الفراغ بين الصفحتين.');
    if(s.ending==='poster')line=p(
      'I’d put this poster by the atlas. It might catch the next reader’s eye.','سأعلّق الملصق بجانب الأطلس. قد يلفت نظر القارئ التالي.',
      'Two folds for shutters. I’ll leave the middle blue.','طيّتان لمصراعَي النافذة. سأترك الوسط أزرق.',
      'We had just two corners to start with. They gave our poster a name.','بدأنا بزاويتين فقط، ومنهما جاء اسم الملصق.');
  } else if(s.noHumor && persona==='sama' && s.step===4 && front) {
    line=t('Two reels. I can see a comet in one and a bus in the other.', 'بكرتان. أرى مذنبًا في إحداهما وحافلة في الأخرى.')
  }
  if (s.noQuestions && /[?؟]/.test(line)) {
    line=p('I can stay here with this page a little longer.','يمكنني البقاء مع هذه الصفحة قليلًا.',
      'I’ll leave some space around that little drawing.','سأترك مساحة حول الرسم الصغير.',
      'We can keep the clues in view and take our time.','يمكننا التأمل في الأدلة على مهل.')
  }
  return {stage,scene,line,choices,facts,ending,recap:recap||scene,hint}
}
