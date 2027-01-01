const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

test('activity polling preserves unchanged DOM',()=>{
  const jobs=fs.readFileSync(path.join(__dirname,'../apps/web/core/jobs.js'),'utf8');

  assert.match(jobs,/async function loadJobsOverview\(force=false\)/);
  assert.match(jobs,/root\.dataset\.jobsSignature===signature/);
  assert.match(jobs,/loadJobsOverview\(true\)/);

});

test('active job clock and repeated state preserve unchanged subtrees',()=>{
  const jobs=fs.readFileSync(path.join(__dirname,'../apps/web/core/jobs.js'),'utf8');
  const quality=fs.readFileSync(path.join(__dirname,'../apps/web/features/quality-learning.js'),'utf8');
  assert.match(jobs,/activityClockTimer=setInterval\(refreshActivityClock,1000\)/);
  assert.doesNotMatch(jobs,/activityClockTimer=setInterval\(\(\)=>activityState&&renderActivity/);
  assert.match(jobs,/liveContent\.dataset\.renderSignature===renderSignature/);
  assert.match(jobs,/timeline\.dataset\.renderSignature!==timelineSignature/);
  assert.match(jobs,/resultsHost\.dataset\.renderSignature!==resultsSignature/);
  assert.match(jobs,/log\.dataset\.renderSignature!==logSignature/);
  assert.match(quality,/list\.dataset\.renderSignature !== listSignature/);
});
test('same count refreshes replaced files and versioned images without rewriting unchanged results', t => {
  const nodes = new Map();
  const get = id => {
    if (!nodes.has(id)) nodes.set(id, {
      dataset: {}, style: {}, classList: {toggle() {}}, getBoundingClientRect: () => ({}),
      writes: 0, set innerHTML(value) { this.html = value; this.writes++; }
    });
    return nodes.get(id);
  };
  global.window = {};
  t.after(() => { delete global.window; });
  const jobs = require('../apps/web/core/jobs')({
    $: get, outputUrl: file => '/outputs/' + file, renderRunPromptTraces() {}
  }).bindings;
  Object.assign(jobs, {STAGE_LABELS: {}, dismissedProgressJobs: new Set(), escapeHtml: String, formatDuration: String});
  const show = (file, updatedAt) => jobs.renderActivity({
    jobId: 'one', taskType: 'enhance', stage: 'done', status: 'completed', results: [{file, updatedAt}]
  });
  const results = get('activityResults');
  show('a.png', 1);
  show('a.png', 1);
  assert.equal(results.writes, 1);
  show('b.png', 1);
  assert.match(results.html, /b\.png\?v=1/);
  show('b.png', 2);
  assert.match(results.html, /b\.png\?v=2/);
  assert.equal(get('activityPreviewImage').src, '/outputs/b.png?v=2');
});

test('queue ignores late responses and preserves unchanged HTML after browser normalization', async () => {
  const pending = [];
  const context = {window: {}, fetch: () => new Promise(resolve => pending.push(resolve))};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/web/features/work-queue.js'), 'utf8'), context);
  const target = {writes: 0, set innerHTML(html) { this.writes++; this.html = html; },
    querySelectorAll: () => [], querySelector: () => null};
  const host = {isConnected: true, querySelector: () => target};
  const {render} = context.window.WorkQueue;
  const older = render(host);
  const newer = render(host);
  const empty = {ok: true, json: async () => ({items: []})};
  pending[1](empty);
  await newer;
  pending[0]({ok: true, json: async () => ({items: [{id:'old', status:'running', items:[]}]})});
  await older;
  const repeat = render(host);
  pending[2](empty);
  await repeat;
  assert.equal(target.writes, 1);
  assert.doesNotMatch(target.html, /data-queue-stop/);
});

test('batch actions share the row with the progress bar',async()=>{
  const q={id:'a',name:'Xóa vật thể',status:'paused',items:[{name:'a.png',status:'failed'}]};
  const context={window:{},fetch:async()=>({ok:true,json:async()=>({items:[q]})})};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../apps/web/features/work-queue.js'),'utf8'),context);
  const target={innerHTML:'',querySelectorAll:()=>[],querySelector:()=>null};
  await context.window.WorkQueue.render({isConnected:true,querySelector:()=>target});
  const row=target.innerHTML.match(/<div class="queue-progress-row">(.*?)<div class="queue-items"/)[1];
  assert.match(row,/<progress .*<div class="queue-actions">.*data-queue-run.*data-queue-detail.*data-queue-delete/);
});

test('stop waits for the server to finish the current image',async()=>{
  const states=[{status:'running'},{status:'running',stopRequested:true},{status:'paused'}];
  const context={window:{},setTimeout:fn=>fn(),fetch:async()=>({ok:true,json:async()=>({ok:true,queue:states.shift()})})};
  require('node:vm').runInNewContext(fs.readFileSync(path.join(__dirname,'../apps/web/features/work-queue.js'),'utf8'),context);
  const queue=context.window.WorkQueue;
  const final=await queue.run('demo',()=>assert.equal(queue.active(),'demo'));
  assert.equal(final.status,'paused');
  assert.equal(queue.active(),'');
});

test('history supports Vietnamese search, errors, refresh and reset',async()=>{
 const original={fetch:global.fetch,window:global.window,document:global.document};
 const control=dataset=>({dataset,classList:{toggle(){}},setAttribute(){},addEventListener(type,fn){this[type]=fn;},focus(){},setSelectionRange(){}});
 const search=control(),reset=control(),count={},failed=control({jobFilter:'failed'});
 const cards=['attention','completed'].map(jobGroup=>control({jobGroup}));
 const root={dataset:{},querySelector:key=>({'[data-history-search]':search,'[data-history-reset]':reset,'[data-history-count]':count})[key],
  querySelectorAll:key=>({'[data-job-filter]':[failed],'[data-job-group]':cards})[key]||[]};
 try{
  global.window={};global.document={};
  global.fetch=async()=>({ok:true,json:async()=>({ok:true,jobs:[{jobId:'a',status:'failed',error:'Đường dẫn <ảnh>'},{jobId:'b',status:'completed'}]})});
  const view=require('../apps/web/core/jobs')({$:()=>root});
  view.initialize?.();
  const jobs=view.bindings;
  jobs.escapeHtml=value=>String(value).replaceAll('<','&lt;');
  jobs.STAGE_LABELS={};
  await jobs.loadJobsOverview();
  assert.match(root.innerHTML,/&lt;ảnh/);
  assert.match(root.innerHTML,/<div class="job-progress-row"><div class="job-progress"[^>]*><i [^>]*><\/i><\/div><strong>\d+%<\/strong><div class="job-actions"><\/div><\/div><p class="history-error">/);
  search.value='duong';search.input();
  assert.deepEqual(cards.map(c=>c.hidden),[false,true]);
  failed.click();await jobs.loadJobsOverview(true);
  assert.equal(search.value,'duong');
  search.value='';search.input();
  assert.equal(cards[1].hidden,true);
  reset.click();assert.equal(cards[1].hidden,false);
 }finally{Object.assign(global,original);}
});
