const assert = require('node:assert/strict');
const createJobs = require('../apps/web/core/jobs');
const rendered = [];
global.window = {};
global.localStorage = { removeItem() {} };
const jobs = createJobs({$: () => ({}), setMessage() {}}).bindings;
jobs.activeJobId = 'outpaint-current';
jobs.activityState = {jobId: jobs.activeJobId, taskType:'outpaint', status:'running', stage:'preparing'};
jobs.renderActivity = state => rendered.push(state);
jobs.applyJobState({ok:true, status:'unknown'});
assert.equal(rendered.length, 0, 'unregistered job must not replace the preparing state');
jobs.applyJobState({ok:true, jobId:'outpaint-previous', status:'completed'});
assert.equal(jobs.activeJobId, 'outpaint-current', 'late events must not clear the current job');
jobs.applyJobState({ok:true, jobId:'outpaint-current', status:'failed', stage:'failed', error:'Endpoint unavailable'});
assert.equal(rendered[0].taskType, 'outpaint', 'early errors retain the task type and inline error display');
assert.equal(rendered[0].error, 'Endpoint unavailable');
assert.equal(jobs.activeJobId, '');

require('node:test')('cancel retries after disconnect and respects a concurrent completion',async()=>{
 const elements={},messages=[];
 const view=createJobs({$:id=>elements[id]??={},setMessage:text=>messages.push(text)}).bindings;
 view.activeJobId='late-cancel';
 view.activityState={jobId:view.activeJobId,status:'running'};
 view.renderActivity=state=>rendered.push(state);
 const original=global.fetch;
 try{
  global.fetch=async()=>{throw Error('offline');};
  await assert.rejects(view.cancelActiveJob(),/offline/);
  assert.equal(elements.cancelJobButton.disabled,false);
  assert.equal(elements.activityCancel.disabled,false);
  global.fetch=async()=>({ok:true,json:async()=>({ok:true,status:'completed',jobId:'late-cancel'})});
  await view.cancelActiveJob();
  assert.equal(view.activeJobId,'');
  assert.equal(rendered.at(-1).cancelRequested,false);
  assert.match(messages.at(-1),/đã hoàn tất/);
 }finally{global.fetch=original;}
});
