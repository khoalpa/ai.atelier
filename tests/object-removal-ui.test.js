'use strict';
// Object settings in Studio: who gets them, what is sent, and when the selection is left alone.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('apps/web/features/object-removal.js','utf8');

function setup({preset='tableware',label='',fill='background',engine='locked',auto=true,strict=false,reply}={}){
  const fields={accessoryPreset:{value:preset},inpaintObjectLabel:{value:label},inpaintFillMode:{value:fill},removalEngine:{value:engine},
    objectAutoRegion:{checked:auto},strictRegion:{checked:strict},objectRegionHint:{textContent:''},objectRegionTools:{hidden:true},objectRegion:{disabled:false}};
  const sent=[],applied=[],messages=[];
  let pixels=Uint8Array.from({length:16},(_,i)=>Number(i<4));
  const mask=()=>'mask:'+pixels.join('');
  const app={studioMode:'inpaint',sourceImage:{},current:{id:'photo'},maskCanvas:{width:4,height:4},setMessage:text=>messages.push(text),
    maskCtx:{getImageData:()=>({data:Uint8ClampedArray.from({length:64},(_,i)=>i%4===3?pixels[i>>2]*255:0)})},
    binaryMaskDataUrl:(_,locked)=>locked?'locked':mask(),editableMaskStats:()=>({selected:4})};
  const window={AtelierApp:app,addEventListener(){},RemovalTools:{async apply(items,merge){applied.push([items[0].mask,merge]);pixels=Uint8Array.from({length:16},(_,i)=>Number(i<8));}}};
  const fetch=async(url,options)=>{sent.push({url,...JSON.parse(options.body)});const body=reply?.(sent.at(-1))??{ok:true,person:false,widened:sent.at(-1).widen,shadow:true,addedRatio:1,mask:'wide'};
    return {ok:body.ok,status:body.status||200,json:async()=>body};};
  vm.runInNewContext(source,{window,document:{getElementById:id=>fields[id]},fetch,Uint8Array,Error,Math,JSON,RegExp});
  return {api:window.ObjectRemoval,fields,sent,applied,app,messages,draw:list=>{pixels=Uint8Array.from({length:16},(_,i)=>Number(list.includes(i)));}};
}

test('only objects get the new settings',()=>{
  for(const preset of ['wire','tableware','furniture','outdoor','lettering','debris'])assert.equal(setup({preset}).api.active(),true,preset);
  for(const preset of ['outfit','shirt','pants','sleepwear','underwear','dress','glasses','hat','jewelry','bag','shoes','accessory','mannequin','bystander'])
    assert.equal(setup({preset}).api.active(),false,preset);
  for(const label of ['chair','traffic sign','cái ghế','wall clock','table','tất cả cốc'])assert.equal(setup({preset:'custom',label}).api.active(),true,label);
  for(const label of ['','person','red shirts','người phía sau','áo khoác','dress, chair','long hair','Bàn tay'])assert.equal(setup({preset:'custom',label}).api.active(),false,label);
  for(const fill of ['restore_person','base_layer','reconstruct_body'])assert.equal(setup({fill}).api.active(),false,fill);
  assert.equal(setup({engine:'local'}).api.active(),false);
});

test('the selection is widened once and a correction is kept',async()=>{
  const s=setup();
  assert.equal(await s.api.prepare(),true);
  assert.deepEqual(s.sent[0],{url:'/api/object-region',sampleId:'photo',editableMask:'mask:1111000000000000',protectedDetailMask:'locked',widen:true});
  assert.deepEqual(s.applied,[['wide','replace']]);assert.match(s.fields.objectRegionHint.textContent,/100%.*bóng đổ/);
  s.draw([0,1,2,3,4,5]);await s.api.prepare();                   // part of the shadow was erased by hand
  s.draw([0,1,2,3]);await s.api.prepare();                       // Undo
  assert.deepEqual(s.sent.slice(1).map(x=>x.widen),[false,false]);assert.equal(s.applied.length,1);
  s.draw([12,13,14]);await s.api.prepare();                      // another object
  assert.equal(s.sent.at(-1).widen,true);assert.equal(s.applied.length,2);
});

test('a person near the selection keeps the previous path',async()=>{
  const s=setup({reply:()=>({ok:true,person:true,widened:false,mask:null})});
  assert.equal(await s.api.prepare(),false);assert.equal(s.applied.length,0);assert.match(s.fields.objectRegionHint.textContent,/giữ như trước/);
});

test('turning the option off or keeping a strict region only checks for people',async()=>{
  for(const options of [{auto:false},{strict:true}]){const s=setup(options);assert.equal(await s.api.prepare(),true);assert.equal(s.sent[0].widen,false);assert.equal(s.applied.length,0);}
});

test('errors and changed photos stop the run',async()=>{
  await assert.rejects(setup({reply:()=>({ok:false,status:404})}).api.prepare(),/khởi động lại/);
  await assert.rejects(setup({reply:()=>({ok:false,error:'Hết bộ nhớ'})}).api.prepare(),/Hết bộ nhớ/);
  const s=setup({reply:()=>{s.app.sourceImage={};return {ok:true,person:false,widened:true,mask:'wide'};}});
  await assert.rejects(s.api.prepare(),/đã đổi/);assert.equal(s.applied.length,0);
});
