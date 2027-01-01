(function(global){
  const catalog=global.ATELIER_PROMPTS;
  if(!catalog)throw new Error('Không thể tải thư viện prompt.');
  for(const [id,value] of Object.entries(catalog.ui)){const field=document.getElementById(id);if(field)field.value=value;}
  function applyPlaceholders(){for(const [id,value] of Object.entries(catalog.uiPlaceholders)){const field=document.getElementById(id);if(field)field.placeholder=value;}}
  applyPlaceholders();
  // Optional descriptions trigger planning or override reference-image inference.
  // Let the user opt in before populating these controls.
  const sampleIds=['garmentDescription','characterDescription','anatomyPrompt','makeupDescription'];
  function setupSamples(){
    for(const id of sampleIds){
      const input=document.getElementById(id);
      if(!input)continue;
      const existing=document.getElementById(id+'Sample');
      if(!catalog.uiSamples?.[id]){existing?.remove();continue;}
      if(existing)continue;
      const button=document.createElement('button');
      button.id=id+'Sample';button.type='button';button.textContent='Dùng mô tả mẫu';
      button.onclick=()=>{
        if(input.disabled||input.readOnly)return;
        if(input.value.trim()&&!global.confirm('Thay nội dung hiện tại bằng mô tả mẫu?'))return;
        input.value=catalog.uiSamples[id];
        input.dispatchEvent(new Event('input',{bubbles:true}));
        input.focus();
      };
      (input.closest('label')||input).after(button);
    }
  }
  setupSamples();
  async function save(body,url='/api/prompts'){
    const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const result=await response.json();if(!response.ok||!result.ok)throw new Error(result.error||'Không thể lưu prompt.');
    if(result.catalog){
      // Existing reset controls retain this array; update it in place on import.
      const defaults=catalog.defaults.library;
      defaults.splice(0,defaults.length,...result.catalog.defaults.library);
      result.catalog.defaults.library=defaults;
      for(const key of Object.keys(catalog))delete catalog[key];
      Object.assign(catalog,result.catalog);
      setupSamples();
    }
    return result;
  }
  global.AtelierPromptCatalog={
    setupSamples,
    applyPlaceholders,
    async saveLibrary(items){return (await save({action:'library',items,expectedLibrary:catalog.library})).catalog;},
    renderTransfer(root,onImported){
      const panel=document.createElement('section');panel.className='prompt-editor';
      panel.innerHTML='<div><p class="eyebrow">NHẬP / XUẤT</p><h2>Toàn bộ cấu hình prompt</h2></div><p>Bao gồm prompt, negative prompt, thành phần ghép, template, preset, chế độ xử lý, thư viện, hướng dẫn trợ lý AI và giá trị gốc để khôi phục.</p><label>Phạm vi<select data-transfer-scope><option value="system">Cấu hình prompt hệ thống</option><option value="libraries">Thư viện cá nhân</option><option value="all">Gói đầy đủ</option></select></label><p>Gói cấu hình không kèm ảnh hoặc model.</p><div class="button-row"><button type="button" data-export-prompts>Xuất toàn bộ JSON</button><button type="button" data-choose-prompts>Chọn tệp nhập</button><input type="file" data-import-file accept=".json,application/json" hidden></div><p data-import-summary hidden></p><p data-import-notice hidden>Nhập sẽ thay thế toàn bộ cấu hình đã lưu. Hệ thống tự sao lưu cấu hình hiện tại trước khi áp dụng.</p><div class="button-row" data-import-actions hidden><button type="button" class="primary" data-apply-import disabled>Áp dụng tệp nhập</button><button type="button" data-cancel-import>Hủy nhập</button></div><small data-transfer-status role="status" aria-live="polite"></small>';
      root.prepend(panel);
      const get=selector=>panel.querySelector(selector),file=get('[data-import-file]'),choose=get('[data-choose-prompts]'),exportButton=get('[data-export-prompts]'),apply=get('[data-apply-import]'),cancel=get('[data-cancel-import]'),summary=get('[data-import-summary]'),notice=get('[data-import-notice]'),actions=get('[data-import-actions]'),status=get('[data-transfer-status]');
      const scope=get('[data-transfer-scope]');let pending=null;
      const busy=value=>{scope.disabled=choose.disabled=exportButton.disabled=file.disabled=cancel.disabled=value;apply.disabled=value||!pending;};
      const clear=()=>{pending=null;file.value='';summary.hidden=notice.hidden=actions.hidden=true;apply.disabled=true;};
      choose.addEventListener('click',()=>file.click());
      cancel.addEventListener('click',()=>{clear();status.textContent='Đã hủy nhập. Cấu hình hiện tại được giữ nguyên.';});
      exportButton.addEventListener('click',async()=>{
        busy(true);status.textContent='Đang xuất toàn bộ cấu hình…';
        try{
          const response=await fetch((scope.value||'system')==='system'?'/api/prompts/export':'/api/catalog-package?scope='+encodeURIComponent(scope.value),{cache:'no-store'});
          if(!response.ok)throw new Error((await response.json()).error||'Không thể xuất prompt.');
          const url=URL.createObjectURL(await response.blob()),link=document.createElement('a');
          link.href=url;link.download=(scope.value||'system')==='system'?'ai-atelier-prompts.json':'ai-atelier-catalog-package.json';document.body.appendChild(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);
          status.textContent='Đã xuất phạm vi đã chọn ra tệp JSON.';
        }catch(error){status.textContent=error.message;}finally{busy(false);}
      });
      file.addEventListener('change',async()=>{
        const selected=file.files[0];clear();if(!selected)return;
        busy(true);status.textContent='Đang kiểm tra tệp nhập…';
        try{
          if(selected.size>4*1024*1024)throw new Error('Tệp nhập tối đa 4 MB; cấu hình hệ thống tối đa 2 MB.');
          let value;try{value=JSON.parse((await selected.text()).replace(/^\uFEFF/,''));}catch{throw new Error('Tệp không phải JSON hợp lệ.');}
          if(value?.format==='ai-atelier-catalog-package'){const result=await save({action:'preview',bundle:value},'/api/catalog-package');pending={bundle:value,revisions:result.revisions};summary.textContent=selected.name+' · '+result.documents.join(', ')+' · '+JSON.stringify(result.counts);summary.hidden=notice.hidden=actions.hidden=false;status.textContent='Gói hợp lệ. Chỉ các phần có trong gói sẽ được thay thế.';return;}
          const result=await save({action:'preview-import',catalog:value});
          pending={catalog:value,revision:result.revision};
          const s=result.summary;
          summary.textContent=`${selected.name} · ${s.library} prompt thư viện · ${s.components} thành phần · ${s.templates} template · ${s.presets} preset · ${s.processingModes} chế độ · ${s.tasks} tác vụ · ${s.promptAssist} hướng dẫn AI · ${s.ui} giá trị giao diện · ${s.uiPlaceholders} gợi ý ô nhập · ${s.runtimePresets} nhóm thông số · ${s.outfitTypes} loại đối tượng · ${s.encoderPolicies||0} cấu hình encoder · bản prompt ${s.qualityRevision||0}`;
          summary.hidden=notice.hidden=actions.hidden=false;status.textContent='Tệp hợp lệ. Sẵn sàng nhập toàn bộ cấu hình.';
        }catch(error){clear();status.textContent=error.message;}finally{busy(false);}
      });
      apply.addEventListener('click',async()=>{
        if(!pending)return;busy(true);status.textContent='Đang sao lưu và nhập cấu hình…';
        try{
          if(pending.bundle)await save({action:'import',bundle:pending.bundle,revisions:pending.revisions},'/api/catalog-package');else await save({action:'import',catalog:pending.catalog,expectedRevision:pending.revision});
          clear();onImported();
          if(typeof global.setMessage==='function')global.setMessage('Đã nhập toàn bộ cấu hình prompt. Bản trước đã được sao lưu.','success');
        }catch(error){status.textContent=error.message;}finally{busy(false);}
      });
    },
    template(key,vars){
      const text=catalog.templates[key];if(typeof text!=='string')throw new Error('Không tìm thấy mẫu prompt: '+key);
      return text.replace(/\{([a-zA-Z][a-zA-Z0-9_]*)\}/g,(_,name)=>{if(!Object.hasOwn(vars,name))throw new Error('Thiếu biến prompt: '+name);return String(vars[name]);});
    }
  };
  async function migrate(){
    const keys=['atelier.promptLibrary.v1','atelier.accessoryPresetPrompts.v1'],old=keys.map(key=>localStorage.getItem(key));
    if(old.every(v=>v===null))return;
    let id=localStorage.getItem('atelier.promptMigrationId');if(!id){id=crypto.randomUUID();localStorage.setItem('atelier.promptMigrationId',id);}
    await save({action:'migrate',migrationId:id,items:old[0]===null?null:JSON.parse(old[0]),presets:old[1]===null?undefined:JSON.parse(old[1])});
    keys.forEach((key,i)=>{if(localStorage.getItem(key)===old[i])localStorage.removeItem(key);});localStorage.removeItem('atelier.promptMigrationId');
    if(typeof global.applyManagedPromptDefaults==='function')global.applyManagedPromptDefaults();
    if(typeof global.renderPromptManager==='function')global.renderPromptManager();
  }
  global.addEventListener('load',()=>{migrate().catch(error=>{if(typeof global.setMessage==='function')global.setMessage('Không thể nhập prompt cũ: '+error.message,'error');});});
})(window);

