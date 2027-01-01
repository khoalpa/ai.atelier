// Deletes saved work from the Activity page. Result images are separate files and always stay.
(function(global){
  'use strict';
  const OUTDATED='Studio đang chạy bản cũ nên chưa xóa được lịch sử. Khi hàng đợi rảnh, hãy khởi động lại Studio rồi thử lại.';
  const KEPT='Ảnh đã tạo vẫn được giữ. Không thể hoàn tác.';
  const NOTICE_MS=8000;
  let notice=null,noticeTimer=null,dialog=null;

  async function request(body){
    const response=await fetch('/api/jobs/delete',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    // An older web server answers an unknown POST with 405.
    if([404,405].includes(response.status))throw new Error(OUTDATED);
    const result=await response.json().catch(()=>({}));
    if(!response.ok||!result.ok)throw new Error(result.error||'Không thể xóa lịch sử tác vụ.');
    return result;
  }
  const number=value=>Number(value).toLocaleString('vi-VN');
  function size(bytes){
    if(bytes<1024*1024)return number(Math.max(1,Math.round(bytes/1024)))+' KB';
    return (bytes/1024/1024).toLocaleString('vi-VN',{maximumFractionDigits:1})+' MB';
  }
  const describe=({jobCount,batchCount})=>[jobCount&&number(jobCount)+' tác vụ',batchCount&&number(batchCount)+' lô'].filter(Boolean).join(' và ');

  // Outside the page, which is rebuilt on every change and can be scrolled to any card.
  function tell(text,error=false){
    if(!notice){notice=document.createElement('p');notice.className='history-notice';notice.setAttribute('role','status');document.body.append(notice);}
    notice.textContent=text;notice.classList.toggle('is-error',error);
    clearTimeout(noticeTimer);noticeTimer=setTimeout(()=>{notice.textContent='';},NOTICE_MS);
  }

  async function remove(body){
    const app=global.AtelierApp,result=await request({...body,confirm:true});
    if(result.jobIds.includes(app?.activeJobId))app.setActiveJob('');
    global.dispatchEvent(new CustomEvent('atelier:jobs-deleted',{detail:result.jobIds}));
    const count=describe(result);
    tell(count?`Đã xóa ${count} khỏi lịch sử. Ảnh đã tạo vẫn được giữ.`:'Mục này không còn trong lịch sử.');
    await app?.loadJobsOverview(true);
    return result;
  }

  // target: {jobId} or {batchId}. Resolves to true once the work is gone.
  async function removeOne({jobId,batchId,name='',unfinished=false}){
    const question=batchId?'Xóa lô này và các tác vụ trong lô khỏi lịch sử?':'Xóa tác vụ này khỏi lịch sử?';
    const warning=unfinished?`${batchId?'Lô':'Tác vụ'} chưa hoàn tất. Sau khi xóa sẽ không thể tiếp tục.\n`:'';
    if(!global.confirm([question,'',[name,jobId].filter(Boolean).join(' · '),warning+KEPT].join('\n')))return false;
    try{await remove(batchId?{batchIds:[batchId]}:{jobIds:[jobId]});return true;}
    catch(error){tell(error.message,true);return false;}
  }

  function build(){
    dialog=document.createElement('dialog');dialog.className='history-delete-dialog';dialog.setAttribute('aria-labelledby','historyDeleteTitle');
    dialog.innerHTML=`<form method="dialog"><h2 id="historyDeleteTitle">Xóa lịch sử tác vụ</h2>
      <p>Ảnh đã tạo vẫn được giữ. Tác vụ đang chạy, đang chờ hoặc gián đoạn không bị xóa.</p>
      <fieldset><legend>Loại tác vụ</legend>
        <label><input type="checkbox" name="status" value="completed" checked>Hoàn tất</label>
        <label><input type="checkbox" name="status" value="failed" checked>Lỗi</label>
        <label><input type="checkbox" name="status" value="cancelled" checked>Đã hủy</label>
      </fieldset>
      <label>Thời gian<select name="age"><option value="0">Tất cả</option><option value="7">Cũ hơn 7 ngày</option><option value="14">Cũ hơn 14 ngày</option><option value="30">Cũ hơn 30 ngày</option></select></label>
      <p class="history-delete-summary" role="status"></p>
      <div class="button-row"><button type="submit">Đóng</button><button type="button" class="danger" data-history-confirm disabled>Xóa</button></div></form>`;
    const form=dialog.querySelector('form'),summary=dialog.querySelector('.history-delete-summary'),confirm=dialog.querySelector('[data-history-confirm]');
    let latest=0,plan=null,deleting=false;
    function say(text,error=false){summary.textContent=text;summary.classList.toggle('is-error',error);}
    async function preview(){
      const current=++latest,statuses=[...form.querySelectorAll('[name=status]:checked')].map(input=>input.value),olderThanDays=Number(form.elements.age.value);
      plan=null;confirm.disabled=true;confirm.textContent='Xóa';
      if(!statuses.length)return say('Chọn ít nhất một loại tác vụ.');
      say('Đang tính…');
      try{
        const result=await request({statuses,olderThanDays});if(current!==latest)return;
        const count=describe(result),kept=result.skipped?` Giữ lại ${number(result.skipped)} tác vụ chưa dừng hẳn hoặc thuộc lô chưa hoàn tất.`:'';
        if(!count)return say('Không có tác vụ phù hợp.'+kept);
        // asOf keeps work that finishes while this dialog is open.
        plan={statuses,olderThanDays,asOf:result.asOf};
        say(`Sẽ xóa ${count} (${size(result.bytes)} dữ liệu). Không thể hoàn tác.${kept}`);
        confirm.textContent='Xóa '+count;confirm.disabled=false;
      }catch(error){if(current===latest)say(error.message,true);}
    }
    form.addEventListener('change',preview);
    confirm.addEventListener('click',async()=>{
      if(!plan||deleting)return;
      deleting=true;latest++;for(const control of form.elements)control.disabled=true;say('Đang xóa…');
      try{await remove(plan);dialog.close();}
      catch(error){say(error.message,true);}
      finally{deleting=false;plan=null;for(const control of form.elements)control.disabled=control===confirm;}
    });
    dialog.addEventListener('cancel',event=>{if(deleting)event.preventDefault();});
    // The page behind may have been rebuilt, and the button that opened the dialog with it.
    dialog.addEventListener('close',()=>{document.querySelector('[data-history-delete]')?.focus({preventScroll:true});});
    dialog.preview=preview;document.body.append(dialog);
  }
  function open(){if(!dialog)build();dialog.showModal();dialog.preview();}

  // Runs after the page is built and its search index read: a button saying "Xóa" on
  // every card would otherwise make each of them match a search for that word.
  function mount(root,jobs){
    root.querySelector('[data-history-delete]')?.addEventListener('click',open);
    root.querySelectorAll('.jobs-list .job-card').forEach((card,index)=>{
      const job=jobs[index];if(['queued','running','cancelling'].includes(job.status))return;
      const button=document.createElement('button');button.type='button';button.textContent='Xóa';button.dataset.jobDelete=job.jobId;
      button.setAttribute('aria-label',`Xóa tác vụ ${job.jobId} khỏi lịch sử`);
      button.addEventListener('click',async()=>{
        const visible=()=>[...root.querySelectorAll('.jobs-list .job-card:not([hidden]) [data-job-delete]')];
        const position=visible().indexOf(button);button.disabled=true;
        const removed=await removeOne({jobId:job.jobId,name:card.querySelector('.job-head strong')?.textContent,unfinished:job.status==='interrupted'});
        button.disabled=false;
        if(removed){const rest=visible();(rest[position]||rest.at(-1)||root.querySelector('[data-history-search]'))?.focus({preventScroll:true});}
      });
      card.querySelector('.job-foot>div').append(button);
    });
  }
  global.JobHistory={mount,open,removeOne};
})(window);
