const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const vm=require('node:vm');

function restartUI(responses){
  const controls=Object.fromEntries(['restartAppButton','restartAppDialog','confirmRestartApp','cancelRestartApp','restartAppStatus'].map(id=>[id,{
    setAttribute(name,value){this[name]=value;},addEventListener(){},showModal(){this.open=true;},
  }]));
  const calls=[],messages=[];
  const app={setMessage:message=>messages.push(message)};
  const window={AtelierApp:app};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../apps/web/features/service-manager.js'),'utf8'),{
    window,document:{getElementById:id=>controls[id]},AbortSignal,
    setTimeout:callback=>callback(),
    location:{reload:()=>calls.push(['reload'])},
    fetch:async(url,options)=>{
      calls.push([url,options.method||'GET']);
      const data=responses.shift();
      return {ok:data.ok,json:async()=>data};
    },
  });
  window.ServiceManagerUI.setupRestart();
  return {app,controls,calls,messages,sync:window.ServiceManagerUI.syncRestart};
}

test('header restart stays unavailable while a job is running',()=>{
  const {app,controls,calls,messages,sync}=restartUI([]);
  app.activeJobId='job-1';
  app.activityState={status:'running'};
  sync();
  assert.equal(controls.restartAppButton['aria-disabled'],'true');
  controls.restartAppButton.onclick();
  assert.match(messages[0],/Có tác vụ đang chạy/);
  assert.equal(controls.restartAppDialog.open,undefined);
  assert.deepEqual(calls,[]);
});

test('header restart waits for AI and a new web instance before reloading',async()=>{
  const operation={startedAt:'now',status:'running'};
  const {controls,calls}=restartUI([
    {ok:true,operation},
    {ok:true,operation},
    {ok:true,operation:{...operation,status:'completed'},ai:{online:true}},
    {ok:true,instanceId:'old'},
    {ok:true,instanceId:'old'},
    {ok:true,instanceId:'new'},
  ]);
  controls.restartAppButton.onclick();
  await controls.confirmRestartApp.onclick();
  assert.deepEqual(calls,[
    ['/api/services/restart-ai','POST'],['/api/services','GET'],['/api/services','GET'],
    ['/api/restart-web','POST'],['/api/health','GET'],['/api/health','GET'],['reload'],
  ]);
});

test('AI restart failure leaves Studio available and reports the error',async()=>{
  const {controls,calls}=restartUI([{ok:false,error:'Còn lô ảnh đang chạy.'}]);
  controls.restartAppButton.onclick();
  await controls.confirmRestartApp.onclick();
  assert.deepEqual(calls,[['/api/services/restart-ai','POST']]);
  assert.equal(controls.restartAppStatus.textContent,'Còn lô ảnh đang chạy.');
  assert.equal(controls.cancelRestartApp.disabled,false);
});

test('AI recovery restart remains available when the health check is offline',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../apps/web/features/service-manager.js'),'utf8');
  assert.match(source,/disabled=pending\|\|d\.ai\.activeRequests>0/);
  assert.doesNotMatch(source,/disabled=pending\|\|!d\.ai\.online/);
});

test('manual service refresh reports progress and completion',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../apps/web/features/service-manager.js'),'utf8');
  assert.match(source,/find\('refresh'\)\.onclick=\(\)=>refresh\(true\)/);
  assert.match(source,/loading=true;if\(announce\)\{button\.disabled=true/);
  assert.match(source,/button\.textContent='Đang làm mới…'/);
  assert.match(source,/button\.setAttribute\('aria-busy','true'\)/);
  assert.match(source,/find\('message'\)\.textContent='Đang cập nhật trạng thái dịch vụ…'/);
  assert.match(source,/announce\?'Đã cập nhật trạng thái dịch vụ\.'/);
  assert.match(source,/button\.removeAttribute\('aria-busy'\)/);
  assert.match(source,/finally\{loading=false;if\(announce&&host\.isConnected\)/);
});