(function installPromptFields(global){
  const uiLabels={
    outpaintPrompt:'Mở rộng ảnh',outpaintNegative:'Mở rộng ảnh · Negative',
    tryonDescription:'Thử đồ bằng mô tả',tryonDescriptionNegative:'Thử đồ · Negative',
    garmentDescription:'Mô tả trang phục mẫu',characterDescription:'Nhân vật và tư thế',
    anatomyPrompt:'Chỉnh sửa giải phẫu',makeupDescription:'Trang điểm',
    yoloClasses:'Đối tượng cần nhận diện',inpaintPrompt:'Xóa vật thể',
    inpaintNegativePrompt:'Xóa vật thể · Negative',chromaNegativePrompt:'Tạo ảnh · Negative',
    quickIdea1:'Ý tưởng nhanh 1',quickIdea2:'Ý tưởng nhanh 2',quickIdea3:'Ý tưởng nhanh 3'
  };
  const featureGroups={
    'character.expressions':'Biểu cảm nhân vật','character.poses':'Tư thế nhân vật',
    'character.actions':'Hành động nhân vật','character.hands':'Bàn tay','character.fingers':'Ngón tay',
    'newImage.framing':'Khung hình','idm.descriptions':'Thử đồ theo vùng',
    'anatomy.intents':'Tư thế và cơ thể','promptBuilder.presets':'Tạo ảnh theo chủ đề',
    'promptBuilder.variants':'Biến thể ý tưởng','promptBuilder.negativePresets':'Tạo ảnh · Negative',
    'makeup.styles':'Phong cách trang điểm'
  };
  const titles={
    character:'Nhân vật',makeup:'Trang điểm',skin:'Da',anatomy:'Giải phẫu',outpaint:'Mở rộng ảnh',
    detection:'Nhận diện',inpaint:'Xóa vật thể',idm:'Thử đồ',promptBuilder:'Soạn prompt',
    'character-plan':'Lập kế hoạch tư thế','character-refine':'Tinh chỉnh tư thế','makeup-plan':'Lập kế hoạch trang điểm',
    build_inpaint_instruction:'Hướng dẫn xóa',build_inpaint_negative_prompt:'Xóa vật thể · Negative'
  };
  const read=(data,path)=>path.reduce((obj,key)=>obj?.[key],data);
  const safetyGroup='Prompt an toàn nội dung';
  const safetyLabels={
    exclusions:'Từ khóa loại trừ dùng chung · NSFW và khỏa thân',
    bodyPositive:'Tái tạo cơ thể · Hướng dẫn',
    bodyNegative:'Tái tạo cơ thể · Negative',
    restorePositive:'Phục hồi người bị che khuất · Hướng dẫn',
    restoreNegative:'Phục hồi người bị che khuất · Negative',
    navyInsert:'Thay lớp vải bên trong · Hướng dẫn'
  };
  // Only follow the exact suffix installed by complete-prompt-catalog.
  // Preserve individually edited endings and personal library entries.
  function syncExclusions(data,previous,next){
    const suffix=' '+previous+'.';
    let count=0;
    function replace(parent,key){
      const value=parent?.[key];
      if(typeof value!=='string'||!value.endsWith(suffix))return;
      parent[key]=value.slice(0,-suffix.length)+' '+next+'.';
      count++;
    }
    for(const key of ['outfitDescription','character.scene','anatomy.correction','idm.person'])replace(data.templates,key);
    for(const key of ['quickIdea2','quickIdea3','outpaintPrompt'])replace(data.ui,key);
    for(const source of [data,data.defaults]){
      replace(source?.processingModes?.reconstruct_body,'prompt');
      for(const item of source?.library??[]){
        if(item.builtin&&['builtin-new-image','builtin-inpaint-body','builtin-inpaint-clothing'].includes(item.id))replace(item,'text');
      }
    }
    replace(data.userDefaults?.processingModes,'reconstruct_body');
    for(const id of ['outfit','bra','underpants','inner_top','camisole','slip_dress','sleepwear']){
      replace(data.presets?.[id],'prompt');
      replace(data.defaults?.presets,id);
      replace(data.userDefaults?.presets,id);
    }
    return count;
  }
  const tokens=text=>(text.match(/\{[a-zA-Z][\w]*\}/g)||[]).sort().join(' ');
  function fields(catalog){
    const rows=[];
    const add=(group,label,...path)=>{
      const saved=read(catalog,path);
      const row={group,label,path,saved,value:saved??''};
      rows.push(row);
      return row;
    };
    for(const [key,value] of Object.entries(global.ATELIER_RUNTIME_PROMPTS?.contentSafety??catalog.contentSafety??{})){
      const row=add(safetyGroup,safetyLabels[key]||key,'contentSafety',key);
      row.value=row.saved??value;
    }
    for(const key of Object.keys(catalog.ui))add(key==='tryonDescriptionNegative'?safetyGroup:'Giá trị ban đầu trong Studio',uiLabels[key]||key,'ui',key);
    for(const key of Object.keys(catalog.uiSamples??{}))add('Mô tả mẫu tùy chọn trong Studio',uiLabels[key]||key,'uiSamples',key);
    const removal='Xóa vật thể · Hướng dẫn trong Studio';
    const preserve=add(removal,'Bảo toàn hình ảnh','inpaintPreservationPrompt');
    preserve.value=preserve.saved??document.getElementById('inpaintPreservationPrompt')?.defaultValue??'';
    const negative=add(removal,'Điều cần tránh · Ưu tiên hơn thư viện','inpaintNegativePrompt');
    negative.value=negative.saved??catalog.library.find(item=>item.slot==='inpaint-negative'&&item.isDefault)?.text??catalog.ui.inpaintNegativePrompt??'';
    const labels=new Map(Array.from(document.getElementById('accessoryPreset')?.options??[],o=>[o.value,o.text]));
    for(const id of Object.keys(catalog.removalDescriptions??{})){
      add('Xóa vật thể · Mô tả đã lưu riêng',labels.get(id)||id,'removalDescriptions',id);
    }
    for(const [key,value] of Object.entries(global.ATELIER_RUNTIME_PROMPTS?.removalNegative??{})){
      const [kind,id]=key.split('.');
      const label=labels.get(id)||catalog.processingModes[id]?.label||({common:'Dùng chung',corrective:'Khi sửa lại'})[key]||id;
      const group=kind==='targets'?'Theo vật thể':kind==='modes'?'Theo cách lấp vùng':'Dùng chung';
      const row=add('Xóa vật thể · Negative tự ghép · '+group,label,'removalNegative',key);
      row.value=row.saved??value;
    }
    const managedGroups={
      removalRetry:['Xóa vật thể · Hướng dẫn khi thử lại',{residual:'Còn sót vật thể',unchanged:'Ảnh chưa thay đổi',preservation:'Giữ chi tiết ngoài vùng chọn',boundary:'Khớp đường biên hoặc chưa xác minh'}],
      assistResponse:['Trợ lý AI',{limits:'Giới hạn độ dài và số lượng đề xuất'}],
      builderVariation:['Tạo ảnh theo chủ đề',{direction:'Hướng dẫn tạo biến thể'}],
      lowerDetection:['Nhận diện trang phục · CLIP',{trousers:'Quần dài',skirt:'Chân váy'}],
      objectRemoval:['Xóa đồ vật',{powerpaint:'PowerPaint · Câu lệnh xóa',person:'Nhận diện · Người',shadow:'Nhận diện · Bóng đổ'}]
    };
    for(const [key,[group,labels]] of Object.entries(managedGroups)){
      for(const [id,value] of Object.entries(global.ATELIER_RUNTIME_PROMPTS?.[key]??{})){
        const row=add(group,labels[id]||id,key,id);
        row.value=row.saved??value;
      }
    }
    const retryLabels={base:'Khung hình chung',chair:'Ghế',glasses:'Kính',bicycle:'Xe đạp',teapot:'Ấm trà',chairOblique:'Ghế nhìn nghiêng',glassesOblique:'Kính nhìn nghiêng · Lần 1',glassesSecond:'Kính nhìn nghiêng · Lần 2',negative:'Negative · Góc nghiêng',negativeGlasses:'Negative · Kính',negativeChair:'Negative · Ghế'};
    for(const [key,value] of Object.entries(global.ATELIER_RUNTIME_PROMPTS?.geometryRetry??{})){
      const row=add('SD 3.5 · Tạo lại khi sai hình dạng',retryLabels[key]||key,'geometryRetry',key);
      row.value=row.saved??value;
    }
    for(const [name,variant] of Object.entries(catalog.promptQuality?.reviewedVariants??{})){
      for(const [key,value] of Object.entries(variant.patch??{})){
        if(typeof value==='string')add('Chroma · Biến thể theo ngữ cảnh',name+' · '+key,'promptQuality','reviewedVariants',name,'patch',key);
      }
    }
    for(const [key,label] of Object.entries({...uiLabels,notes:'Ghi chú',chromaPrompt:'Tạo ảnh',inpaintObjectLabel:'Tên vật thể'})){
      if(Object.hasOwn(catalog.uiPlaceholders,key))add('Gợi ý trong ô nhập',label,'uiPlaceholders',key);
    }
    for(const [key,label] of Object.entries({system:'Vai trò hệ thống',instruction:'Hướng dẫn chung'}))add('Trợ lý AI',label,'promptAssist',key);
    const assistLabels={notes:'Ghi chú vùng',inpaint:'Mô tả yêu cầu xóa',imagePrompt:'Tạo prompt ảnh',
      negativePrompt:'Tạo Negative prompt',optimizePrompt:'Tối ưu prompt',optimizeNegativePrompt:'Tối ưu Negative prompt',
      expandPrompt:'Mở rộng ý tưởng',analyzePrompt:'Phân tích prompt'};
    for(const key of Object.keys(catalog.promptAssist.tasks))add('Trợ lý AI',assistLabels[key]||key,'promptAssist','tasks',key);
    for(const [key,group] of Object.entries(featureGroups)){
      for(const [id,item] of Object.entries(catalog.featurePresets[key]||{})){
        const path=['featurePresets',key,id];
        if(typeof item==='string')add(group,Array.isArray(catalog.featurePresets[key])?group+' '+(Number(id)+1):id,...path);
        else for(const [field,value] of Object.entries(item)){
          if(typeof value!=='string'||(key==='makeup.styles'&&!['prompt','description'].includes(field)))continue;
          add(group,(item.name||id)+' · '+field,...path,field);
        }
      }
    }
    for(const [task,policy] of Object.entries(catalog.promptQuality?.taskPolicies||{})){
      for(const [field,label] of Object.entries({goal:'Mục tiêu',preservation:'Chi tiết cần giữ'})){
        if(typeof policy[field]==='string')add('Hướng dẫn theo tác vụ',(titles[task]||task)+' · '+label,'promptQuality','taskPolicies',task,field);
      }
    }
    for(const [key,rule] of Object.entries(catalog.promptQuality?.componentRules||{})){
      if(typeof rule.role==='string')add('Vai trò từng phần của prompt',key,'promptQuality','componentRules',key,'role');
    }
    for(const key of Object.keys(catalog.templates))add('Mẫu câu dùng chung',key,'templates',key);
    for(const key of Object.keys(catalog.components)){
      const [task,...name]=key.split('.');
      add('Thành phần · '+(titles[task]||task.replaceAll('_',' ')),(name.join(' · ')||task).replaceAll('_',' '),'components',key);
    }
    return rows;
  }
  global.AtelierPromptCatalog.listFields=()=>fields(global.ATELIER_PROMPTS);
  global.AtelierPromptCatalog.renderFields=function(root){
    const catalog=global.ATELIER_PROMPTS,rows=fields(catalog);
    const panel=document.createElement('details');
    panel.className='prompt-editor';panel.style.gridColumn='1 / -1';
    panel.innerHTML='<summary><strong>Prompt theo tính năng và mẫu dùng chung ('+rows.length+')</strong></summary>'+
      '<p>Chỉnh từng mục. Prompt mặc định trong thư viện và preset được ưu tiên khi áp dụng trong Studio.</p>'+
      '<label>Tìm theo tên hoặc nội dung<input type="search" placeholder="Trang điểm, thử đồ, outpaint…"></label>'+
      '<label>Nhóm<select data-field-group></select></label><label>Mục cần chỉnh<select data-field-key></select></label>'+
      '<small data-field-info></small><textarea aria-label="Nội dung prompt theo tính năng" rows="6" maxlength="16000"></textarea>'+
      '<div class="prompt-editor-actions"><button type="button" class="primary">Lưu nội dung</button><button type="button">Hủy thay đổi</button></div><small role="status"></small>';
    const shortcut=document.createElement('button');
    shortcut.type='button';shortcut.textContent=safetyGroup;
    root.appendChild(shortcut);
    root.appendChild(panel);
    const [group,choice]=panel.querySelectorAll('select'),search=panel.querySelector('input'),text=panel.querySelector('textarea');
    const [save,cancel]=panel.querySelectorAll('button'),status=panel.querySelector('[role=status]'),info=panel.querySelector('[data-field-info]');
    group.add(new Option('Tất cả nhóm',''));
    for(const g of new Set(rows.map(row=>row.group)))group.add(new Option(g,g));
    let active;
    function load(){
      active=rows[choice.value];
      text.value=active?.value??'';
      text.disabled=choice.disabled=save.disabled=cancel.disabled=!active;
      const vars=tokens(text.value);
      info.textContent=active?active.group+' · '+active.label+(vars?' · Giữ nguyên '+vars:''):'Không tìm thấy mục phù hợp.';
      if(active?.group===safetyGroup){
        info.textContent+=active.path[1]==='exclusions'
          ?' · Nhập danh sách không có dấu chấm cuối. Lưu sẽ cập nhật các mẫu, preset và bản mặc định còn dùng nguyên cụm cũ.'
          :' · Chỉ áp dụng cho tính năng này. Negative liệt kê trực tiếp những chi tiết cần tránh.';
      }
      status.textContent='';
      search.disabled=group.disabled=false;
    }
    function filter(){
      const needle=search.value.trim().toLocaleLowerCase('vi');
      choice.replaceChildren();
      rows.forEach((row,i)=>{
        if(group.value&&row.group!==group.value)return;
        if(![row.group,row.label,row.value,...row.path].join(' ').toLocaleLowerCase('vi').includes(needle))return;
        choice.add(new Option(group.value?row.label:row.group+' · '+row.label,String(i)));
      });
      load();
    }
    search.oninput=group.onchange=filter;
    shortcut.onclick=()=>{
      panel.open=true;
      if(!search.disabled){search.value='';group.value=safetyGroup;filter();}
      text.focus();
    };
    choice.onchange=cancel.onclick=load;
    text.oninput=()=>{
      const dirty=text.value!==active.value;
      search.disabled=group.disabled=choice.disabled=dirty;
      status.textContent=dirty?'Lưu hoặc hủy thay đổi trước khi chuyển mục.':'';
    };
    save.onclick=async()=>{
      const row=active,shared=row.path[0]==='contentSafety'&&row.path[1]==='exclusions';
      const value=shared?text.value.trim().replace(/\.+$/,'').trim():text.value;
      if((row.group===safetyGroup||['lowerDetection','objectRemoval'].includes(row.path[0]))&&!value.trim()){status.textContent='Hãy nhập nội dung trước khi lưu.';return;}
      if(tokens(value)!==tokens(row.value)){status.textContent='Hãy giữ nguyên các biến trong dấu ngoặc nhọn.';return;}
      if(value===row.value){status.textContent='Nội dung chưa thay đổi.';return;}
      const url='/api/json-config/prompts';
      save.disabled=cancel.disabled=text.disabled=choice.disabled=group.disabled=search.disabled=true;
      try{
        const current=await (await fetch(url,{cache:'no-store'})).json();
        if(!current.ok)throw new Error(current.error);
        if(Object.hasOwn(global.ATELIER_RUNTIME_PROMPTS??{},row.path[0]))current.data[row.path[0]]??={};
        const target=read(current.data,row.path.slice(0,-1)),key=row.path.at(-1);
        if(!target||target[key]!==row.saved)throw new Error('Mục này đã thay đổi. Tải lại trước khi lưu.');
        const changed=shared?syncExclusions(current.data,row.value,value):0;
        target[key]=value;
        const response=await fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'save',revision:current.revision,data:current.data})});
        const result=await response.json();
        if(!response.ok||!result.ok)throw new Error(result.error||'Không thể lưu nội dung.');
        if(Object.hasOwn(global.ATELIER_RUNTIME_PROMPTS??{},row.path[0]))catalog[row.path[0]]??={};
        read(catalog,row.path.slice(0,-1))[key]=value;
        if(shared){
          syncExclusions(catalog,row.value,value);
          for(const other of rows){
            if(['ui','templates'].includes(other.path[0]))other.saved=other.value=read(catalog,other.path);
          }
        }
        row.saved=value;
        const description=row.path[0]==='removalDescriptions';
        if(description||row.path.length===1){
          const input=document.getElementById(description?'inpaintPrompt':key);
          if(description&&input)input.savedDescriptions=catalog.removalDescriptions;
          if(input&&!input.dataset.dirty&&(!description||document.getElementById('accessoryPreset')?.value===key)){
            input.value=input.dataset.saved=value;
          }
        }
        if(row.path[0]==='ui'){
          const input=document.getElementById(key);
          if(input&&input.value===row.value)input.value=value;
        }
        if(row.path[0]==='uiPlaceholders')global.AtelierPromptCatalog.applyPlaceholders();
        if(row.path[0]==='uiSamples')global.AtelierPromptCatalog.setupSamples();
        row.value=value;load();status.textContent=(shared?'Đã đồng bộ '+changed+' mục, gồm cả bản mặc định. ':'')+'Đã lưu và sao lưu cấu hình trước đó. Tải lại để áp dụng cho các công cụ đang mở.';
      }catch(error){
        save.disabled=cancel.disabled=text.disabled=false;
        status.textContent=error.message;
      }
    };
    filter();
  };
})(window);
