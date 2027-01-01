const vm=require('vm'),assert=require('assert');
const {Element,setup,step,settle,plain}=require('./helpers/prompt-dialog');
const source=require('./helpers/source').read('app/public/app.js','utf8');
const code=source.slice(source.indexOf('let inpaintPromptReviewPending='),source.indexOf('async function loadRuntimeModelStatus'));
const ui=setup({steps:request=>[step('main',{prompt:request.previewPrompt||'fixed text',editPrompt:request.previewPrompt||'fixed text',
  negativePrompt:['automatic',request.negativePrompt].filter(Boolean).join(', ')})]});
const get=ui.get;
get('accessoryPreset').selectedOptions=[{value:'glasses',dataset:{}}];
get('inpaintFillMode').value='base_layer';
get('inpaintFillModePrompt').value='Continue surface.';
const runs=[],jobs=[],messages=[];let mask='mask';
const context={history:[],RemovalReview:{options:()=>({removalEngine:'locked'})},PromptConfirmation:ui.window.PromptConfirmation,Event,Promise,setTimeout,clearTimeout,$:get,showStudioResultInstructions:()=>{},studioResultInstructionsDirty:()=>false,current:{id:'sample'},sourceImage:{},editableMaskStats:()=>({selected:10,minimum:1}),activeJobId:'',binaryMaskDataUrl:()=>mask,seedForRun:()=>42,setMessage:text=>messages.push(text),createJobId:()=>'job',setActiveJob:id=>jobs.push(id),settleJob:async()=>{},fetch:async(url,options)=>{runs.push({url,body:JSON.parse(options.body)});return{ok:false,json:async()=>({ok:false,error:'test stop'})};}};
context.window=context;
vm.createContext(context);vm.runInContext(require('./helpers/source').read('app/public/outfit-workflow.js','utf8'),context);vm.runInContext(code,context);
(async()=>{
  let result=context.runInpaint();await settle();
  assert(ui.dialog.open);assert.equal(jobs.length,0);assert.equal(ui.plans.length,1);
  await context.runInpaint();assert.equal(ui.plans.length,1,'Repeated clicks cannot open another review');
  get('cancelGenerationPrompt').click();await result;
  assert.equal(runs.length,0);assert.equal(jobs.length,0);
  assert.equal(ui.plans[0].request.previewPrompt,'Continue surface.');
  get('inpaintPrompt').value='Remove the vase.';
  get('inpaintPreservationPrompt').value='Keep the lighting.';
  get('inpaintNegativePrompt').value='dots';
  const combined='Remove the vase.\nContinue surface.\nKeep the lighting.';
  result=context.runInpaint();await settle();
  assert.equal(ui.prompt().value,combined);assert.equal(ui.negative().value,'automatic, dots');
  ui.type(ui.prompt(),'   ');await ui.submit();assert(ui.prompt().validation);assert.equal(jobs.length,0);
  get('resetGenerationPrompt').click();assert.equal(ui.prompt().value,combined);
  ui.type(ui.prompt(),' user final ');ui.type(ui.negative(),'');await ui.submit();await result;
  const request=runs[0].body;
  assert.equal(runs[0].url,'/api/inpaint');assert.deepEqual(request.confirmedPrompts,{version:1,steps:{main:{prompt:' user final ',negativePrompt:''}}});
  assert.equal(request.previewPrompt,combined,'The service checks the confirmation against the assembled text');
  assert.equal(request.promptEdited,true);assert.equal(jobs.length,1);
  assert.equal(request.fillMode,'base_layer');assert(ui.plans.every(call=>call.request.fillInstruction==='Continue surface.'));
  result=context.runInpaint();await settle();ui.dialog.close();await result;assert.equal(jobs.length,1,'Escape/close must cancel even after a previous confirmation');
  for(const [change,restore] of [[()=>{get('inpaintFillMode').value='reconstruct_body';},()=>{get('inpaintFillMode').value='base_layer';}],
    [()=>{mask='other mask';},()=>{mask='mask';}],[()=>{get('inpaintModelSelect').value='other';},()=>{get('inpaintModelSelect').value='';}]]){
    result=context.runInpaint();await settle();change();await ui.submit();await result;restore();
    assert.equal(jobs.length,1,'A changed mode, mask or model invalidates the review');assert(/đổi/.test(messages.at(-1)));
  }
  ui.state.status=500;await context.runInpaint();assert.equal(jobs.length,1,'Preview failure cannot start generation');ui.state.status=200;
  // Restoring a person can be edited; Big-LaMa has no text to show.
  get('inpaintModelSelect').value='powerpaint-v2-1';get('inpaintFillMode').value='restore_person';
  result=context.runInpaint();await settle();assert(!ui.prompt().readOnly);ui.type(ui.prompt(),'red wool coat');await ui.submit();await result;
  assert.deepEqual(plain(runs.at(-1).body.confirmedPrompts.steps),{main:{prompt:'red wool coat',negativePrompt:'automatic'}});assert.equal(runs.at(-1).body.prompt,'');
  // Object settings are marked only when the module says so; the same click without it sends the previous request.
  get('garmentGuard').checked=true;get('inpaintFillMode').value='background';
  const seen=[];
  for(const allowed of [undefined,false,true]){
    context.ObjectRemoval=allowed===undefined?undefined:{active:()=>true,prepare:async()=>allowed};
    result=context.runInpaint();await settle();await ui.submit();await result;
    const {jobId,...sent}=runs.at(-1).body;seen.push(JSON.stringify(sent));
    assert.equal(sent.objectRemoval,allowed===true?true:undefined);assert.equal(sent.garmentStructure.enabled,allowed!==true);
  }
  assert.equal(seen[0],seen[1],'A selection that touches a person is sent exactly as before');
  context.ObjectRemoval={active:()=>true,prepare:async()=>{throw Error('Vùng chọn đã đổi.');}};
  const before=ui.plans.length;await context.runInpaint();assert.equal(ui.plans.length,before);assert.equal(messages.at(-1),'Vùng chọn đã đổi.');
  context.ObjectRemoval=undefined;
  const count=ui.plans.length;get('inpaintModelSelect').value='big-lama';await context.runInpaint();
  assert.equal(ui.plans.length,count);assert.equal(runs.at(-1).body.confirmedPrompts,undefined);
  console.log('OK: confirmation gate, edits, empty validation, reset, cancel, duplicate clicks, preview errors and request payload.');
})().catch(error=>{console.error(error);process.exitCode=1;});
