'use strict';
const assert=require('node:assert/strict');
const html=require('node:fs').readFileSync('apps/web/partials/studio/controls.html','utf8');
const options=[...html.matchAll(/<option value="([^"]+)"(?: data-scope="([^"]+)")?(?: data-preset="[^"]+")? data-classes="([^"]+)">([^<]+)/g)]
  .map(([,value,scope,classes,textContent])=>({value,dataset:{classes,scope},textContent}));
assert.deepEqual(options.slice(0,6).map(o=>o.textContent),['Toàn bộ trang phục','Tất cả các lớp áo','Tất cả quần và váy','Áo ngoài','Áo trong','Áo lót']);
const fields={}, $=id=>fields[id]??={};
$('regionChoices').replaceChildren=()=>{};
$('regionChoices').append=()=>{};
$('regionChoices').querySelectorAll=()=>[{value:0}];
$('yoloClasses').value='hat';
let request, writes=0;
global.fetch=async(url,init)=>{
  assert.equal(url,'/api/detect-regions');
  request=JSON.parse(init.body);
  return {ok:true,json:async()=>({ok:true,count:1,detections:[{index:0,box:[0,0,1,1],mask:'mock'}]})};
};
global.Image=class {async decode(){}};
global.document={createTextNode:String,createElement:()=>({
  setAttribute(){},append(){},getContext:()=>({clearRect(){},drawImage(){},getImageData:()=>({data:[255,255,255,255]})})
})};
const {bindings}=require('../apps/web/core/regions')({
  $,current:{id:'sample'},studioMode:'inpaint',maskCanvas:{width:1,height:1},
  maskCtx:{getImageData:()=>({data:[0,0,0,0]}),putImageData(p){assert.equal(p.data[3],255);writes++;}},
  snapshot(){},render(){},refreshStudioReadiness(){},setMessage(){}
});
(async()=>{
  $('garmentSide').value='all';
  for(const option of options){
    $('labelSelect').value=option.value;
    await bindings.detectWithManagedModel('grounding-dino',option);
    assert.equal(request.classes.join(', '),option.dataset.classes);
    assert.equal(request.garmentScope,option.dataset.scope);
    assert.equal(request.lowerType,['trousers','skirt'].includes(option.value)?option.value:undefined);
    assert.equal($('yoloClasses').value,'hat');
  }
  await assert.rejects(bindings.detectWithManagedModel('grounding-dino',options[0]),/Nhãn vùng/);
  assert.equal(writes,options.length);
  global.fetch=async()=>({ok:true,json:async()=>({ok:true,width:100,count:2,detections:[
    {index:0,box:[5,0,40,50],mask:'left'},{index:1,box:[55,0,95,50],mask:'right'}
  ]})});
  for(const [index,side,value] of [[0,'left','trousers'],[1,'right','skirt']]){
    $('garmentSide').value=side;
    $('labelSelect').value=value;
    $('regionChoices').querySelectorAll=()=>[{value:index}];
    await bindings.detectWithManagedModel('grounding-dino',options.find(o=>o.value===value));
    assert.deepEqual(bindings.regionDetection.items.map(item=>item.mask),[side]);
  }
  assert.equal(writes,options.length+2);
  console.log('OK',options.length,'garment labels, side filters and stale selection');
})().catch(error=>{console.error(error);process.exitCode=1;});
