'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),{spawn}=require('node:child_process');
function browserPath(){return [process.env.ATELIER_RENDER_BROWSER,path.join(process.env['PROGRAMFILES(X86)']||'C:/Program Files (x86)','Microsoft/Edge/Application/msedge.exe'),path.join(process.env.PROGRAMFILES||'C:/Program Files','Google/Chrome/Application/chrome.exe')].find(p=>p&&fs.existsSync(p))||'';}
function createRenderer(root, origin, options={}) {
  let token=null, child=null, pending=null, stopped=false;
  function log(reason){
    const line=JSON.stringify({time:new Date().toISOString(),attempt:pending?.attempt,claimed:pending?.claimed,reason});
    console.warn('[background-render]',line);
    fs.appendFile(path.join(root,'workspace','background-render.log'),line+'\n',()=>{});
  }
  function recover(current,reason,startupTimeout=false){
    if(current!==child)return;
    log(reason);
    child=null;
    token=null;
    if(current.connected)current.disconnect();
    if(!pending||stopped)return;
    clearTimeout(pending.timer);
    if(pending.attempt>=(startupTimeout?3:2)){fail(reason+' Xem background-render.log trong workspace.');return;}
    attempt();
  }
  function fail(message){if(pending){clearTimeout(pending.timer);pending.reject(Error(message));pending=null;}}
  function start(){
    if(child)return;
    const executable=options.browser||browserPath();if(!executable)throw Error('Cần Microsoft Edge hoặc Chrome trên máy để xuất ảnh nền.');
    const profile=path.join(root,'workspace/runtime/render-'+crypto.randomUUID());fs.mkdirSync(profile,{recursive:true});
    token=crypto.randomBytes(32).toString('hex');
    child=spawn(process.execPath,[path.join(__dirname,'render-host.js'),executable,origin+'/background-render.html#'+token,profile,root],{windowsHide:true,stdio:['ignore','ignore','ignore','ipc']});
    const current=child;
    current.on('message',data=>{if(child===current&&data?.message)log(data.message);});
    current.once('error',error=>recover(current,error.message));
    current.once('exit',()=>recover(current,'Bộ dựng ảnh nền đã dừng.'));
  }
  function attempt(){
    pending.attempt++;
    pending.id=crypto.randomUUID();
    pending.claimed=false;
    try{start();}catch(error){fail(error.message);return;}
    const current=child;
    pending.timer=setTimeout(()=>recover(current,'Trình duyệt chưa sẵn sàng.',true),
      Math.min(options.timeoutMs||120000,options.startupMs||10000));
  }
  function render(document,spec){
    if(stopped)return Promise.reject(Error('Dịch vụ đang đóng.'));
    if(pending)return Promise.reject(Error('Bộ dựng ảnh đang bận.'));
    return new Promise((resolve,reject)=>{
      pending={document,spec,resolve,reject,attempt:0};
      attempt();
    });
  }
  function work(provided){if(!token||provided!==token)throw Error('Phiên dựng ảnh không hợp lệ.');if(!pending||pending.claimed)return null;pending.claimed=true;
    clearTimeout(pending.timer);
    const current=child;
    pending.timer=setTimeout(()=>recover(current,'Dựng ảnh quá thời gian.'),options.timeoutMs||120000);
    return {id:pending.id,document:pending.document,spec:pending.spec};}
  function complete(body){if(!token||body.token!==token)throw Error('Phiên dựng ảnh không hợp lệ.');if(!pending||body.id!==pending.id)throw Error('Kết quả dựng ảnh đã hết hiệu lực.');if(body.error){fail(String(body.error).slice(0,500));return;}if(!/^data:image\/(png|jpeg|webp);base64,/.test(body.data||''))throw Error('Ảnh xuất không hợp lệ.');clearTimeout(pending.timer);const done=pending;pending=null;done.resolve(body.data);}
  function stop(){stopped=true;token=null;fail('Dịch vụ đang đóng.');if(child?.connected)child.disconnect();child=null;}
  return {render,work,complete,stop,available:()=>Boolean(options.browser||browserPath())};
}
module.exports={createRenderer,browserPath};
