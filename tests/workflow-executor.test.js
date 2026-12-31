const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),crypto=require('node:crypto');
const {createQueueStore}=require('../apps/local-api/repositories/work-queue-store'),{createRunner}=require('../apps/local-api/queue/work-queue-runner');
async function fixture(fn){const root=await fs.mkdtemp(path.join(os.tmpdir(),'atelier-executor-'));const runners=[];try{const store=createQueueStore(root),calls=[];function runner(ai){const r=createRunner(root,{store,manualStore:{},renderer:{stop(){},available:()=>true},ai:async(route,body)=>{calls.push({route,body});return ai(route,body);},pollMs:5});runners.push(r);return r;}await fn({root,store,calls,runner});}finally{for(const r of runners)await r.stop();assert(root.startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true});}}
async function queue(store,items=[{name:'A',payload:{}}]){const q=await store.action({action:'create',kind:'character',items});await store.action({action:'start',id:q.id});return q;}
test('server recovers completed AI output without generating again',()=>fixture(async({store,runner,calls})=>{const q=await queue(store,[{name:'A',jobId:'known-job',payload:{}}]);await runner(async()=>({status:'completed',results:[{file:'existing.png'}]})).tick();const done=await store.get(q.id);assert.equal(done.status,'completed');assert.equal(done.items[0].result.results[0].file,'existing.png');assert.deepEqual(calls.map(c=>c.route),['/job-status']);}));
test('two server instances share one leader and never execute a queue twice',()=>fixture(async({store,runner,calls})=>{const q=await queue(store);const ai=async()=>{await new Promise(r=>setTimeout(r,30));return {results:[{file:'new.png'}]};};await Promise.all([runner(ai).tick(),runner(ai).tick()]);assert.equal((await store.get(q.id)).status,'completed');assert.equal(calls.length,1);assert.equal(calls[0].body.jobId,'character-'+q.items[0].id);}));
test('server reconnects to a running AI request after network loss',()=>fixture(async({store,runner,calls})=>{let polls=0;const q=await queue(store);await runner(async route=>{if(route==='/character-render')throw Object.assign(Error('Lost socket'),{code:'AI_CONNECTION'});if(++polls===1)throw Object.assign(Error('Offline'),{code:'AI_CONNECTION'});return polls===2?{status:'running'}:{status:'completed',results:[{file:'once.png'}]};}).tick();assert.equal((await store.get(q.id)).status,'completed');assert.equal(calls.filter(c=>c.route==='/character-render').length,1);}));
test('unknown previous request pauses without submitting a duplicate',()=>fixture(async({store,runner,calls})=>{const q=await queue(store,[{name:'A',jobId:'unknown-job',payload:{}},{name:'B',payload:{}}]);await runner(async()=>({status:'unknown'})).tick();const done=await store.get(q.id);assert.equal(done.status,'paused');assert.equal(done.items[0].status,'failed');assert.equal(done.items[1].status,'pending');assert.equal(calls.length,1);}));
test('interrupted AI request uses persisted resume path',()=>fixture(async({store,runner,calls})=>{const q=await queue(store,[{name:'A',jobId:'previous',payload:{}}]);await runner(async route=>route==='/job-status'?{status:'interrupted',resumable:true}:{results:[{file:'remaining.png'}]}).tick();assert.equal((await store.get(q.id)).status,'completed');assert.deepEqual(calls.map(c=>c.route),['/job-status','/resume-job']);}));
test('stop finishes current image, resume skips already completed images',()=>fixture(async({store,runner,calls})=>{const q=await queue(store,[{name:'A',payload:{}},{name:'B',payload:{}}]);const r=runner(async()=>{if(calls.length===1)await store.action({action:'stop',id:q.id});return {results:[{file:'done.png'}]};});await r.tick();let state=await store.get(q.id);assert.equal(state.status,'paused');assert.deepEqual(state.items.map(i=>i.status),['completed','pending']);await store.action({action:'start',id:q.id});await r.tick();assert.equal((await store.get(q.id)).status,'completed');assert.equal(calls.length,2);}));
test('durable requested queue recovers after a dead owner lease expires',()=>fixture(async({root,store,runner,calls})=>{const q=await queue(store),owner=crypto.randomUUID();await store.action({action:'claim',id:q.id,owner});await store.action({action:'item',id:q.id,owner,itemId:q.items[0].id,status:'running',jobId:'persisted-job',checkpoint:{submitted:true}});const saved=await store.get(q.id);saved.leaseUntil=Date.now()-1;await fs.writeFile(path.join(root,'workspace/work-queue',q.id+'.json'),JSON.stringify(saved));await runner(async()=>({status:'completed',results:[{file:'recovered.png'}]})).tick();assert.equal((await store.get(q.id)).status,'completed');assert.equal(calls[0].route,'/job-status');}));
test('stop before claim cannot be undone by a stale scheduler selection',()=>fixture(async({store})=>{const q=await queue(store);await store.action({action:'stop',id:q.id});await assert.rejects(store.action({action:'claim',id:q.id,owner:crypto.randomUUID()}),/dừng/);}));

test('a transient Windows commit failure never repeats inference',()=>fixture(async({store,runner,calls})=>{
 const q=await queue(store),action=store.action;
 let failures=0;
 store.action=async body=>{
  if(body.action==='item'&&body.status==='completed'&&failures++===0)
   throw Object.assign(Error('busy'),{code:'EPERM'});
  return action(body);
 };
 await runner(async()=>({results:[{file:'once.png'}]})).tick();
 assert.equal((await store.get(q.id)).status,'completed');
 assert.equal(calls.length,1);
 assert.equal(failures,2);
}));

test('delayed registration after lost submit is polled without resubmitting',()=>fixture(async({store,runner,calls})=>{
 const q=await queue(store);
 let polls=0;
 await runner(async route=>{
  if(route==='/character-render')throw Object.assign(Error('offline'),{code:'AI_CONNECTION'});
  return ++polls<3?{status:'unknown'}:{status:'completed',results:[{file:'registered.png'}]};
 }).tick();
 assert.equal((await store.get(q.id)).status,'completed');
 assert.equal(calls.filter(c=>c.route==='/character-render').length,1);
}));
