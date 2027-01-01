const assert=require('node:assert/strict'),fs=require('fs'),vm=require('vm');
const source=require('./helpers/source').read(require('path').join(__dirname,'../app/public/prompt-catalog.js'),'utf8');
async function scenario(fail){
  const catalog=structuredClone(require('../apps/local-api/domain/catalog/prompt-store').readCatalog()),storage=new Map([['atelier.promptLibrary.v1',JSON.stringify(catalog.library)],['atelier.accessoryPresetPrompts.v1',JSON.stringify({hat:'Legacy hat'})]]);
  const fields={inpaintNegativePrompt:{value:''}},messages=[];let load,request,updated=false;
  const window={ATELIER_PROMPTS:catalog,addEventListener:(_,fn)=>load=fn,setMessage:value=>messages.push(value),applyManagedPromptDefaults:()=>{updated=true;}};
  const context={window,document:{getElementById:id=>fields[id]},localStorage:{getItem:key=>storage.get(key)??null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k)},crypto:{randomUUID:()=> 'test-browser-id'},fetch:async(_,options)=>{request=JSON.parse(options.body);return {ok:!fail,json:async()=>fail?{ok:false,error:'Offline'}:{ok:true,catalog}};}};
  window.ATELIER_RUNTIME_PROMPTS=require('../packages/prompting/runtime-defaults.json');
  // Use the exclusion phrase asserted below regardless of local Studio edits.
  catalog.contentSafety={...catalog.contentSafety,exclusions:'no NSFW, no nudity, no explicit sexual content'};
  catalog.removalRetry={boundary:'Custom seam'};
  catalog.lowerDetection={skirt:'Custom skirt'};
  catalog.builderVariation={direction:'Custom {angle}'};
  catalog.assistResponse={limits:'Custom limit'};
  catalog.removalDescriptions={hat:'Saved hat'};
  catalog.removalNegative={'targets.hat':'Custom negative'};
  const complete=require('../scripts/complete-prompt-catalog');
  catalog.ui.outpaintNegative='';
  catalog.ui.tryonDescription='Custom garment';
  catalog.featurePresets['newImage.framing']['as-described']='';
  delete catalog.uiSamples;
  complete(catalog);
  const filled=structuredClone(catalog);
  complete(catalog);
  assert.deepEqual(catalog,filled);
  assert.equal(catalog.ui.tryonDescription,'Custom garment');
  assert(catalog.ui.outpaintNegative.trim());
  assert.equal(catalog.featurePresets['newImage.framing']['as-described'],'{prompt}');
  for(const key of ['idm.person','character.scene','outfitDescription','anatomy.correction']){
    assert.equal(catalog.templates[key].split('no NSFW, no nudity, no explicit sexual content').length,2);
  }
  assert(!catalog.templates['idm.garment'].includes('no NSFW'));
  let button;
  fields.characterDescription={value:'',closest:()=>null,after:b=>button=b,focus(){},dispatchEvent(event){assert.equal(event.type,'input');}};
  context.document.createElement=()=>({});
  context.Event=Event;
  vm.runInNewContext(source,context);
  assert.equal(fields.characterDescription.value,'');
  button.onclick();
  assert.equal(fields.characterDescription.value,catalog.uiSamples.characterDescription);
  const rows=window.AtelierPromptCatalog.listFields();
  const paths=new Set(rows.map(row=>JSON.stringify(row.path)));
  assert.equal(paths.size,rows.length);
  for(const [group,defaults] of Object.entries(window.ATELIER_RUNTIME_PROMPTS)){
    for(const [key,value] of Object.entries(defaults)){
      assert.equal(rows.find(row=>row.path[0]===group&&row.path[1]===key)?.value,catalog[group]?.[key]??value);
    }
  }
  for(const path of [['inpaintPreservationPrompt'],['inpaintNegativePrompt'],['removalDescriptions','hat']])assert(paths.has(JSON.stringify(path)));
  for(const [name,variant] of Object.entries(catalog.promptQuality.reviewedVariants??{})){
    for(const key of Object.keys(variant.patch))assert(paths.has(JSON.stringify(['promptQuality','reviewedVariants',name,'patch',key])));
  }
  for(const section of ['components','templates','ui','uiSamples']){
    for(const id of Object.keys(catalog[section]))assert(paths.has(JSON.stringify([section,id])),id);
  }
  for(const id of Object.keys(catalog.promptAssist.tasks))assert(paths.has(JSON.stringify(['promptAssist','tasks',id])));
  assert(rows.every(row=>typeof row.value==='string'));
  assert.equal(fields.inpaintNegativePrompt.value,catalog.ui.inpaintNegativePrompt);
  assert.equal(window.AtelierPromptCatalog.template('assistContext.image',{value:'Test'}),'Mô tả ảnh: Test');
  assert.throws(()=>window.AtelierPromptCatalog.template('assistContext.image',{}));
  load();await new Promise(resolve=>setImmediate(resolve));
  assert.equal(request.action,'migrate');assert.equal(request.presets.hat,'Legacy hat');
  if(fail){assert(storage.has('atelier.promptLibrary.v1'));assert(storage.has('atelier.accessoryPresetPrompts.v1'));assert(messages[0].includes('Offline'));assert(!updated);}
  else{assert(!storage.has('atelier.promptLibrary.v1'));assert(!storage.has('atelier.accessoryPresetPrompts.v1'));assert(updated);}
}
(async()=>{await scenario(false);await scenario(true);console.log('OK: browser defaults, context templates, confirmed migration and preservation on save failure.');})().catch(error=>{console.error(error);process.exitCode=1;});
