'use strict';
// Dependencies: JOBS_DIR, ROOT, fs, parseJson, path, send, workQueue
module.exports = function createJobs(deps) {
const metadata=require('../../../packages/storage/metadata');
const {queueId}=require('../task-coordinator');
const {tasks}=require('../../../packages/contracts/jobs');
const {createSummaries,rows,withoutImages}=require('../repositories/record-summaries');
// Only one job at a time needs these; /api/tasks/<jobId> returns the full record.
const DETAILS=['response','promptHistory','events'];
const isJob=name=>name.endsWith('.json')&&!name.endsWith('.request.json')&&!name.endsWith('.checkpoint.json');
const jobs=createSummaries(file=>withoutImages(metadata.readWithout(file,DETAILS,null)));
function jobSummary(row){
  try{return jobs.get(deps.JOBS_DIR,row);}catch{return null;}
}
// Only queues whose job has no record of its own yet, and batches, which have no job.
const queues=createSummaries(file=>{
  const q=metadata.read(file,null);if(!q)return null;
  if(!q.requestKey)return {batch:{id:q.id,name:q.name,status:q.status,updatedAt:q.updatedAt,items:(q.items||[]).map(item=>({jobId:item.jobId||item.checkpoint?.jobId||item.payload?.jobId||'',status:item.status}))}};
  const item=q.items[0],task=tasks[q.kind];
  return {requestKey:q.requestKey,status:q.status,job:{jobId:q.requestKey,taskType:task?.taskType||q.kind,status:q.status==='paused'?'interrupted':q.status,stage:item.checkpoint?.submitted?'preparing':'queued',updatedAt:q.updatedAt,createdAt:q.createdAt,results:withoutImages(item.result?.results||[]),resumable:q.status==='paused',resumeMode:task?.resume,queueId:q.id}};
});
// The jobs as the lists show them, the batches, and what the deletion rules need to know.
function readHistory() {
  const items=rows(deps.JOBS_DIR).filter(row=>isJob(row.name)).map(jobSummary).filter(Boolean);
  const known=new Map(items.map((item,index)=>[item.jobId,index])),directory=deps.path.join(deps.ROOT,'workspace/work-queue');
  const recordStatus=new Map(items.map(item=>[item.jobId,item.status])),queueStatus=new Map(),batches=[];
  const names=new Map(items.map(item=>[queueId(String(item.jobId))+'.json',item.jobId]));
  for(const row of rows(directory).filter(row=>row.name.endsWith('.json'))){
    // The queue of a listed job repeats its images. Its status alone is enough here.
    const q=row.status&&names.has(row.name)?{requestKey:names.get(row.name),status:row.status}:queues.get(directory,row);
    if(!q)continue;
    if(!q.requestKey){batches.push(q.batch);continue;}
    queueStatus.set(q.requestKey,q.status);
    const position=known.get(q.requestKey);
    if(position===undefined){items.push(q.job);continue;}
    // Cancelled while the AI service was away: its own record still says the job is active.
    if(q.status==='cancelled'&&['running','cancelling','interrupted'].includes(items[position].status))items[position]={...items[position],status:'cancelled',stage:'cancelled',resumable:false};
  }
  items.sort((a,b)=>String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')));
  return {items,batches,recordStatus,queueStatus};
}
function listJobs() {return readHistory().items;}

async function warmJobs(){await jobs.warm(deps.JOBS_DIR,isJob);}

const FINISHED = ['completed', 'failed', 'cancelled'], ACTIVE = ['queued', 'running', 'cancelling'];
const DAY = 86400000;

// Why a job has to stay for now, or '' when it may be deleted.
function jobBlocker(job, history, batch = null) {
  if (ACTIVE.includes(job.status) || ACTIVE.includes(history.queueStatus.get(job.jobId)))
    return 'Tác vụ đang chờ hoặc đang chạy. Hãy dừng tác vụ trước khi xóa.';
  // Cancelled while the AI service was away. If it is still at work, it would save the record again.
  if (ACTIVE.includes(history.recordStatus.get(job.jobId)))
    return 'Dịch vụ AI chưa xác nhận đã dừng tác vụ này. Hãy khởi động lại dịch vụ AI rồi thử lại.';
  // An unfinished batch still needs the records of its unfinished images to continue.
  const owner = history.batches.find((other) => other !== batch && !FINISHED.includes(other.status) &&
    other.items.some((item) => item.jobId === job.jobId && item.status !== 'completed'));
  return owner ? `Tác vụ thuộc lô chưa hoàn tất “${owner.name}”. Hãy tiếp tục hoặc xóa lô đó.` : '';
}

// Jobs and batches named by the user. One that has to stay stops the whole request.
function namedHistory(history, { jobIds = [], batchIds = [] }) {
  for (const ids of [jobIds, batchIds])
    if (!Array.isArray(ids) || ids.length > 1000 || ids.some((id) => typeof id !== 'string'))
      throw Error('Danh sách tác vụ cần xóa không hợp lệ.');
  const chosen = new Set(), batches = history.batches.filter((batch) => batchIds.includes(batch.id));
  const choose = (job, batch) => {
    const reason = jobBlocker(job, history, batch);
    if (reason) throw Error(reason);
    chosen.add(job);
  };
  for (const batch of batches) {
    if (ACTIVE.includes(batch.status)) throw Error('Lô đang chờ hoặc đang chạy. Hãy dừng lô trước khi xóa.');
    for (const job of history.items) if (batch.items.some((item) => item.jobId === job.jobId)) choose(job, batch);
  }
  for (const job of history.items) if (jobIds.includes(job.jobId)) choose(job);
  return { jobs: [...chosen], batches, skipped: 0 };
}

// Finished work of the chosen statuses, last updated before the cutoff. Work that has to stay is only counted.
function finishedHistory(history, statuses, cutoff) {
  const matches = (item) => statuses.includes(item.status) && Date.parse(item.updatedAt || 0) <= cutoff;
  const found = history.items.filter(matches), jobs = found.filter((job) => !jobBlocker(job, history));
  return { jobs, batches: history.batches.filter(matches), skipped: found.length - jobs.length };
}

// Result images are separate files and always stay.
function historyFiles({ jobs, batches }) {
  const queues = deps.path.join(deps.ROOT, 'workspace/work-queue'), files = [];
  for (const job of jobs) {
    const safeId = String(job.jobId || '').replace(/[^a-zA-Z0-9_-]/g, '');
    if (!safeId) continue;
    for (const suffix of ['.json', '.request.json', '.checkpoint.json']) files.push(deps.path.join(deps.JOBS_DIR, safeId + suffix));
    files.push(deps.path.join(queues, queueId(String(job.jobId)) + '.json'));
  }
  for (const batch of batches) files.push(deps.path.join(queues, batch.id + '.json'));
  return files.map((file) => ({ file, bytes: metadata.size(file) })).filter(({ bytes }) => bytes !== null);
}

async function removeHistory(select, confirmed) {
  const run = () => {
    const selection = select(readHistory()), files = historyFiles(selection);
    if (confirmed) metadata.removeAll(files.map(({ file }) => file));
    return {
      dryRun: !confirmed, jobCount: selection.jobs.length, batchCount: selection.batches.length,
      fileCount: files.length, bytes: files.reduce((sum, { bytes }) => sum + bytes, 0), skipped: selection.skipped,
      jobIds: selection.jobs.map((job) => job.jobId),
    };
  };
  return confirmed ? deps.workQueue.exclusive(run) : run();
}

// Without confirm: true this only reports what would go. Sending its asOf back with the
// confirmation keeps work that finished in the meantime.
async function deleteJobs(req, res) {
  try {
    const body = await deps.parseJson(req, 1024 * 1024), now = Date.now();
    let select, asOf;
    if (body.jobIds || body.batchIds) select = (history) => namedHistory(history, body);
    else {
      const { statuses, olderThanDays } = body;
      if (!Array.isArray(statuses) || !statuses.length || statuses.some((status) => !FINISHED.includes(status)))
        throw Error('Chọn ít nhất một loại tác vụ đã kết thúc.');
      if (!Number.isInteger(olderThanDays) || olderThanDays < 0 || olderThanDays > 3650) throw Error('Khoảng thời gian không hợp lệ.');
      const until = body.asOf === undefined ? now : Date.parse(body.asOf);
      if (!(until <= now)) throw Error('Thời điểm xem trước không hợp lệ.');
      asOf = new Date(until).toISOString();
      select = (history) => finishedHistory(history, statuses, until - olderThanDays * DAY);
    }
    deps.send(res, 200, JSON.stringify({ ok: true, asOf, ...await removeHistory(select, body.confirm === true) }));
  } catch (error) { deps.send(res, 400, JSON.stringify({ ok: false, error: error.message })); }
}

async function cleanupJobs(req, res) {
  try {
    const body = await deps.parseJson(req, 1024 * 1024);
    const retentionDays = Math.max(1, Math.min(365, Number(body.retentionDays || 14)));
    const cutoff = Date.now() - retentionDays * DAY;
    const { jobIds, ...result } = await removeHistory(
      (history) => finishedHistory(history, ['completed', 'cancelled'], cutoff), body.confirm === true);
    deps.send(res, 200, JSON.stringify({ ok: true, retentionDays, ...result }));
  } catch (error) { deps.send(res, 400, JSON.stringify({ ok: false, error: error.message })); }
}
return {get listJobs(){return listJobs;},set listJobs(value){listJobs=value;},
get warmJobs(){return warmJobs;},set warmJobs(value){warmJobs=value;},
get deleteJobs(){return deleteJobs;},set deleteJobs(value){deleteJobs=value;},
get cleanupJobs(){return cleanupJobs;},set cleanupJobs(value){cleanupJobs=value;}};
};
