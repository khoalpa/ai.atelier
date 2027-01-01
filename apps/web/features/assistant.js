/* Creative assistant: turns a typed request into Studio settings. It fills
   forms only; the person still reviews them and starts every job. The
   conversation lives in this tab and is gone after a reload. */
(function(global){
  'use strict';
  const $=id=>document.getElementById(id),app=()=>global.AtelierApp;
  const NAMES={inpaint:'Xóa vật thể',outpaint:'Mở rộng ảnh',enhance:'Cải thiện ảnh',makeup:'Trang điểm',character:'Khuôn mặt & hướng nhìn',body:'Tư thế & cơ thể',tryon:'Thay trang phục',chroma:'Tạo ảnh mới'};
  const NEXT={
    inpaint:'Bấm “Tìm đối tượng”, chọn đúng vật thể rồi bấm “Áp dụng vùng đã chọn”. Kiểm tra vùng đỏ trước khi tạo ảnh.',
    outpaint:'Kiểm tra khung mới rồi bấm tạo ảnh.',
    enhance:'Xem thử một vùng rồi áp dụng.',
    makeup:'Nhận diện khuôn mặt, kiểm tra màu và độ đậm rồi xem thử.',
    character:'Nhận diện khuôn mặt, kiểm tra thay đổi rồi xem thử.',
    body:'Nhận diện người, kiểm tra vùng tác động rồi xem thử.',
    tryon:'Chọn vùng cần thay hoặc bật tạo vùng tự động, rồi bấm tạo ảnh.',
    chroma:'Kiểm tra mô tả rồi bấm tạo ảnh.',
  };
  const nextStep=({tool,args})=>tool==='enhance'&&!['light','ai2x'].includes(args.method)?'Tô vùng cần sửa trên ảnh, xem thử rồi áp dụng.':NEXT[tool];
  const SKIPPED={
    delete:'Trợ lý không xóa ảnh hoặc dữ liệu. Bạn có thể ẩn ảnh trong Thư viện.',
    system:'Trợ lý không đổi cài đặt, model hoặc prompt hệ thống. Mở trang Cài đặt, Model hoặc Prompt để chỉnh.',
    background:'Studio chưa có công cụ tách hoặc đổi nền.',
    manual:'Cắt, xoay, chỉnh sáng và thêm chữ nằm trong Chỉnh thủ công. Mở ảnh từ Thư viện để dùng.',
    unsupported:'Trợ lý chưa làm được việc này.',
    unclear:'Chưa rõ bạn muốn làm gì với ảnh. Thử viết cụ thể hơn, hoặc chọn một ví dụ:',
    choose:'Bạn muốn ảnh đẹp hơn theo hướng nào?',
  };
  const CHOICES={
    choose:['Làm nét ảnh','Phóng to ảnh 2x','Làm mịn da nhẹ'],
    unclear:['Xóa cái ghế bên trái','Mở rộng ảnh sang 16:9','Cho cô ấy mỉm cười','Tìm ảnh yêu thích'],
  };
  const FILTERS={all:'Tất cả',recent:'Gần đây',favorite:'Yêu thích',approved:'Đã duyệt','needs-work':'Cần sửa',rejected:'Bị loại','pending-review':'Chờ duyệt',reference:'Tham chiếu',result:'Kết quả'};
  let checkName='',controller=null,watcher=null,log,cards=[];

  function node(tag,props={},...children){
    const {dataset,...rest}=props,element=Object.assign(document.createElement(tag),rest);
    if(dataset)Object.assign(element.dataset,dataset);
    element.append(...children.filter(child=>child!==null&&child!==undefined&&child!==''));
    return element;
  }
  const button=(text,onclick,className='')=>node('button',{type:'button',textContent:text,onclick,className});
  const jobRunning=()=>Boolean(app().activeJobId&&!['completed','failed','cancelled','restart-required'].includes(app().activityState?.status));
  const shown=control=>control?.tagName==='SELECT'?control.selectedOptions[0]?.textContent.trim()||'':control?.type==='checkbox'?(control.checked?'Bật':'Tắt'):control?.value||'';
  const optionText=(control,value)=>[...control.options].find(option=>option.value===String(value))?.textContent.trim();

  /* One row per control: what it holds now, what will replace it, how. */
  function field(label,id,value){
    const control=$(id);
    if(!control||(control.tagName==='SELECT'&&optionText(control,value)===undefined))return null;
    return {label,current:()=>shown(control),proposed:control.tagName==='SELECT'?optionText(control,value):String(value),set(){
      control.value=String(value);
      control.dispatchEvent(new Event('input',{bubbles:true}));control.dispatchEvent(new Event('change',{bubbles:true}));
    }};
  }
  const press=(label,selector,proposed)=>({label,current:()=>document.querySelector(selector.replace(/=.*\]/,']')+'[aria-pressed="true"]')?.textContent.trim()||'',proposed,set(){document.querySelector(selector)?.click();}});
  function customRatio(ratio){
    const image=app().sourceImage,[a,b]=ratio.split(':').map(Number);
    const size=()=>{const w=image.naturalWidth,h=image.naturalHeight;let width=Math.max(w,Math.ceil(h*a/b)),height=Math.max(h,Math.ceil(w*b/a));if(width===w&&height===h){width=Math.ceil(w*1.25);height=Math.ceil(width*b/a);}return {width,height,left:Math.floor((width-w)/2),top:Math.floor((height-h)/2)};};
    return {label:'Khung mới',current:()=>`${$('outpaintWidth').value} × ${$('outpaintHeight').value}`,proposed:`${ratio} · ${size().width} × ${size().height}`,set(){
      for(const [id,value] of Object.entries({outpaintWidth:size().width,outpaintHeight:size().height,outpaintLeft:size().left,outpaintTop:size().top}))$(id).value=value;
      $('outpaintWidth').dispatchEvent(new Event('input',{bubbles:true}));
    }};
  }
  const SIDE={left:' bên trái',right:' bên phải',all:''};
  const ROWS={
    inpaint({args}){
      const word=args.search||args.target,last=word.split(' ').at(-1);
      const preset=[...$('accessoryPreset').options].find(option=>(option.dataset.classes||'').split(',').map(x=>x.trim()).some(name=>name===word||name===last));
      const control=$('accessoryPreset'),kind=field('Loại vật thể','accessoryPreset',preset?.value||'custom'),same=control.value===(preset?.value||'custom');
      // Choosing a kind also replaces the removal text and the search words, so
      // it goes first, is skipped when nothing changes, and is shown otherwise.
      if(same)kind.set=()=>{};
      return [kind,same?null:{label:'Mô tả yêu cầu xóa',current:()=>$('inpaintPrompt').value,proposed:'Theo loại vật thể mới',set(){}},field('Cần tìm để xóa','yoloClasses',word+SIDE[args.side]),
        // Studio checks the result for these names and tries again when one is left.
        args.check||$('inpaintObjectLabel').value?{...field('Kiểm tra còn sót sau khi xóa','inpaintObjectLabel',args.check||''),proposed:args.check||'Để trống'}:null];
    },
    outpaint({args}){
      const shape=args.ratio?field('Khung mới','outpaintRatio',args.ratio)||customRatio(args.ratio):press('Hướng mở rộng',`[data-outpaint-direction="${args.direction}"]`,document.querySelector(`[data-outpaint-direction="${args.direction}"]`)?.textContent);
      return [shape,args.prompt?field('Nội dung phần mở rộng','outpaintPrompt',args.prompt):null];
    },
    enhance({args}){
      const smooth={light:20,balanced:35,strong:60}[args.level];
      return [field('Cách cải thiện','enhanceMethod',args.method),args.method==='skin-smooth'?field('Mức làm mịn (%)','skinSmooth',smooth):args.method==='removal-residue'?null:field('Mức độ','enhanceLevel',args.level)];
    },
    makeup:({args})=>[press('Nguồn phong cách','[data-makeup-source="description"]','Mô tả riêng'),field('Mô tả','makeupDescription',args.description)],
    character:({args})=>[press('Cách thiết lập','#characterTaskContent .character-source-tabs [data-character-source="description"]','Mô tả riêng'),field('Mô tả','characterDescription',args.description)],
    body({args}){
      const change=press('Loại thay đổi',`[data-body-change="${args.change}"]`,document.querySelector(`[data-body-change="${args.change}"]`)?.textContent);
      if(args.change==='pose')return [change,press('Nguồn tư thế','.body-source-tabs [data-character-source="description"]','Mô tả riêng'),field('Mô tả','characterDescription',args.description)];
      if(args.change==='anatomy')return [change,args.part?field('Bộ phận','anatomyBodyPart',args.part):null,field('Mục tiêu','anatomyIntent',args.intent)];
      // Interaction poses are listed only after that mode is chosen.
      return [change,args.pose?{label:'Tương tác',current:()=>shown($('characterPose')),proposed:{handshake:'Bắt tay',look_each_other:'Nhìn nhau',handover:'Trao đồ'}[args.pose],set:()=>field('','characterPose',args.pose)?.set()}:null];
    },
    tryon({args,fallback}){
      const navy=$('opaqueNavyInsert');
      return [field('Loại trang phục','garmentCategory',args.category),field('Cách thay trang phục','tryonInputMode','description'),
        navy?.checked?{label:'Thay lớp vải trong bằng xanh navy',current:()=>shown(navy),proposed:'Tắt',set(){navy.checked=false;navy.dispatchEvent(new Event('change',{bubbles:true}));}}:null,
        field('Mô tả trang phục','tryonDescription',args.prompt||fallback)];
    },
    chroma:({args,fallback})=>[field('Mô tả','chromaPrompt',args.prompt||fallback),args.aspect?field('Khung ảnh','chromaAspect',args.aspect):null,args.count?field('Số phương án','chromaCount',args.count):null],
  };
  const rowsFor=step=>ROWS[step.tool](step).filter(Boolean);
  const snapshot=rows=>JSON.stringify(rows.map(row=>row.current()));
  function warnings(step){
    const notes=[];
    if(step.untranslated)notes.push('Chưa dịch được mô tả sang tiếng Anh. Model ảnh có thể hiểu kém chính xác; hãy sửa mô tả trước khi chạy.');
    if(step.addedColours)notes.push(`Kiểm tra màu “${step.addedColours.join(', ')}” trong mô tả: câu của bạn không nhắc màu này.`);
    if(step.tool==='chroma'&&step.args.aspect&&optionText($('chromaAspect'),step.args.aspect)===undefined)notes.push(`Chưa có khung ${step.args.aspect} cho ảnh mới. Khung hiện tại được giữ nguyên.`);
    if(step.tool==='body'&&step.args.change==='anatomy'&&!step.args.part)notes.push('Chưa rõ bên trái hay bên phải. Chọn bộ phận trong bảng Thiết lập.');
    if(step.tool==='body'&&step.args.change==='interaction'&&!step.args.pose)notes.push('Chọn kiểu tương tác trong bảng Thiết lập.');
    return notes;
  }

  const currentImage=()=>app().current?.id||'';
  const chosenResult=()=>app().studioSelectedResult||'';
  // A later step starts from the picture chosen in the step before it.
  function unlocked(card){
    const before=card.previous;
    if(!before||before.skipped)return !before||unlocked(before);
    if(!before.applied)return false;
    return currentImage()!==before.applied.image||Boolean(chosenResult()&&chosenResult()!==before.applied.result);
  }
  // A filled step is finished once a result made from its picture is chosen.
  const finished=card=>Boolean(card.applied&&currentImage()===card.applied.image&&chosenResult()&&chosenResult()!==card.applied.result);
  function watch(){
    clearInterval(watcher);watcher=null;
    const held=()=>cards.some(card=>card.waiting||card.missing||(card.applied&&!card.done));
    if(!held())return;
    watcher=setInterval(()=>{
      for(const card of cards)if(!card.done&&finished(card)){card.done=true;draw(card);}
      for(const card of cards)if((card.waiting&&unlocked(card))||(card.missing&&app().sourceImage)){card.image=currentImage();draw(card);}
      if(!held()){clearInterval(watcher);watcher=null;}
    },1000);
  }

  function draw(card,note='',kind=''){
    const {step,element}=card,title=node('strong',{textContent:(card.total>1?`Bước ${card.index+1} · `:'')+NAMES[step.tool]});
    card.waiting=!card.applied&&!card.skipped&&!unlocked(card);card.missing=false;
    element.className='assistant-card'+(card.waiting?' is-waiting':card.applied?' is-applied':card.skipped?' is-skipped':'');
    const quote=node('p',{className:'assistant-quote',textContent:`“${step.text}”`});
    if(card.skipped)return element.replaceChildren(title,quote,node('small',{textContent:'Đã bỏ qua bước này.'}));
    if(card.waiting)return element.replaceChildren(title,quote,node('small',{textContent:'Chờ kết quả của bước trước: chọn một phương án rồi bấm “Xác nhận kết quả cuối”.'}),node('div',{className:'button-row'},button('Bỏ qua bước trước',()=>{card.previous.skipped=true;card.image=currentImage();draw(card.previous);draw(card);watch();})));
    if(card.done)return element.replaceChildren(title,quote,node('small',{className:'is-success',textContent:'Đã chọn kết quả.'}));
    if(card.applied)return element.replaceChildren(title,quote,node('small',{className:'is-success',textContent:'Đã điền thiết lập. Chưa tạo ảnh.'}),node('p',{textContent:nextStep(step)}),...(note?[node('small',{className:kind,textContent:note,role:'status'})]:[]),node('div',{className:'button-row'},button('Mở thiết lập',()=>{show(step.tool);})));
    const missing=card.missing=step.tool!=='chroma'&&!app().sourceImage;
    let table='';
    if(missing)note='Chọn ảnh nguồn trước khi điền thiết lập.';
    else{
      const rows=rowsFor(step);card.seen=snapshot(rows);
      table=node('dl',{className:'assistant-changes'},...rows.flatMap(row=>{const now=row.current(),same=now===row.proposed;return [node('dt',{textContent:row.label}),node('dd',{},...(now&&!same?[node('del',{textContent:now.length>90?now.slice(0,90)+'…':now}),' → ']:[]),node(same?'span':'ins',{textContent:row.proposed+(same?' (giữ nguyên)':'')}))];}));
    }
    element.replaceChildren(title,quote,...(table?[table]:[]),...warnings(step).map(text=>node('small',{className:'is-warning',textContent:text})),
      ...(note?[node('small',{className:kind||'is-warning',textContent:note,role:'status'})]:[]),
      node('div',{className:'button-row'},missing?button('Chọn ảnh',()=>$('sourceImageFile').click()):button('Điền vào Studio',()=>apply(card),'primary'),...(card.total>1?[button('Bỏ qua',()=>{card.skipped=true;draw(card);refreshNext(card);})]:[])));
  }
  function refreshNext(card){const next=cards.find(item=>item.previous===card);if(next&&!next.applied&&!next.skipped)draw(next);watch();}

  function show(tool){
    if(app().currentAppView!=='create')app().activateAppView('create');
    if(app().studioMode!==tool)app().setStudioMode(tool);
    const target=$({inpaint:'regionDetectButton',outpaint:'outpaintWidth',enhance:'enhanceMethodMain',makeup:'makeupDetect',character:'characterDetect',body:'characterChangeMain',tryon:'tryonDescription',chroma:'chromaPrompt'}[tool]);
    global.StudioWorkspace?.reveal(target);target?.scrollIntoView({block:'center'});
  }
  async function apply(card){
    if(card.busy)return;
    const {step}=card;
    if(jobRunning())return draw(card,'Đợi tác vụ đang chạy xong rồi điền thiết lập.');
    if(card.image!==currentImage()){card.image=currentImage();return draw(card,'Ảnh trong Studio đã đổi sau khi có đề xuất này. Kiểm tra lại rồi bấm Điền vào Studio để dùng cho ảnh hiện tại.');}
    if(card.seen!==snapshot(rowsFor(step)))return draw(card,'Thiết lập trong Studio vừa thay đổi. Kiểm tra lại rồi bấm Điền vào Studio.');
    card.busy=true;
    try{
      const from=card.previous&&!card.previous.skipped&&currentImage()===card.previous.applied?.image;
      if(from&&step.tool!=='chroma'){
        const image=currentImage();
        // Studio's own "continue" keeps the edit history; body shares the face entry.
        await app().continueFromSelectedResult(step.tool==='body'?'character':step.tool);
        if(currentImage()===image)throw Error('Chưa dùng được kết quả của bước trước. Xem thông báo trong Studio rồi thử lại.');
      }
      show(step.tool);
      if(step.tool==='body'&&step.args.change!=='anatomy'&&document.querySelector(`[data-body-change="${step.args.change}"]`)?.disabled)throw Error('Đổi tư thế toàn thân đang tắt trên máy này. Studio hiện chỉ sửa được từng bộ phận.');
      for(const row of rowsFor(step))row.set();
      if(step.tool==='inpaint'){checkName=step.args.check||'';$('searchPick').click();}
      app().refreshStudioReadiness();
      card.applied={image:currentImage(),result:chosenResult()};
      show(step.tool);
      let note='';
      const reader=$({makeup:'makeupReadDescription',character:'characterRead',body:step.args.change==='pose'?'characterRead':''}[step.tool]||'');
      // The makeup and pose screens turn the person's own words into settings.
      if(reader){if(reader.disabled)note='Bộ đọc mô tả chưa sẵn sàng. Chỉnh từng thiết lập trong bảng Thiết lập.';else{const summary=$(step.tool==='makeup'?'makeupSummary':'characterSummary');summary.textContent='';reader.click();note='Đang đọc mô tả thành thiết lập…';settle(card,reader,summary);}}
      draw(card,note);refreshNext(card);
    }catch(error){draw(card,error.message,'is-error');}
    finally{card.busy=false;}
  }
  // The pose reader may find a body change in a face request, or the reverse.
  // The summary was emptied first, so any text in it belongs to this reading.
  function settle(card,reader,summary){
    const started=Date.now(),tool=card.step.tool,timer=setInterval(()=>{
      if(reader.disabled&&Date.now()-started<95000)return;
      clearInterval(timer);
      const ok=summary.textContent;
      if(ok&&['character','body'].includes(tool)&&app().studioMode===tool){const face=$('characterMode').value==='face';if(face!==(tool==='character'))app().setStudioMode(face?'character':'body');}
      draw(card,ok?'Đã đọc mô tả: '+ok:'Chưa đọc được mô tả. Xem thông báo trong Studio.');
    },250);
  }

  function say(...children){const message=node('div',{className:'assistant-message'},...children);log.append(message);message.scrollIntoView({block:'end'});return message;}
  const paragraph=text=>node('p',{textContent:text});
  const chips=list=>node('div',{className:'assistant-choices'},...list.map(text=>button(text,()=>send(text))));
  async function read(url,signal){const response=await fetch(url,{cache:'no-store',signal}),data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Không tải được dữ liệu.');return data;}

  async function useImage(item){
    if(jobRunning())throw Error('Đợi tác vụ đang chạy xong rồi đổi ảnh.');
    app().activateAppView('create');
    if(['user','sample'].includes(item.sourceType)){
      const index=app().images.findIndex(image=>image.id===item.id);
      $('imageSelect').value=index<0?'':String(index);
      return app().loadImage(item);
    }
    // Results and references become a new source, as "continue editing" does.
    const response=await fetch(item.url);if(!response.ok)throw Error('Không đọc được ảnh này.');
    const blob=await response.blob(),type={'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[blob.type];
    if(!type)throw Error('Ảnh này có định dạng chưa được hỗ trợ.');
    await app().uploadSourceImage(new File([blob],`${item.name.replace(/\.[^.]+$/,'')}.${type}`,{type:blob.type}));
  }
  async function findImages({args},signal){
    const data=await read('/api/library-assets?'+new URLSearchParams({q:args.query,filter:args.filter,pageSize:'9'}),signal);
    const items=data.assets.filter(item=>item.url&&item.sourceType!=='project'),scope=[FILTERS[args.filter],args.query?`tên có “${args.query}”`:''].filter(Boolean).join(' · ');
    const status=node('small',{role:'status'});
    say(paragraph(data.total?`${data.total} mục trong Thư viện · ${scope}`:`Không có ảnh nào · ${scope}`),
      args.query?node('small',{textContent:'Thư viện tìm theo tên ảnh, tác vụ và album, không tìm theo nội dung trong ảnh.'}):'',
      items.length?node('div',{className:'assistant-images'},...items.map(item=>node('button',{type:'button',title:`Dùng ${item.name} trong Studio`,ariaLabel:`Dùng ${item.name} trong Studio`,onclick:()=>useImage(item).then(()=>{status.textContent=`Đã mở ${item.name} trong Studio.`;},error=>{status.textContent=error.message;})},node('img',{src:item.thumbnailUrl||item.url,alt:item.name,loading:'lazy'})))):'',
      status,node('div',{className:'button-row'},button('Mở Thư viện',()=>app().activateAppView('library'))));
  }
  async function jobErrors(signal){
    const failed=(await read('/api/jobs',signal)).jobs.filter(job=>job.status==='failed'),job=failed[0];
    if(!job)return say(paragraph('Không có tác vụ nào bị lỗi.'));
    const name=NAMES[{'text-to-image':'chroma','anatomy-inpaint':'body'}[job.taskType]||job.taskType]||'Tác vụ ảnh',time=new Date(job.updatedAt),reason=job.error||'Tác vụ không ghi lại nguyên nhân.';
    say(paragraph(`Tác vụ lỗi gần nhất: ${name}${Number.isNaN(time.getTime())?'':' · '+time.toLocaleString('vi-VN')}`),node('p',{className:'is-error',textContent:String(reason).slice(0,400)}),paragraph(global.StudioGuidance?.recovery(String(reason))||''),
      node('div',{className:'button-row'},button('Mở Hoạt động',()=>app().activateAppView('jobs'))));
  }
  function setBusy(value){
    $('assistantSend').hidden=value;$('assistantStop').hidden=!value;$('assistantInput').readOnly=value;$('assistantPanel').setAttribute('aria-busy',String(value));
  }
  async function send(text){
    text=text.trim();if(!text||controller)return;
    if(jobRunning()){say(paragraph('Đợi tác vụ ảnh đang chạy xong rồi gửi lại.'));return;}
    const current=new AbortController();controller=current;setBusy(true);
    log.querySelector('.assistant-welcome')?.remove();
    log.append(node('div',{className:'assistant-message is-user',textContent:text}));$('assistantInput').value='';
    const waiting=say(paragraph('Đang đọc yêu cầu…'));
    try{
      const response=await fetch('/api/assistant/plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({text}),signal:current.signal}),plan=await response.json();
      if(!response.ok||!plan.ok)throw Error(plan.error||'Chưa đọc được yêu cầu.');
      waiting.remove();
      if(plan.offline)say(node('p',{className:'is-warning',textContent:'Mô hình ngôn ngữ chưa trả lời, nên mô tả chưa được dịch sang tiếng Anh.'}));
      const edits=plan.steps.filter(step=>ROWS[step.tool]);
      if(edits.length){
        let previous=null;const made=edits.map((step,index)=>previous={step,index,total:edits.length,previous,image:currentImage(),element:node('article')});
        cards.push(...made);say(...made.map(card=>card.element));made.forEach(card=>draw(card));watch();
      }
      for(const step of plan.steps){if(step.tool==='find_images')await findImages(step,current.signal);if(step.tool==='job_errors')await jobErrors(current.signal);}
      for(const item of plan.skipped)say(plan.steps.length||plan.skipped.length>1?node('p',{className:'assistant-quote',textContent:`“${item.text}”`}):'',paragraph(SKIPPED[item.reason]||SKIPPED.unsupported),CHOICES[item.reason]?chips(CHOICES[item.reason]):'');
      if(plan.dropped.length)say(paragraph(`Mỗi lần trợ lý nhận tối đa 3 bước. Gửi phần còn lại sau: “${plan.dropped.join('; ')}”.`));
    }catch(error){waiting.remove();say(node('p',{className:error.name==='AbortError'?'':'is-error',textContent:error.name==='AbortError'?'Đã dừng.':error.message}));if(!$('assistantInput').value)$('assistantInput').value=text;}
    finally{controller=null;setBusy(false);log.scrollTop=log.scrollHeight;}
  }
  function welcome(){
    log.replaceChildren(node('div',{className:'assistant-message assistant-welcome'},paragraph('Viết điều bạn muốn làm với ảnh. Trợ lý chọn công cụ và điền thiết lập; bạn kiểm tra rồi tự bấm tạo ảnh.'),chips(['Xóa cái ghế bên trái rồi mở rộng ảnh sang 16:9','Trang điểm nhẹ tông đào, son hồng đất','Tìm ảnh đã duyệt'])));
  }
  function toggle(open){
    $('assistantPanel').hidden=!open;document.body.classList.toggle('assistant-open',open);$('assistantToggle').setAttribute('aria-expanded',String(open));
    try{localStorage.setItem('assistantOpen',open?'1':'');}catch{}
    if(open)$('assistantInput').focus();
  }
  global.addEventListener('atelier:ready',()=>{
    log=$('assistantLog');if(!log)return;
    welcome();
    // That name belongs to one removal; choosing another kind by hand drops it.
    $('accessoryPreset').addEventListener('change',()=>{if(checkName&&$('inpaintObjectLabel').value===checkName)$('inpaintObjectLabel').value='';checkName='';});
    $('assistantToggle').onclick=()=>toggle($('assistantPanel').hidden);$('assistantClose').onclick=()=>{toggle(false);$('assistantToggle').focus();};
    $('assistantClear').onclick=()=>{controller?.abort();cards=[];watch();welcome();};
    $('assistantStop').onclick=()=>controller?.abort();
    $('assistantForm').onsubmit=event=>{event.preventDefault();send($('assistantInput').value);};
    $('assistantInput').onkeydown=event=>{if(event.key==='Enter'&&!event.shiftKey&&!event.isComposing){event.preventDefault();send($('assistantInput').value);}};
    let open=false;try{open=localStorage.getItem('assistantOpen')==='1';}catch{}
    if(open)toggle(true);
  });
  global.CreativeAssistant={send,toggle};
})(window);
