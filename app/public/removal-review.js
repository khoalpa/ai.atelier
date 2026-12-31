'use strict';
window.RemovalReview=(()=>{
  const app=()=>window.AtelierApp, $=id=>document.getElementById(id);
  const archiveKey='atelier.removal.history.v1', records=new WeakMap();
  const names={object:'Nhận diện',edge:'Biên ghép',color:'Màu sắc',texture:'Kết cấu',context:'Khớp nền',structure:'Đường nối',shadow:'Vùng tối'};
  const reasons={manual:'Dùng model đã khóa',local:'Lấp cục bộ theo lựa chọn',instructions:'Giữ model để xử lý mô tả hoặc nhiều phương án',
    'smooth-small':'Vùng nhỏ trên nền đều',complex:'Vùng rộng hoặc nền phức tạp'};
  let current=null;
  function read(){
    try{const data=JSON.parse(localStorage.getItem(archiveKey)||'[]');return Array.isArray(data)?data.filter(entry=>/^inpaint_[^/\\]+$/.test(entry.folder)&&Number.isInteger(entry.seed)):[];}
    catch{return [];}
  }
  function save(items){
    try{
      const favorites=items.filter(x=>x.star), other=items.filter(x=>!x.star);
      const keep=new Set([...favorites,...other].slice(0,120));
      localStorage.setItem(archiveKey,JSON.stringify(items.filter(x=>keep.has(x))));
    }catch{app().setMessage('Không lưu được mục lịch sử. Ảnh vẫn nằm trong thư mục kết quả.','error');}
  }
  function address(entry,file){
    return '/outputs/'+encodeURIComponent(entry.folder)+'/'+(file||'result_seed_'+entry.seed+'.png');
  }
  function options(){
    const background=$('inpaintFillMode').value==='background';
    const removalEngine=background?$('removalEngine').value:'locked';
    const local=removalEngine==='local', retries=local?0:Number($('removalRetries').value);
    return {removalEngine,autoRetry:retries>0,maxAutoRetries:retries,
      hasAdapters:Boolean($('loraSelect').selectedOptions.length),
      adaptiveRetry:background&&$('adaptiveRetry').checked,
      adaptiveMemory:background&&!local&&$('adaptiveMemory').checked,
      tileRemoval:background&&!local&&$('tileRemoval').checked,
      ...(background&&$('strictRegion').checked?{cleanMask:false,compositeExpand:0,removeEdgeHalo:false,removeContactShadow:false,repairContactEdge:false}:{}),
      ...(local?{count:1,semanticCheck:false}:{})};
  }
  function refresh(){
    const engine=options().removalEngine;
    for(const id of ['removeEdgeHalo','removeContactShadow'])$(id).disabled=$('strictRegion').checked;
    const model=(window.ATELIER_INPAINT_MODELS||[]).find(x=>x.id===$('inpaintModelSelect').value);
    const modeField=$('powerPaintModeField');
    if(modeField)modeField.hidden=$('inpaintFillMode').value!=='background'||engine!=='locked'||model?.id!=='powerpaint-v2-1';
    const name=model?.name||'model đã chọn';
    $('removalRouteHint').textContent=engine==='local'?'Lấp bằng màu lân cận. Một ảnh, không dùng prompt, LoRA hoặc GPU.':
      engine==='auto'?'Vùng nhỏ trên nền đều dùng CPU khi không có mô tả hoặc LoRA và chỉ tạo một ảnh. Các trường hợp khác dùng '+name+'.':'Giữ '+name+' trong toàn bộ lượt chạy.';
    for(const id of ['removalRetries','adaptiveRetry','adaptiveMemory','tileRemoval','inpaintCount'])$(id).disabled=engine==='local'||(model?.id==='big-lama'&&['removalRetries','adaptiveRetry','inpaintCount'].includes(id));
    if(engine==='local'){
      const count=$('inpaintCount');count.dataset.previousCount??=count.value;count.value='1';
    }else if($('inpaintCount').dataset.previousCount){
      $('inpaintCount').value=$('inpaintCount').dataset.previousCount;delete $('inpaintCount').dataset.previousCount;
    }
  }
  function remember(result,source,request){
    const folder=result.directory.replaceAll('\\','/').split('/').pop();
    const entries=result.results.map(item=>({folder,seed:item.seed,sourceId:source.id,created:Date.now(),
      model:result.modelName,route:result.effectiveSettings?.routing,score:item.removalCheck?.quality?.score,
      box:item.removalCheck?.quality?.reviewBox, surface:request.removalSurface,
      label:request.objectLabel,mode:request.fillMode}));
    save([...entries,...read().filter(x=>x.folder!==folder)]);
    renderHistory();
  }
  function attach(result,source){
    const folder=result.directory.replaceAll('\\','/').split('/').pop();
    const entries=read().filter(x=>x.folder===folder);
    $('resultsGrid').querySelectorAll('[data-removal-result]').forEach((card,i)=>{
      const item=result.results[i];
      const entry=entries.find(x=>x.seed===item.seed)||{folder,seed:item.seed,sourceId:source.id};
      records.set(card,{item,entry,source,result});
      card.querySelector('[data-seed]').dataset.sampleId=source.id;
    });
  }
  const guard=fn=>async()=>{try{await fn();}catch(error){app().setMessage(error.message,'error');}};
  function focus(card){
    current=records.get(card);
    const panel=$('removalReview');if(!panel)return;
    panel.hidden=!current;
    if(!current)return;
    const {item,entry,result}=current,check=item.removalCheck||{},quality=check.quality;
    const settings=result.effectiveSettings||{},route=settings.routing;
    $('removalScore').textContent=quality?.score!=null?'Điểm kỹ thuật '+quality.score+'/100':'Chưa có điểm kỹ thuật';
    $('removalEvidence').textContent=(check.statusLabel||'Chưa xác minh')+(quality?' · Có dữ liệu cho '+quality.evidenceWeight+'% trọng số.':'');
    const metrics=$('removalMetrics');metrics.replaceChildren();
    for(const [key,value] of Object.entries(quality?.metrics||{})){
      const label=document.createElement('span');label.textContent=names[key]+' '+Math.round(value);
      if(value<45)label.className='needs-review';metrics.append(label);
    }
    $('removalPerformance').textContent=[result.modelName,reasons[route?.reason],
      settings.tileCount?settings.tileCount+' vùng · '+settings.maxSide+' px':'',
      settings.loadSeconds!=null?'Nạp '+settings.loadSeconds+' s':'',item.timings?'Xử lý '+item.timings.inferenceSeconds+' s':'',
      settings.memoryFallbacks?.some(f=>f.seed===item.seed)?'Đã giảm độ phân giải do thiếu VRAM':'',
      item.autoRetry?'Thử lại · '+item.retryPlan?.id:''].filter(Boolean).join(' · ');
    const star=$('removalStar');star.textContent=entry.star?'★ Đã yêu thích':'☆ Yêu thích';
    star.onclick=()=>{favorite(entry);star.textContent=entry.star?'★ Đã yêu thích':'☆ Yêu thích';};
    $('removalRepair').textContent=entry.box?'Sửa riêng vùng nghi vấn':'Tô vùng cần sửa tiếp';
    $('removalRepair').onclick=guard(()=>branch(entry,entry.box));
    $('removalCompare').onclick=guard(()=>compare(entry,current.source.url));
  }
  function favorite(entry){
    entry.star=!entry.star;
    save(read().map(x=>x.folder===entry.folder&&x.seed===entry.seed?{...x,star:entry.star}:x));
    if(current?.entry.folder===entry.folder&&current.entry.seed===entry.seed){
      current.entry.star=entry.star;$('removalStar').textContent=entry.star?'★ Đã yêu thích':'☆ Yêu thích';
    }
    renderHistory();
  }
  function branch(entry,box){
    return app().continueFromSelectedResult('inpaint',entry.sourceId,null,{url:address(entry),entry,box});
  }
  async function restoreRegion({entry,box}){
    const a=app(),{width:w,height:h}=a.maskCanvas;
    $('accessoryPreset').value='custom';$('accessoryPreset').dispatchEvent(new Event('change'));
    $('removalEngine').value='locked';$('removalSurface').value=entry.surface||'auto';
    $('inpaintObjectLabel').value=entry.label||'';
    $('removeEdgeHalo').checked=false;$('removeContactShadow').checked=false;$('strictRegion').checked=true;refresh();
    const input=a.sourceImage;
    const load=async file=>{
      const img=new Image();img.src=address(entry,file);await img.decode();
      if(a.sourceImage!==input||a.studioMode!=='inpaint'||img.naturalWidth!==w||img.naturalHeight!==h)
        throw Error('Ảnh hoặc kích thước vùng đã thay đổi.');
      return img;
    };
    const mask=await load('editable_mask.png');
    const ctx=document.createElement('canvas').getContext('2d');
    ctx.canvas.width=w;ctx.canvas.height=h;ctx.drawImage(mask,0,0);
    const pixels=ctx.getImageData(0,0,w,h);
    // Preserve original locked pixels, never interpret a missing file as an empty lock.
    const meta=await fetch(address(entry,'metadata.json'));
    if(!meta.ok)throw Error('Không đọc được thông tin vùng bảo vệ.');
    const data=await meta.json();
    if(a.sourceImage!==input||a.studioMode!=='inpaint')throw Error('Ảnh nguồn đã đổi.');
    if(data.hasProtection){
      const protectedImage=await load('protected_mask.png');
      await window.RemovalTools.apply([{mask:protectedImage.src,label:'Vùng giữ nguyên'}],'protect');
    }
    if(!box)return;
    const [l,t,r,b]=box;
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const j=(y*w+x)*4;
      pixels.data[j+3]=pixels.data[j]>16&&x>=l&&x<r&&y>=t&&y<b?255:0;
      pixels.data[j]=255;pixels.data[j+1]=40;pixels.data[j+2]=40;
    }
    if(a.sourceImage!==input||a.studioMode!=='inpaint')return;
    a.snapshot();a.maskCtx.putImageData(pixels,0,0);a.render();a.refreshStudioReadiness();
    $('maskBlur').value='0';$('removeEdgeHalo').checked=false;
  }
  function renderHistory(){
    const host=$('removalVersions');host.replaceChildren();
    const list=read().filter(x=>!$('removalStars').checked||x.star);
    if(!list.length){host.textContent='Chưa có ảnh trong danh sách này.';return;}
    for(const entry of list){
      const row=document.createElement('article'),img=new Image(),text=document.createElement('small');
      img.loading='lazy';img.src=address(entry);img.alt='Seed '+entry.seed;
      text.textContent=new Date(entry.created).toLocaleString('vi-VN')+' · '+entry.model+' · '+entry.seed+(entry.score!=null?' · '+entry.score+'/100':'');
      row.append(img,text);
      for(const [title,action] of [['So sánh',()=>compare(entry,app().images.find(x=>x.id===entry.sourceId)?.url)],
        ['Sửa tiếp',()=>branch(entry,entry.box)],[entry.star?'★ Bỏ thích':'☆ Thích',()=>favorite(entry)]]){
        const button=document.createElement('button');button.type='button';button.textContent=title;button.onclick=guard(action);row.append(button);
      }
      host.append(row);
    }
  }
  async function compare(entry,source){
    const dlg=document.createElement('dialog');dlg.className='removal-inspector';
    dlg.innerHTML='<header><strong>So sánh ảnh</strong><button type="button">Đóng</button></header><label>Đối chiếu với<select></select></label><div class="button-row"><button data-view="split">Song song</button><button data-view="delta">Sai khác × 4</button><button data-view="review">Vùng nghi vấn</button></div><label>Phóng to<input type="range" min="1" max="6" step=".25" value="1"></label><small>Kéo để di chuyển cả hai ảnh. Khung vàng đánh dấu vùng cần xem lại.</small><canvas></canvas><p role="status"></p>';
    const pick=dlg.querySelector('select'),canvas=dlg.querySelector('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
    const zoom=dlg.querySelector('input'),status=dlg.querySelector('p');
    if(source)pick.add(new Option('Ảnh nguồn',source));
    for(const v of read().filter(x=>x.sourceId===entry.sourceId&&(x.seed!==entry.seed||x.folder!==entry.folder)))
      pick.add(new Option(v.model+' · Seed '+v.seed+' · '+new Date(v.created).toLocaleTimeString('vi-VN'),address(v)));
    if(!pick.options.length)pick.add(new Option('Chỉ có ảnh kết quả',address(entry)));
    document.body.append(dlg);dlg.addEventListener('close',()=>dlg.remove(),{once:true});
    dlg.querySelector('header button').onclick=()=>dlg.close();dlg.showModal();
    const after=new Image();after.src=address(entry);
    let before,mode='split',cx=.5,cy=.5,start,revision=0;
    function draw(){
      if(!before||!after.naturalWidth)return;
      const z=Number(zoom.value),w=after.naturalWidth,h=after.naturalHeight;
      const scale=Math.min(1,900/w,740/h),pw=Math.round(w*scale),ph=Math.round(h*scale);
      canvas.width=pw*(mode==='split'?2:1);canvas.height=ph;
      cx=Math.min(1-.5/z,Math.max(.5/z,cx));cy=Math.min(1-.5/z,Math.max(.5/z,cy));
      const x=(cx-.5/z)*w,y=(cy-.5/z)*h;
      const paint=(img,left)=>ctx.drawImage(img,x,y,w/z,h/z,left,0,pw,ph);
      if(mode==='split'){paint(before,0);paint(after,pw);}
      if(mode==='delta'){
        paint(before,0);const first=ctx.getImageData(0,0,pw,ph);paint(after,0);
        const out=ctx.getImageData(0,0,pw,ph);
        for(let i=0;i<out.data.length;i++)if(i%4!==3)out.data[i]=4*Math.abs(out.data[i]-first.data[i]);
        ctx.putImageData(out,0,0);
      }
      if(mode==='review'){
        paint(after,0);
        if(entry.box){
          const [l,t,r,b]=entry.box;ctx.strokeStyle='#ffc338';ctx.lineWidth=3;
          ctx.strokeRect((l-x)*z*pw/w,(t-y)*z*ph/h,(r-l)*z*pw/w,(b-t)*z*ph/h);
        }
      }
      status.textContent=mode==='review'&&!entry.box?'Chưa định vị được vùng nghi vấn.':mode==='split'?'Trái là ảnh đối chiếu, phải là kết quả đang xem.':'';
    }
    pick.onchange=async()=>{
      const id=++revision,img=new Image();img.src=pick.value;
      try{
        await Promise.all([img.decode(),after.decode()]);
        if(id!==revision)return;
        if(img.naturalWidth!==after.naturalWidth||img.naturalHeight!==after.naturalHeight)throw Error();
        before=img;draw();
      }catch{if(id===revision){before=null;canvas.width=1;status.textContent='Ảnh không còn trên máy hoặc kích thước không khớp.';}}
    };
    for(const button of dlg.querySelectorAll('[data-view]'))button.onclick=()=>{mode=button.dataset.view;draw();};
    zoom.oninput=draw;
    canvas.onpointerdown=e=>{start=[e.clientX,e.clientY,cx,cy];canvas.setPointerCapture(e.pointerId);};
    canvas.onpointermove=e=>{
      if(!start)return;
      cx=start[2]-(e.clientX-start[0])*(mode==='split'?2:1)/canvas.clientWidth/zoom.value;
      cy=start[3]-(e.clientY-start[1])/canvas.clientHeight/zoom.value;draw();
    };
    canvas.onlostpointercapture=()=>{start=null;};
    await pick.onchange();
  }
  window.addEventListener('atelier:ready',()=>{
    for(const id of ['removalEngine','strictRegion','accessoryPreset','inpaintFillMode','inpaintModelSelect','inpaintQualityPreset'])
      $(id).addEventListener('change',()=>{refresh();app().refreshStudioReadiness();});
    new MutationObserver(refresh).observe($('inpaintModelSelect'),{childList:true});
    $('removalArchive').ontoggle=()=>{if($('removalArchive').open)renderHistory();};
    $('removalStars').onchange=renderHistory;refresh();
  });
  return {options,remember,attach,focus,restoreRegion,refresh};
})();
