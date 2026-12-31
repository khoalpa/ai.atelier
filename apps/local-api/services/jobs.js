'use strict';
// Dependencies: JOBS_DIR, fs, parseJson, path, send
module.exports = function createJobs(deps) {
const metadata=require('../../../packages/storage/metadata');
const {queueId}=require('../task-coordinator');
const {tasks}=require('../../../packages/contracts/jobs');
// Only one job at a time needs these; /api/tasks/<jobId> returns the full record.
const DETAILS=['response','promptHistory','events'];
// Finished records hold megabytes of images. SQLite dates every write, so each version is read once.
const summaries=new Map();
const isJob=name=>name.endsWith('.json')&&!name.endsWith('.request.json')&&!name.endsWith('.checkpoint.json');
const embedded=value=>typeof value==='string'&&value.startsWith('data:');
function withoutImages(value){
  if(Array.isArray(value))return value.filter(item=>!embedded(item)).map(withoutImages);
  if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([,item])=>!embedded(item)).map(([key,item])=>[key,withoutImages(item)]));
  return value;
}
function rows(directory){return metadata.index(directory)||metadata.entries(directory).map(name=>({name}));}
function summary(directory,row,build){
  const file=deps.path.join(directory,row.name),saved=summaries.get(file);
  if(row.updatedAt&&saved?.updatedAt===row.updatedAt&&saved.status===row.status)return saved.value;
  const value=build(file);
  if(row.updatedAt&&value)summaries.set(file,{updatedAt:row.updatedAt,status:row.status,value});
  return value;
}
function jobSummary(row){
  try{return summary(deps.JOBS_DIR,row,file=>withoutImages(metadata.readWithout(file,DETAILS,null)));}catch{return null;}
}
function queueSummary(directory,row){
  return summary(directory,row,file=>{
    const q=metadata.read(file,null);if(!q)return null;
    const item=q.requestKey?q.items[0]:null,task=tasks[q.kind];
    return {requestKey:q.requestKey,status:q.status,job:item&&{jobId:q.requestKey,taskType:task?.taskType||q.kind,status:q.status==='paused'?'interrupted':q.status,stage:item.checkpoint?.submitted?'preparing':'queued',updatedAt:q.updatedAt,createdAt:q.createdAt,results:withoutImages(item.result?.results||[]),resumable:q.status==='paused',resumeMode:task?.resume,queueId:q.id}};
  });
}
function listJobs() {
  const items=rows(deps.JOBS_DIR).filter(row=>isJob(row.name)).map(jobSummary).filter(Boolean);
  const known=new Map(items.map((item,index)=>[item.jobId,index])),directory=deps.path.join(deps.ROOT,'workspace/work-queue');
  const names=new Map(items.map(item=>[queueId(String(item.jobId))+'.json',item.jobId]));
  for(const row of rows(directory).filter(row=>row.name.endsWith('.json'))){
    // The queue of a listed job repeats its images. Its status alone is enough here.
    const q=row.status&&names.has(row.name)?{requestKey:names.get(row.name),status:row.status}:queueSummary(directory,row);
    if(!q?.requestKey)continue;
    const position=known.get(q.requestKey);
    if(position===undefined){items.push(q.job);continue;}
    // Cancelled while the AI service was away: its own record still says the job is active.
    if(q.status==='cancelled'&&['running','cancelling','interrupted'].includes(items[position].status))items[position]={...items[position],status:'cancelled',stage:'cancelled',resumable:false};
  }
  return items.sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
}

// Reading a long history for the first time takes about a second. Do it in small steps after start-up.
async function warmJobs(){
  for(const row of rows(deps.JOBS_DIR).filter(row=>row.updatedAt&&isJob(row.name))){
    jobSummary(row);
    await new Promise(resolve=>setImmediate(resolve));
  }
}

async function cleanupJobs(req, res) {
  try {
    const body = await deps.parseJson(req, 1024 * 1024);
    const retentionDays = Math.max(1, Math.min(365, Number(body.retentionDays || 14)));
    const cutoff = Date.now() - retentionDays * 86400000;
    const candidates = listJobs().filter((job) => ['completed', 'cancelled'].includes(job.status) && Date.parse(job.updatedAt || 0) < cutoff);
    const files = [];
    for (const job of candidates) {
      const safeId = String(job.jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
      for (const suffix of ['.json', '.request.json', '.checkpoint.json']) {
        const target = deps.path.join(deps.JOBS_DIR, safeId + suffix);
        if (safeId && metadata.exists(target)) files.push(target);
      }
      const queue=deps.path.join(deps.ROOT,'workspace/work-queue',queueId(safeId)+'.json');
      if(safeId&&metadata.exists(queue))files.push(queue);
    }
    if (body.confirm === true) for (const target of files) metadata.remove(target);
    deps.send(res, 200, JSON.stringify({ ok: true, dryRun: body.confirm !== true, retentionDays, jobCount: candidates.length, fileCount: files.length }));
  } catch (error) { deps.send(res, 400, JSON.stringify({ ok: false, error: error.message })); }
}
return {get listJobs(){return listJobs;},set listJobs(value){listJobs=value;},
get warmJobs(){return warmJobs;},set warmJobs(value){warmJobs=value;},
get cleanupJobs(){return cleanupJobs;},set cleanupJobs(value){cleanupJobs=value;}};
};
