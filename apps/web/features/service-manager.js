(function(global){
 'use strict';
 async function mount(host,onWebRestart){
  if(!host)return;
  host.innerHTML='<span class="card-kicker">DỊCH VỤ TRÊN MÁY</span><h3>Phiên bản & kết nối</h3><p data-service-version></p><dl class="service-status"><dt>Giao diện</dt><dd data-service-web>Đang kiểm tra…</dd><dt>Xử lý AI</dt><dd data-service-ai>Đang kiểm tra…</dd><dt>Xuất ảnh nền</dt><dd data-service-render>Đang kiểm tra…</dd></dl><p>Lưu vùng chỉnh sửa trước khi nạp lại giao diện. Chỉ khởi động lại khi các tác vụ đã hoàn tất.</p><div class="workflow-actions"><button data-service-refresh>Làm mới</button><button data-service-ai-restart>Khởi động lại AI</button><button data-restart-web>Nạp lại giao diện</button><small data-restart-status role="status"></small></div><p data-service-message role="status"></p><details><summary>Nhật ký khởi động lại gần nhất</summary><pre data-service-log></pre></details>';
  const find=s=>host.querySelector('[data-service-'+s+']');let loading=false,pending=false;
  async function refresh(announce=false){if(loading||!host.isConnected)return;const button=find('refresh'),originalLabel=button.textContent;loading=true;if(announce){button.disabled=true;button.textContent='Đang làm mới…';button.setAttribute('aria-busy','true');find('message').textContent='Đang cập nhật trạng thái dịch vụ…';}try{const r=await fetch('/api/services'),d=await r.json();if(!r.ok||!d.ok)throw Error(d.error||'Không đọc được trạng thái dịch vụ.');if(!host.isConnected)return;
   find('version').textContent='AI Atelier '+d.expectedVersion;
   find('web').textContent=d.web.version+' · '+(d.web.needsRestart?'Cần nạp lại':'Đã cập nhật');
   find('ai').textContent=d.ai.online?d.ai.version+' · '+(d.ai.needsRestart?'Cần khởi động lại':d.ai.activeRequests?'Đang xử lý':'Sẵn sàng'):'Chưa kết nối';
   find('render').textContent=d.queue.rendererReady?'Sẵn sàng · tiếp tục khi đóng trang':'Cần Edge hoặc Chrome trên máy';
   // Keep recovery available when the health check is offline. The restart
   // endpoint can reserve and recover a live-but-unhealthy AI service, and it
   // can report a useful error when no recoverable service is present.
   pending=d.operation?.status==='running';find('ai-restart').disabled=pending||d.ai.activeRequests>0;
   host.querySelector('[data-restart-web]').disabled=pending;
   find('message').textContent=announce?'Đã cập nhật trạng thái dịch vụ.':d.operation?.message||d.queue.error||'';find('log').textContent=d.operation?.log||'Chưa có nhật ký trong phiên này.';
  }catch(e){find('message').textContent=e.message;}finally{loading=false;if(announce&&host.isConnected){button.disabled=false;button.textContent=originalLabel;button.removeAttribute('aria-busy');}}}
  find('refresh').onclick=()=>refresh(true);host.querySelector('[data-restart-web]').onclick=onWebRestart;
  find('ai-restart').onclick=async()=>{find('ai-restart').disabled=true;find('message').textContent='Đang kiểm tra các tác vụ…';try{const r=await fetch('/api/services/restart-ai',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:true})}),d=await r.json();if(!r.ok)throw Error(d.error);await refresh();}catch(e){find('message').textContent=e.message;find('ai-restart').disabled=false;}};
  await refresh();const timer=setInterval(()=>{if(!host.isConnected)return clearInterval(timer);refresh();},3000);
 }
 const draftKey='atelier.restartDraft';
 const busyMessage='Có tác vụ đang chạy. Hãy đợi hoàn tất hoặc hủy tác vụ trước khi khởi động lại.';
 let restarting=false;
 const byId=id=>document.getElementById(id);

 async function request(url,post=false,timeout=10000){
  const options={cache:'no-store',signal:AbortSignal.timeout(timeout)};
  if(post)Object.assign(options,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:true})});
  const response=await fetch(url,options),data=await response.json();
  if(!response.ok||!data.ok)throw Error(data.error||'Không thể kết nối với dịch vụ AI Atelier.');
  return data;
 }

 async function waitFor(url,ready,seconds){
  const deadline=Date.now()+seconds*1000;
  while(Date.now()<deadline){
   await new Promise(resolve=>setTimeout(resolve,1000));
   const data=await request(url,false,2500).catch(()=>null);
   if(data&&ready(data))return;
  }
  throw Error('Ứng dụng chưa kết nối lại. Kiểm tra trạng thái dịch vụ rồi thử lại.');
 }

 async function restartWeb(report){
  report('Đang khởi động lại Studio…');
  const previous=await request('/api/restart-web',true);
  report('Đang chờ Studio kết nối lại…');
  await waitFor('/api/health',health=>health.instanceId&&health.instanceId!==previous.instanceId,35);
  location.reload();
 }

 async function draftStore(mode,action){
  const db=await new Promise((resolve,reject)=>{
   const open=indexedDB.open('atelier-restart',1);
   open.onupgradeneeded=()=>open.result.createObjectStore('drafts');
   open.onsuccess=()=>resolve(open.result);
   open.onerror=()=>reject(open.error);
  });
  try{
   return await new Promise((resolve,reject)=>{
    const transaction=db.transaction('drafts',mode);
    const operation=action(transaction.objectStore('drafts'));
    transaction.oncomplete=()=>resolve(operation.result);
    transaction.onabort=()=>reject(transaction.error||Error('Không thể lưu phiên chỉnh sửa.'));
   });
  }finally{db.close();}
 }

 const maskContexts=['maskCtx','protectCtx','manualProtectCtx'];
 const fieldIds=['notes','labelSelect','inpaintFillMode','brushSize','enhanceMethod','residueMode','enhanceLevel','enhanceScope','enhanceProfile'];
 async function saveDraft(){
  const app=global.AtelierApp;
  if(!app.current||!app.sourceImage)return;
  const masks=maskContexts.map(key=>{
   const context=app[key];
   return context.getImageData(0,0,context.canvas.width,context.canvas.height);
  });
  const otherTasks=Object.fromEntries(Object.entries(app.studioTaskMasks||{}).map(([task,mask])=>[task,{...mask,history:[]}]));
  const fields=Object.fromEntries(fieldIds.map(id=>[id,byId(id)?.value]).filter(([,value])=>value!==undefined));
  const draft={source:app.current.id,task:app.studioMode,tool:app.tool,masks,otherTasks,fields,points:app.aiPoints};
  const key=sessionStorage.getItem(draftKey)||crypto.randomUUID();
  sessionStorage.setItem(draftKey,key);
  await draftStore('readwrite',store=>store.put(draft,key));
 }

 async function restoreDraft(){
  const key=sessionStorage.getItem(draftKey);
  if(!key)return;
  const app=global.AtelierApp;
  try{
   const draft=await draftStore('readonly',store=>store.get(key));
   if(draft){
    if(app.current?.id!==draft.source){
     const source=app.images.find(item=>item.id===draft.source);
     if(source)await app.loadImage(source);
    }
    if(app.current?.id!==draft.source||draft.masks.some(mask=>mask.width!==app.maskCanvas.width||mask.height!==app.maskCanvas.height)){
     throw Error('Ảnh nguồn không khớp với phiên đã lưu.');
    }
    app.setStudioMode(draft.task);
    app.studioTaskMasks=draft.otherTasks;
    maskContexts.forEach((context,i)=>app[context].putImageData(draft.masks[i],0,0));
    for(const [id,value] of Object.entries(draft.fields)){const field=byId(id);if(field)field.value=value;}
    if(draft.fields.labelSelect)byId('labelSelect')?.dispatchEvent(new Event('change'));
    const fill=byId('inpaintFillMode');
    if(fill&&!fill.disabled&&['background','base_layer','reconstruct_body','restore_person'].includes(draft.fields.inpaintFillMode)){
      fill.value=draft.fields.inpaintFillMode;
      fill.dispatchEvent(new Event('change'));
    }
    app.aiPoints=draft.points;
    app.setTool(draft.tool||'add');
    app.render();
    app.refreshStudioReadiness();
    app.setMessage('Đã khôi phục phiên chỉnh sửa sau khi khởi động lại.','success');
   }
   await draftStore('readwrite',store=>store.delete(key));
   sessionStorage.removeItem(draftKey);
  }catch(error){app.setMessage('Chưa khôi phục được phiên chỉnh sửa. '+error.message,'error');}
 }

 function activeJob(){
  const app=global.AtelierApp;
  return Boolean(app?.activeJobId&&!['completed','failed','cancelled','restart-required','interrupted'].includes(app.activityState?.status));
 }

 function syncRestart(){
  const button=byId('restartAppButton');
  if(!button)return;
  const active=activeJob();
  button.setAttribute('aria-disabled',String(active||restarting));
  button.title=active?busyMessage:restarting?'Đang khởi động lại ứng dụng…':'Khởi động lại ứng dụng';
 }

 function setupRestart(){
  const button=byId('restartAppButton'),dialog=byId('restartAppDialog');
  if(!button||!dialog)return;
  const confirm=byId('confirmRestartApp'),cancel=byId('cancelRestartApp'),status=byId('restartAppStatus');
  const report=message=>{status.textContent=message;};
  button.onclick=()=>{
   if(restarting)return;
   if(activeJob())return global.AtelierApp.setMessage(busyMessage,'error');
   const hasSource=Boolean(global.AtelierApp.sourceImage);
   confirm.textContent=hasSource?'Lưu và khởi động lại':'Khởi động lại';
   report(hasSource?'Ảnh nguồn, công cụ và vùng chỉnh sửa sẽ được mở lại trong tab này.':'');
   dialog.showModal();
  };
  dialog.addEventListener('cancel',event=>{if(restarting)event.preventDefault();});
  confirm.onclick=async()=>{
   if(restarting)return;
   if(activeJob())return report(busyMessage);
   restarting=true;
   confirm.disabled=cancel.disabled=true;
   syncRestart();
   try{
    report('Đang lưu phiên chỉnh sửa…');
    await saveDraft();
    report('Đang khởi động lại dịch vụ xử lý ảnh…');
    const {operation}=await request('/api/services/restart-ai',true,30000);
    await waitFor('/api/services',state=>{
     const current=state.operation;
     if(current?.startedAt!==operation.startedAt)return false;
     if(current.status==='failed')throw Error(current.message);
     return current.status==='completed'&&state.ai.online;
    },150);
    await restartWeb(report);
   }catch(error){
    report(error.message);
    restarting=false;
    confirm.disabled=cancel.disabled=false;
    syncRestart();
   }
  };
  syncRestart();
 }

 global.ServiceManagerUI={mount,restartWeb,setupRestart,syncRestart,restoreDraft};
})(window);
