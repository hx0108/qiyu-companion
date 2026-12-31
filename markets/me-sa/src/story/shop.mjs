// Bilingual, server-owned graph. The move must stay hidden until the box is packed.
export function shopScene(s,{t,p}){
  const choices=[],facts=[],items=[]
  const option=(id,label,confirm)=>choices.push({id,label,confirm})
  const written=!!s.ending&&s.side==='notebook'
  const bell=t('Brass bell','الجرس النحاسي'),book=written?t('Notebook','الدفتر'):t('Blank notebook','الدفتر الفارغ')
  const ringing=s.side==='bell',sea=s.detail==='sea'
  const item=ringing?bell:book
  let stage,scene,line,hint,ending
  if(s.step>1){
    items.push(...(s.side?[item]:[bell,book]))
    facts.push(t('One space in the box','مكان واحد في الصندوق'))
  }
  if(s.explore==='ring')facts.push(t('Three chimes','ثلاث رنّات'))
  if(written)facts.push(t('The first line is on the page.','السطر الأول مكتوب على الصفحة.'))
  else if(s.explore==='imagine')facts.push(t('An imagined first line. The page is still blank.','سطر أول في الخيال. الصفحة ما زالت فارغة.'))
  if(s.side)facts.push(t('Packed · ','داخل الصندوق · ')+item)
  if(s.detail)facts.push(sea?t('First stop · Seaside','المحطة الأولى · شاطئ البحر'):t('First stop · Palm trees','المحطة الأولى · تحت النخيل'))
  if(s.step===1){
    stage=t('Ten minutes to closing','عشر دقائق قبل الإغلاق')
    scene=t('The doorbell rings in an empty street. Only one shelf still holds any books.','يرنّ جرس الباب والشارع خالٍ. لم يبقَ سوى رفّ واحد عليه كتب.')
    line=p('I know that sound. I always look up from my book.','أعرف هذا الصوت. دائمًا أرفع رأسي عن الكتاب حين أسمعه.',
      'I can almost draw the sound curling around that shelf.','أكاد أرسم الصوت وهو يلتفّ حول الرفّ.',
      'I heard the bell, but I didn’t hear footsteps.','سمعت الجرس ولم أسمع وقع خطوات.')
    option('look_bell',t('Follow the sound','تتبّع صوت الجرس'))
    option('look_notebook',t('Look along the shelf','تفقّد الرفّ'))
    hint=t('The door and the last shelf are both close by.','الباب والرفّ الأخير كلاهما قريب.')
  }else if(s.step===2){
    stage=t('One space left','مكان واحد')
    scene=(s.look==='look_bell'?t('A brass bell hangs by the door. A blank notebook lies on the counter.','عند الباب جرس نحاسي، وعلى الطاولة دفتر فارغ.'):
      t('A blank notebook lies beside the shelf. Above it hangs the brass doorbell.','بجوار الرفّ دفتر فارغ. وفوقه جرس الباب النحاسي.'))+
      t(' Only one will fit in the box.',' لا يتّسع الصندوق إلا لأحدهما.')
    line=p('That bell used to be the first hello of the day.','كان الجرس أول تحيّة في يومي.',
      'An empty page looks like a whole sky to me.','تبدو لي الصفحة الفارغة سماءً بأكملها.',
      'I’m curious how long the sound lasts after one tap.','يهمّني كم تدوم الرنّة بعد لمسة واحدة.')
    hint=t('We can hear the bell or imagine a first line. Neither will pack the box.','يمكننا سماع الجرس أو تخيّل سطر أول. لن نضع شيئًا في الصندوق بعد.')
    option('ring',t('Ring the bell','تجربة الجرس'))
    option('imagine',t('Imagine a first line','تخيّل السطر الأول'))
  }else if(s.step===3){
    stage=t('What goes in the box?','ماذا نضع في الصندوق؟')
    scene=s.explore==='ring'?t('Three clear chimes. The notebook is still blank, the box still empty.','ثلاث رنّات واضحة. الدفتر فارغ والصندوق خالٍ.'):
      t('A first line comes to mind. No ink touches the page. The box is empty.','يخطر سطر أول على البال. لم يمسّ الحبر الصفحة، والصندوق خالٍ.')
    line=p('I lean toward the bell. It brings the whole shop back.','أميل إلى الجرس. تعود المكتبة كلّها مع صوته.',
      'I can already picture the cover of that notebook.','أتخيّل شكل غلاف الدفتر من الآن.',
      'One carries a sound, the other has room for words.','واحد يحمل صوتًا، والآخر يتّسع للكلمات.')
    hint=t('The other item stays in the shop.','يبقى الغرض الآخر في المكتبة.')
    option('bell',t('Pack the bell','وضع الجرس في الصندوق'),t('Pack only the bell and leave the notebook here?','نضع الجرس وحده في الصندوق ونترك الدفتر هنا؟'))
    option('notebook',t('Pack the notebook','وضع الدفتر في الصندوق'),t('Pack only the notebook and leave the bell here?','نضع الدفتر وحده في الصندوق ونترك الجرس هنا؟'))
  }else if(s.step===4){
    stage=t('A letter under the box','رسالة تحت الصندوق')
    scene=t('The letter says the bookshop moves into a mobile book van tomorrow. Its first stop is still open.','تقول الرسالة إن المكتبة ستنتقل غدًا إلى عربة كتب متنقّلة. لم تُحدَّد محطتها الأولى بعد.')
    line=p('I like the idea of books coming to their readers.','تعجبني فكرة أن تصل الكتب إلى قرّائها.',
      'I picture a row of books on wheels.','أتخيّل صفًا من الكتب على عجلات.',
      'The first stop is open. The box has no destination yet.','المحطة الأولى مفتوحة. ولم نحدّد وجهة الصندوق بعد.')
    hint=t('Picking a stop does not send the box there.','تحديد المحطة لا يعني أن الصندوق سيذهب إليها.')
    option('sea',t('By the sea','عند البحر'))
    option('palms',t('Under the palms','تحت النخيل'))
  }else if(!s.ending){
    stage=t('Where does the box belong?','أين نترك الصندوق؟')
    scene=t('The first stop is on the route. The packed box rests by the door.','تحدّدت المحطة الأولى. الصندوق بجوار الباب.')
    line=p('The next owner might love something of this place.','ربما يُسعد صاحب المكتبة الجديد شيء من هذا المكان.',
      'I can see two endings to this drawing.','أرى نهايتين لهذه الرسمة.',
      'We know the first stop. The box is a separate decision.','عرفنا المحطة الأولى. ويبقى قرار الصندوق منفصلًا.')
    hint=t('Both endings keep the item you packed.','في كلتا النهايتين يبقى الغرض الذي وضعناه في الصندوق.')
    option('van',t('Take it on the book van','أخذ الصندوق إلى العربة'),t('Send the box with the van and finish this path?','نرسل الصندوق مع العربة ونختم هذا المسار؟'))
    option('shop',t('Leave it for the next owner','تركه لصاحب المكتبة الجديد'),t('Keep the box here for the next owner and finish this path?','نترك الصندوق هنا لصاحب المكتبة الجديد ونختم المسار؟'))
  }else{
    const van=s.ending==='van'
    ending=stage=van?t('Books on wheels','كتب على عجلات'):t('A door left open','باب يبقى مفتوحًا')
    if(van){
      scene=ringing?(sea?t('Three chimes rise above the waves. The first readers follow them to the van.','ترتفع ثلاث رنّات فوق صوت الموج. يتبعها أوّل القرّاء إلى العربة.'):
        t('Three chimes slip through the palm leaves. The first readers follow them to the van.','تنساب ثلاث رنّات بين سعف النخيل. يتبعها أوّل القرّاء إلى العربة.')):
        (sea?t('By the sea, the first readers write “Tidepool” on the first page.','عند البحر، يكتب أوّل القرّاء «بركة المدّ» على الصفحة الأولى.'):
        t('Under the palms, the first readers write “Palm Shade” on the first page.','تحت النخيل، يكتب أوّل القرّاء «ظلّ النخيل» على الصفحة الأولى.'))
    }else scene=ringing?t('The bell rings three times on the shop door. Two people at the corner stop to listen again.','يرنّ الجرس ثلاث مرّات على باب المكتبة. يتوقّف شخصان عند الزاوية ليسمعاه من جديد.'):
      t('The notebook stays with the new owner. Its first line asks, “What would you like to keep here?”','يبقى الدفتر مع صاحب المكتبة الجديد. يسأل السطر الأول «ما الذي تودّ أن يبقى هنا؟»')
    line=ringing?p('I can hear the whole shop in those three notes.','أسمع في هذه الرنّات الثلاث صوت المكتبة كلّها.',
      'I would draw three small arcs for that sound.','سأرسم لذلك الصوت ثلاثة أقواس صغيرة.',
      'Three notes were enough to make people stop and listen.','ثلاث رنّات كانت كافية ليلتفت الناس إلى الصوت.'):
      p('I love the thought of someone reading that first line.','يسعدني أن أتخيّل من سيقرأ ذلك السطر الأول.',
      'I picture the letters settling onto the white page.','أتخيّل الحروف تستقرّ على بياض الصفحة.',
      'One line has changed what that empty page can do.','غيّر سطر واحد ما يمكن أن تفعله الصفحة الفارغة.')
    hint=''
  }
  return {stage,scene,line,choices,facts,items,hint,ending,recap:scene}
}
