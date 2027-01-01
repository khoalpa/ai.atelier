(function(global){
 'use strict';
 const expanded=new Set();let active='',showAll=false;
 const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const queueLabels={queued:'Đang chờ dịch vụ',running:'Đang chạy nền',paused:'Đã dừng',interrupted:'Đang nối lại',completed:'Hoàn tất',cancelled:'Đã hủy'};
 const itemLabels={pending:'Chờ xử lý',running:'Đang xử lý',completed:'Hoàn tất',failed:'Cần thử lại',cancelled:'Đã hủy'};
 async function api(body){const response=await fetch('/api/work-queue',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),result=await response.json();if(!response.ok||!result.ok)throw Error(result.error||'Không cập nhật được hàng đợi.');return result.queue;}
 async function get(id){const r=await fetch('/api/work-queue?id='+encodeURIComponent(id)),d=await r.json();if(!r.ok)throw Error(d.error);return d.queue;}
 async function create(kind,name,items){return api({action:'create',kind,name,items});}
 async function run(id,progress=()=>{}){
  if(active)throw Error('Một lô đang được theo dõi trong cửa sổ này.');active=id;
  try{let q=await api({action:'start',id});progress(q);
   while(['queued','running','interrupted'].includes(q.status)){await delay(1000);try{q=await get(id);}catch(e){throw Error('Mất kết nối giao diện. Lô vẫn được lưu trên máy; xem lại tại Hoạt động khi kết nối trở lại.');}progress(q);}
   return q;
  }finally{active='';}
 }
 async function stop(id=active){if(id)return api({action:'stop',id});}
 // On its own line under the row, so a long message never squeezes the progress bar.
 function showError(button,message){
  const row=button.closest('.queue-progress-row');
  row.parentElement.querySelector('.queue-error')?.remove();
  if(!message)return;
  const line=document.createElement('p');line.className='queue-error';line.setAttribute('role','alert');line.textContent=message;row.after(line);
 }
 const appliedRequests = new WeakMap();
 const renderedQueues = new WeakMap();
 let requestNumber = 0;

 async function render(host) {
  if (!host?.isConnected) return;
  const request = ++requestNumber;
  const response = await fetch('/api/work-queue');
  const d = await response.json();
  if (!host.isConnected || request < (appliedRequests.get(host) || 0)) return;
  if (!response.ok) throw Error(d.error);
  appliedRequests.set(host, request);

  let target = host.querySelector('#unifiedQueues');
  if (!target) {
   target = document.createElement('section');
   target.id = 'unifiedQueues';
   host.prepend(target);
  }
  const priority={running:0,queued:1,interrupted:2,paused:3,completed:4,cancelled:5},items=[...d.items].sort((a,b)=>(priority[a.status]??9)-(priority[b.status]??9)),activeCount=items.filter(q=>['queued','running','interrupted'].includes(q.status)).length,visibleItems=showAll?items:[...items.filter(q=>!['completed','cancelled'].includes(q.status)),...items.filter(q=>['completed','cancelled'].includes(q.status)).slice(0,2)],hiddenCount=items.length-visibleItems.length;const markup=`<header class="queue-section-header"><div><p class="eyebrow">LÔ XỬ LÝ NỀN</p><h2>${activeCount?`${activeCount} lô đang hoạt động`:'Không có lô đang chạy'}</h2><p>Có thể đóng ứng dụng; tiến độ được lưu sau mỗi ảnh.</p></div>${items.length?`<span class="queue-total">${items.length} lô gần đây</span>`:''}</header>`+(!items.length?'<div class="queue-empty"><span aria-hidden="true">✓</span><strong>Hàng đợi đang trống</strong><p>Lô ảnh mới sẽ xuất hiện tại đây.</p></div>':`<div class="queue-grid">${visibleItems.map(q=>{const completed=q.items.filter(i=>i.status==='completed').length,total=q.items.length,failed=q.items.filter(i=>i.status==='failed').length,percent=total?Math.round(completed/total*100):0,open=expanded.has(q.id);return `<article class="queue-card" data-queue-status="${esc(q.status)}"><div class="queue-kind-icon" aria-hidden="true">${q.status==='completed'?'✓':q.status==='running'?'↻':q.status==='cancelled'?'×':'◷'}</div><div class="queue-card-content"><header class="queue-card-header"><div><strong>${esc(q.name)}</strong><small>${completed}/${total} mục hoàn tất${failed?` · ${failed} cần thử lại`:''}</small></div><span class="queue-status">${esc(queueLabels[q.status]||q.status)}</span></header><div class="queue-progress-row"><progress value="${completed}" max="${total||1}" aria-label="${completed} trên ${total} mục hoàn tất"></progress><span>${percent}%</span><div class="queue-actions">${['running','queued'].includes(q.status)?`<button class="danger" data-queue-stop="${q.id}" ${q.stopRequested?'disabled':''}>${q.stopRequested?'Đang dừng sau ảnh hiện tại':'Dừng an toàn'}</button>`:!['completed','cancelled'].includes(q.status)?`<button class="primary" data-queue-run="${q.id}">${failed?'Thử lại':'Tiếp tục'}</button>`:''}<button data-queue-detail="${q.id}" aria-expanded="${open}">${open?'Thu gọn':'Chi tiết'}</button>${['paused','completed','cancelled'].includes(q.status)?`<button data-queue-delete="${q.id}" aria-label="Xóa ${esc(q.name)} khỏi lịch sử">Xóa</button>`:''}</div></div><div class="queue-items" data-queue-items="${q.id}" ${open?'':'hidden'}>${q.items.map(i=>`<div class="queue-item" data-item-status="${esc(i.status)}"><span class="queue-item-dot" aria-hidden="true"></span><div><strong>${esc(i.name)}</strong><small>${esc(itemLabels[i.status]||i.status)}${i.error?' · '+esc(i.error):''}</small></div>${i.result?.url?`<a href="${esc(i.result.url)}" download="${esc(i.result.filename||i.name)}">Tải ảnh</a>`:''}</div>`).join('')}</div></div></article>`;}).join('')}</div>${hiddenCount||showAll&&items.length>2?`<button class="queue-show-all" data-queue-show-all>${showAll?'Thu gọn':`Xem thêm ${hiddenCount} lô cũ`}</button>`:''}`);
  if (renderedQueues.get(target) === markup) return;
  target.innerHTML = markup;
  renderedQueues.set(target, markup);
  for(const b of target.querySelectorAll('[data-queue-stop]'))b.onclick=async()=>{b.disabled=true;showError(b);
   try{await stop(b.dataset.queueStop);b.textContent='Đang dừng sau ảnh hiện tại';}
   catch(error){b.disabled=false;showError(b,error.message);}};
  for(const b of target.querySelectorAll('[data-queue-detail]'))b.onclick=()=>{const details=target.querySelector(`[data-queue-items="${b.dataset.queueDetail}"]`);details.hidden=!details.hidden;b.setAttribute('aria-expanded',String(!details.hidden));b.textContent=details.hidden?'Chi tiết':'Thu gọn';if(details.hidden)expanded.delete(b.dataset.queueDetail);else expanded.add(b.dataset.queueDetail);};
  for(const b of target.querySelectorAll('[data-queue-run]'))b.onclick=async()=>{b.disabled=true;showError(b);try{await run(b.dataset.queueRun,()=>render(host).catch(()=>{}));}catch(e){showError(b,e.message);}finally{if(b.isConnected)b.disabled=false;}};
  // A single task is listed here and among the jobs; deleting it removes both.
  for(const b of target.querySelectorAll('[data-queue-delete]'))b.onclick=async()=>{const q=items.find(item=>item.id===b.dataset.queueDelete);b.disabled=true;await global.JobHistory.removeOne({...(q.requestKey?{jobId:q.requestKey}:{batchId:q.id}),name:q.name,unfinished:q.status==='paused'});b.disabled=false;};
  target.querySelector('[data-queue-show-all]')?.addEventListener('click',()=>{showAll=!showAll;render(host).catch(()=>{});});
 }
 async function characterBatch(rows,progress){const q=await create('character','Tư thế & biểu cảm · '+rows.length+' ảnh',rows.map(r=>({name:r.name,payload:r.request,jobId:r.jobId})));return run(q.id,state=>{state.items.forEach((i,n)=>{rows[n].jobId=i.jobId;rows[n].status=i.error||({pending:'Chờ xử lý',running:'Đang xử lý',completed:'Hoàn tất',failed:'Cần thử lại',cancelled:'Đã hủy'}[i.status]);if(i.result?.results)rows[n].results=i.result.results;});progress(state);});}

 global.WorkQueue={create,run,stop,render,characterBatch,active:()=>active};
})(window);
