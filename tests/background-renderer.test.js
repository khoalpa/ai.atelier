const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),http=require('node:http'),{execFile}=require('node:child_process'),{promisify}=require('node:util');
const {createRenderer}=require('../apps/local-api/infrastructure/background-renderer'),{createStore}=require('../apps/local-api/repositories/manual-store'),{createQueueStore}=require('../apps/local-api/repositories/work-queue-store'),{createRunner}=require('../apps/local-api/queue/work-queue-runner'),C=require('../app/public/manual-core');
const ROOT=path.resolve(__dirname,'..'),execute=promisify(execFile),python=(process.env.ATELIER_TEST_PYTHON||path.join(ROOT,'.venv-sam2/Scripts/python.exe')),delay=ms=>new Promise(r=>setTimeout(r,ms));
test('real background renderer preserves pixels and recovers committed exports without duplicates',{timeout:90000},async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'atelier-render-'));let renderer,runner,server;
 try{
  const store=createStore(root,{python,script:path.join(ROOT,'scripts/manual-image-io.py')});
  const sourceFile=path.join(root,'source.png');await execute(python,['-c',"from PIL import Image;import sys;Image.new('RGBA',(32,24),(30,90,180,128)).save(sys.argv[1])",sourceFile],{windowsHide:true});
  const asset=await store.importAsset({data:'data:image/png;base64,'+(await fs.readFile(sourceFile)).toString('base64'),name:'source.png'});
  server=http.createServer(async(req,res)=>{try{const u=new URL(req.url,'http://localhost');if(u.pathname==='/api/background-render'){
   res.setHeader('Content-Type','application/json');if(req.method==='GET')return res.end(JSON.stringify({work:renderer.work(u.searchParams.get('token'))}));let bytes='';for await(const chunk of req)bytes+=chunk;renderer.complete(JSON.parse(bytes));return res.end('{"ok":true}');
  }const file=u.pathname.startsWith('/manual-assets/')?path.join(store.assets,path.basename(u.pathname)):path.join(ROOT,'app/public',path.basename(u.pathname));res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript':file.endsWith('.html')?'text/html':'image/png');res.end(await fs.readFile(file));}catch(e){res.writeHead(400);res.end(e.message);}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));renderer=createRenderer(root,'http://127.0.0.1:'+server.address().port,{timeoutMs:30000});
  async function pixels(data){const f=path.join(root,'inspect.png');await fs.writeFile(f,Buffer.from(data.split(',')[1],'base64'));const r=await execute(python,['-c',"from PIL import Image;import sys,json;im=Image.open(sys.argv[1]);print(json.dumps({'size':im.size,'format':im.format,'pixel':im.convert('RGBA').getpixel((0,0))}))",f],{windowsHide:true});return JSON.parse(r.stdout);}
  const doc=C.create(asset),plain=await pixels(await renderer.render(doc));assert.deepEqual(plain.size,[32,24]);assert.deepEqual(plain.pixel,[30,90,179,128]);
  C.transform(doc,'rotate',90);assert.deepEqual((await pixels(await renderer.render(doc))).size,[24,32]);
  const jpeg=await pixels(await renderer.render(doc,{format:'image/jpeg',width:48,height:64}));assert.deepEqual(jpeg.size,[48,64]);assert.equal(jpeg.format,'JPEG');assert.equal(jpeg.pixel[3],255);
  let renderCalls=0,failAfterCommit=true;const render=renderer.render;renderer.render=async(...args)=>{renderCalls++;return render(...args);};const exporting=store.exportImage;store.exportImage=async(...args)=>{const value=await exporting(...args);if(failAfterCommit){failAfterCommit=false;throw Error('Simulated interruption after commit');}return value;};
  const queues=createQueueStore(root),q=await queues.action({action:'create',kind:'manual-color',items:[{name:'Source',payload:{asset,adjustments:C.defaults()}}]});await queues.action({action:'start',id:q.id});runner=createRunner(root,{store:queues,manualStore:store,renderer,ai:()=>{throw Error('No AI expected');}});await runner.tick();assert.equal((await queues.get(q.id)).status,'paused');await queues.action({action:'start',id:q.id});await runner.tick();const done=await queues.get(q.id);assert.equal(done.status,'completed');assert.equal(renderCalls,1);assert.equal((await fs.readdir(path.join(root,'workspace/outputs/manual'))).length,1);assert.equal((await store.list()).length,1);
 }finally{if(runner)await runner.stop();else renderer?.stop();if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}for(let n=0;n<40;n++){const entries=await fs.readdir(path.join(root,'workspace/runtime')).catch(()=>[]);if(!entries.length)break;await delay(150);}assert(root.startsWith(path.resolve(os.tmpdir())+path.sep));await fs.rm(root,{recursive:true,force:true,maxRetries:5,retryDelay:300});}
});

test('renderer retries once and rejects a late response from the old browser',async t=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'atelier-retry-'));
 const children=[];
 t.mock.method(require('node:child_process'),'spawn',(_exe,args)=>{
   const child=new (require('node:events').EventEmitter)();
   child.token=args[2].split('#')[1];
   children.push(child);
   return child;
 });
 const filename=require.resolve('../apps/local-api/infrastructure/background-renderer');
 const original=require.cache[filename];
 delete require.cache[filename];
 const renderer=require(filename).createRenderer(root,'http://localhost',{browser:'mock'});
 require.cache[filename]=original;
 try{
   const pending=renderer.render({name:'test'});
   const first=renderer.work(children[0].token);
   children[0].emit('exit',1);
   const second=renderer.work(children[1].token);
   assert.notEqual(first.id,second.id);
   assert.equal(renderer.work(children[1].token),null);
   assert.throws(()=>renderer.complete({token:children[0].token,id:first.id,data:'data:image/png;base64,AA=='}));
   renderer.complete({token:children[1].token,id:second.id,data:'data:image/png;base64,AA=='});
   assert.equal(await pending,'data:image/png;base64,AA==');
   const failure=renderer.render({});
   children[1].emit('exit',1);
   children[2].emit('exit',1);
   await assert.rejects(failure,/background-render.log/);
   assert.equal(children.length,3);
 }finally{
   renderer.stop();
   await fs.rm(root,{recursive:true,force:true,maxRetries:4,retryDelay:100});
 }
});
