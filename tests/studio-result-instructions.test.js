const assert=require('assert'),fs=require('fs'),vm=require('vm');
const source=require('./helpers/source').read(require('path').join(__dirname,'../app/public/app.js'),'utf8');
const controls=Object.fromEntries(['inpaintFillModeHint','inpaintFillMode','inpaintFillModePrompt','saveInpaintFillModePrompt','inpaintFillModePromptStatus'].map(id=>[id,{value:'',dataset:{},addEventListener(event,handler){this[event]=handler;}}]));
for(const id of ['inpaintPreservationPrompt','saveInpaintPreservationPrompt','inpaintPreservationPromptStatus']){
  controls[id]={value:'',defaultValue:'Default',dataset:{},addEventListener(event,handler){this[event]=handler;}};
}
for(const id of ['inpaintNegativePrompt','saveInpaintNegativePrompt','inpaintNegativePromptStatus']){
  controls[id]={value:'',dataset:{},addEventListener(event,handler){this[event]=handler;}};
}
const descriptions={};
for(const id of ['inpaintPrompt','saveInpaintPrompt','inpaintPromptStatus','accessoryPreset']){
  controls[id]={value:'',dataset:{},addEventListener(event,handler){this[event]=handler;}};
}
controls.accessoryPreset.value='glasses';
let preservationPrompt,negativePrompt;
controls.inpaintFillMode.value='base_layer';
let modes=[{id:'base_layer',prompt:'Base instructions'},{id:'background',prompt:'Background instructions'}];
for(const [id,control] of Object.entries(controls))control.id=id;
const catalog={};
const context={window:{ATELIER_PROMPTS:catalog},$:id=>controls[id],Map,fetch:async(url,options)=>{
  assert.equal(url,'/api/processing-modes');
  if(options){const body=JSON.parse(options.body);modes=modes.map(mode=>mode.id===body.id?{...mode,prompt:body.prompt}:mode);}
  if(options&&'preservationPrompt' in JSON.parse(options.body))preservationPrompt=JSON.parse(options.body).preservationPrompt;
  if(options&&'negativePrompt' in JSON.parse(options.body))negativePrompt=JSON.parse(options.body).negativePrompt;
  if(options){const body=JSON.parse(options.body);if('description' in body)descriptions[body.objectId]=body.description;}
  return {ok:true,json:async()=>({ok:true,modes,preservationPrompt,negativePrompt,descriptions:{...descriptions},description:options&&descriptions[JSON.parse(options.body).objectId]})};
}};
vm.createContext(context);
vm.runInContext(source.slice(source.indexOf('let studioResultModes='),source.indexOf('async function renderProcessingModeEditor')),context);
(async()=>{
  context.setupStudioResultInstructions();await context.loadStudioResultInstructions();
  const description=controls.inpaintPrompt;
  for(const [id,value] of [['glasses','Remove glasses.'],['hat','']]){
    controls.accessoryPreset.value=id;
    description.value=value;description.input();
    await controls.saveInpaintPrompt.click();
    assert.equal(descriptions[id],value);
    assert.equal(catalog.removalDescriptions[id],value);
    description.value='default';
    await context.loadStudioResultInstructions();
    assert.equal(description.value,value);
  }
  description.restoreDescription('glasses');
  assert.equal(description.value,'Remove glasses.');
  const negative=controls.inpaintNegativePrompt;
  for(const value of ['blur, artifacts','']){
    negative.value=value;negative.input();
    await context.loadStudioResultInstructions();
    assert.equal(negative.value,value);
    await controls.saveInpaintNegativePrompt.click();
    assert.equal(negativePrompt,value);
    assert.equal(catalog.inpaintNegativePrompt,value);
    negative.value='default';
    await context.loadStudioResultInstructions();
    assert.equal(negative.value,value);
  }
  const field=controls.inpaintPreservationPrompt;
  assert.equal(field.value,'Default');
  for(const value of ['Keep lighting.','']){
    field.value=value;field.input();
    assert.match(controls.inpaintPreservationPromptStatus.textContent,/chưa lưu/);
    await controls.saveInpaintPreservationPrompt.click();
    assert.equal(preservationPrompt,value);
    assert.equal(catalog.inpaintPreservationPrompt,value);
    delete field.dataset.saved;
    await context.loadStudioResultInstructions();
    assert.equal(field.value,value);
    assert(!field.disabled);
  }
  assert.equal(controls.inpaintFillModePrompt.value,'Base instructions');
  assert.equal(controls.inpaintFillModeHint.textContent,'Base instructions');
  controls.inpaintFillModePrompt.value='Edited base';controls.inpaintFillModePrompt.input();
  assert(context.studioResultInstructionsDirty());
  controls.inpaintFillMode.value='background';controls.inpaintFillMode.change();
  assert.equal(controls.inpaintFillModePrompt.value,'Background instructions');
  assert.equal(controls.inpaintFillModeHint.textContent,'Background instructions');
  assert(!context.studioResultInstructionsDirty());
  controls.inpaintFillMode.value='base_layer';controls.inpaintFillMode.change();
  assert.equal(controls.inpaintFillModePrompt.value,'Edited base');
  assert.equal(controls.inpaintFillMode.dataset.preferredMode,'base_layer');
  await controls.saveInpaintFillModePrompt.click();
  assert.equal(modes[0].prompt,'Edited base');assert(!context.studioResultInstructionsDirty());
  modes=[{id:'base_layer',prompt:'Updated in Prompt'},{id:'background',prompt:'Background instructions'}];
  await context.loadStudioResultInstructions();
  assert.equal(controls.inpaintFillModePrompt.value,'Updated in Prompt');
  assert.equal(controls.inpaintFillModeHint.textContent,'Updated in Prompt');
  const fill=controls.inpaintFillMode;
  fill.disabled=true;
  fill.dataset.runningMode='base_layer';
  fill.dataset.runningPrompt='Confirmed surface';
  fill.value='background';
  fill.change();
  assert.equal(fill.value,'base_layer');
  assert.equal(controls.inpaintFillModePrompt.value,'Confirmed surface');
  assert(controls.saveInpaintFillModePrompt.disabled);
  delete fill.dataset.runningMode;
  delete fill.dataset.runningPrompt;
  fill.disabled=false;
  fill.change();
  assert.equal(controls.inpaintFillModePrompt.value,'Updated in Prompt');
  assert(!controls.saveInpaintFillModePrompt.disabled);
  console.log('OK: Studio instructions load, retain drafts by result, save to shared API and refresh external changes.');
})().catch(error=>{console.error(error);process.exitCode=1;});
