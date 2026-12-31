'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const {acquire}=require('../../../packages/runtime/process-lock'), Core=require('../../../packages/editor-core/document'),Export=require('../../../packages/editor-core/export');
const contracts=require('../../../packages/contracts/jobs');
const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
// Failed polls tolerated before the queue is handed back; covers a service that is only restarting.
const MAX_OUTAGES=5;
// Not a failure of the item: it goes back to the queue and continues from its checkpoint.
const postponed=(offline,unsent=false)=>Object.assign(Error('Chưa kết nối được dịch vụ AI.'),{code:'POSTPONED',offline,unsent});
function createRunner(root,{store,manualStore,renderer,ai,canRun=()=>true,pollMs=1000}) {
  const owner=crypto.randomUUID();let release=null,timer=null,busy=false,stopped=false,active='',lastError='',aiOffline=false;
  async function savedOutput(item,project,spec){
    const directory=path.join(root,'workspace/outputs/manual',item.id);let meta;
    try{meta=JSON.parse(await fs.readFile(path.join(directory,'metadata.json'),'utf8'));}catch(e){if(e.code==='ENOENT')return null;throw e;}
    const ext=spec?({'image/png':'png','image/jpeg':'jpg','image/webp':'webp'}[spec.format]):'png',file=path.join(directory,'result.'+ext);
    if(meta.projectId!==project.id||meta.revision!==project.revision||crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex')!==meta.sha256)throw Error('Ảnh đã xuất không khớp công việc. Cần kiểm tra trước khi tiếp tục.');
    return {url:`/outputs/manual/${item.id}/result.${ext}`,width:meta.width,height:meta.height,projectId:project.id,revision:project.revision,filename:meta.displayName};
  }
  async function renderItem(item,kind){
    const p=item.payload;let project,spec;
    if(kind==='export'&&p.projectId)project=await manualStore.load(p.projectId,p.revision);
    else {const doc=Core.create(p.asset);if(kind==='manual-color')doc.adjustments=p.adjustments;project=await manualStore.save({creationKey:item.id,name:item.name,document:doc});}
    if(kind==='export')spec=Export.validate(p.spec);
    const previous=await savedOutput(item,project,spec);if(previous)return previous;
    const data=await renderer.render(project.document,spec);
    const output=await manualStore.exportImage({id:project.id,revision:project.revision,exportId:item.id,data,spec,name:item.name,index:p.index});
    return {...output,filename:spec?Export.filename(item.name,spec,output,p.index):item.name.replace(/\.[^.]+$/,'')+'-chinh-mau.png'};
  }
  async function executeAI(id,item,checkpoint,kind){
    const jobId=item.jobId||item.checkpoint?.jobId||item.payload?.jobId||kind+'-'+item.id;
    const definition=contracts.tasks[kind];if(!definition)throw Error('Loại tác vụ không được hỗ trợ.');
    const stopRequested=async()=>(await store.get(id)).stopRequested;
    async function recover(submitted=!!item.checkpoint?.submitted){
      let misses=0, transient=0, outages=0;
      while(!stopped){
        let state;
        try{
          state=await ai('/job-status',{jobId});
          transient=0;outages=0;
        }catch(error){
          if(error.code==='AI_CONNECTION'){
            if(++outages>=MAX_OUTAGES||await stopRequested())throw postponed(true);
            await delay(pollMs);
            continue;
          }
          if(!['ECONNRESET','ETIMEDOUT','ECONNREFUSED','EPIPE','UND_ERR_SOCKET'].includes(error.cause?.code||error.code)||++transient>5)throw error;
          await delay(pollMs*transient);
          continue;
        }
        // A restarted service can expose the status endpoint before loading the checkpoint.
        if(state.status==='unknown'&&submitted&&++misses<5){
          await delay(pollMs*misses);
          continue;
        }
        if(state.status==='completed')return state.response||{ok:true,...state,results:state.results};
        if(['running','cancelling'].includes(state.status)){await delay(pollMs);continue;}
        if(state.status==='unknown')throw Error('Chưa xác nhận được lượt AI trước. Lô đã dừng để tránh tạo ảnh trùng.');
        if(state.resumable){
          // Stopped or cancelled during the outage: do not start the work again.
          if(await stopRequested())throw postponed(false);
          return submit('/resume-job',{jobId});
        }
        throw Error('Lượt AI trước đã dừng và không có điểm tiếp tục. Tạo lô mới sau khi kiểm tra kết quả.');
      }
      throw Error('Dịch vụ đang đóng.');
    }
    async function submit(route,body){
      try{return await ai(route,body);}
      catch(e){
        if(e.code!=='AI_CONNECTION')throw e;
        // A refused connection never delivered the request, so a new submission cannot duplicate it.
        if(e.refused)throw postponed(true,route===definition.route);
        await delay(pollMs);
        return recover(true);
      }
    }
    if(item.checkpoint?.submitted||item.jobId){
      return recover();
    }
    await checkpoint({jobId,submitted:true});
    return submit(definition.route,{...item.payload,jobId});
  }
  async function run(id){
    active=id;let heartbeat;
    try{
      let q=await store.action({action:'claim',id,owner});
      heartbeat=setInterval(()=>store.action({action:'heartbeat',id,owner}).catch(e=>{lastError=e.message;}),8000);
      for(const item of q.items){
        if(stopped) return;
        if(['completed','cancelled'].includes(item.status))continue;
        q=await store.get(id);if(q.stopRequested)break;
        const started=await store.action({action:'item',id,owner,itemId:item.id,status:'running'});
        if(started.status==='cancelled')return;
        try {
          const checkpoint=async value=>{await store.action({action:'item',id,owner,itemId:item.id,status:'running',checkpoint:value,jobId:value.jobId});};
          const result=contracts.tasks[q.kind]?await executeAI(id,item,checkpoint,q.kind):await renderItem(item,q.kind);
          if(stopped)return;
          // Retry the local commit only. Never repeat inference on a Windows sharing violation.
          for(let attempt=0;;attempt++){
            try{
              await store.action({action:'item',id,owner,itemId:item.id,status:'completed',result});
              break;
            }catch(error){
              if(!['EPERM','EACCES','EBUSY'].includes(error.code)||attempt>=4)throw error;
              await delay(40*(2**attempt));
            }
          }
        }catch(error){
          if(stopped)return;
          if(error.code==='POSTPONED'){
            aiOffline=error.offline;
            await store.action({action:'postpone',id,owner,itemId:item.id,unsent:error.unsent});
            return;
          }
          await store.action({action:'item',id,owner,itemId:item.id,status:'failed',error:error.message});break;
        }
      }
      if(!stopped)await store.action({action:'finish',id,owner});
    }finally{clearInterval(heartbeat);active='';}
  }
  async function aiReachable(){
    try{await ai('/job-status',{jobId:'connection-check'});return true;}
    catch(error){return error.code!=='AI_CONNECTION';}
  }
  async function tick(){if(busy||stopped)return;busy=true;try{
    if(!release)release=await acquire(path.join(root,'workspace/work-queue/runner.lock'));
    if(!release||!await canRun())return;
    const rows=await (store.schedulingRows?store.schedulingRows():store.list());const ready=rows.filter(q=>q.execution==='server'&&q.requested&&!q.stopRequested&&!['completed','cancelled'].includes(q.status)).sort((a,b)=>a.createdAt.localeCompare(b.createdAt));
    let next=ready[0];
    // While the AI service is away, local work such as exports does not wait behind AI jobs.
    if(next&&aiOffline&&contracts.tasks[next.kind]){
      aiOffline=!await aiReachable();
      if(aiOffline)next=ready.find(q=>!contracts.tasks[q.kind]);
    }
    if(next){lastError='';await run(next.id);}
  }catch(e){lastError=e.message;}finally{busy=false;}}
  function start(){if(timer)return;stopped=false;timer=setInterval(tick,pollMs);timer.unref();tick();}
  async function stop(){stopped=true;clearInterval(timer);timer=null;renderer.stop();if(release){await release();release=null;}}
  function status(){return {active,leader:Boolean(release),error:lastError,aiOffline,rendererReady:renderer.available(),background:true};}
  return {start,stop,tick,status};
}
module.exports={createRunner};
