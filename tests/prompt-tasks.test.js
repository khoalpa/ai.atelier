// Every task that generates an image must send the text the person confirmed.
const fs=require('fs'),path=require('path'),vm=require('vm'),assert=require('assert');
const {read}=require('./helpers/source');
const root=path.join(__dirname,'..'),source=read('app/public/app.js','utf8');
const cut=(text,name)=>{const start=text.indexOf(`async function ${name}(`);assert(start>=0,name);const end=text.indexOf('\n}',start);const single=text.slice(start,text.indexOf('\n',start));return single.endsWith('}')?single:text.slice(start,end+2);};
const confirmation={version:1,steps:{seam:{prompt:'confirmed',negativePrompt:''}}};
function harness(code,extra={}){
  const values={tryonModelSelect:'idm-vton',garmentDescription:'red shirt',garmentCategory:'upper_body',batchScope:'selected',referenceType:'auto',bodyRepairMode:'auto',refineRegion:'auto',...extra.values};
  const nodes=new Map(),$=id=>{if(!nodes.has(id))nodes.set(id,{value:values[id]??'1',checked:true,disabled:false,innerHTML:'',querySelectorAll:()=>[],showModal(){}});return nodes.get(id);};
  const reviews=[],requests=[],messages=[],jobs=[];
  const context={Promise,$,current:{id:'a',url:'/a.png',group:'g'},sourceImage:{},images:[{id:'a',group:'g'},{id:'b',group:'g'}],garmentDataUrl:'data:image/png;base64,AA',studioMode:'tryon',activeJobId:'',inpaintPromptReviewPending:false,descriptionTryonRunning:false,
    isDescriptionTryon:()=>false,selectedOutfitType:()=>({category:'upper_body'}),targetGarmentValues:()=>({}),binaryMaskDataUrl:()=>'data:mask',seedForRun:()=>42,createJobId:kind=>kind+'-job',setActiveJob:id=>{if(id)jobs.push(id);},settleJob:async()=>{},setMessage:(...value)=>messages.push(value),
    outputUrl:value=>value,setReviewStatus:async()=>{},presentStudioResults(){},showCompare(){},selectPrimary(){},currentRunDirectory:'',outpaintServiceReady:true,renderOutpaintResults(){},
    PromptConfirmation:{review:async(task,request,options)=>{reviews.push({task,request:{...request},options});if(context.failure)throw Error(context.failure);return context.declined?null:{confirmedPrompts:confirmation,edited:true};}},
    fetch:async(url,options)=>{const body=JSON.parse(options.body);if(url!=='/api/retry-plan'&&url!=='/api/retry-comparison')requests.push({url,body});
      return {ok:true,json:async()=>({ok:true,...(url==='/api/retry-plan'?{count:2,items:['a','b'].map((sampleId,index)=>({sampleId,strategy:'s',settings:{seed:index,generativeRefine:index===1}}))}:{items:[{sampleId:body.sampleId,selected:'x.png'}],results:[],qualityGate:{},detector:{count:1}})})};},...extra.context};
  context.window=context;vm.createContext(context);vm.runInContext(code,context);
  return {context,reviews,requests,messages,jobs};
}
async function check(code,run,expected,extra){
  let h=harness(code,extra);h.context.declined=true;await run(h.context);
  assert.equal(h.requests.length,0,expected.task+': going back must not run');assert.equal(h.jobs.length,0);
  h=harness(code,extra);h.context.failure='service';await Promise.resolve(run(h.context)).catch(error=>assert.equal(error.message,'service'));
  assert.equal(h.requests.length,0,expected.task+': a failed review must not run');assert.equal(h.jobs.length,0);
  h=harness(code,extra);await run(h.context);
  assert.equal(h.reviews.length,1,expected.task+': one review per run');assert.equal(h.reviews[0].task,expected.task);
  assert.equal(h.requests.length,expected.count||1);
  for(const request of h.requests){assert.equal(request.url,expected.url);assert.deepEqual(request.body.confirmedPrompts,confirmation);assert(request.body.jobId);}
  return h;
}
(async()=>{
  const outfit=['reviewTryon','runTryon','runBatchTryon'].map(name=>cut(source,name)).join('\n');
  let h=await check(outfit,context=>context.runTryon(),{task:'tryon',url:'/api/tryon'});
  assert.equal(h.requests[0].body.garmentDescription,'red shirt');assert.equal(h.requests[0].body.seed,42);
  assert.equal(JSON.stringify(h.reviews[0].options.watch()).includes('seed'),false,'A random seed is drawn once, not on every comparison');
  h=await check(outfit,context=>context.runBatchTryon(),{task:'tryon',url:'/api/batch-tryon'});
  assert.deepEqual(h.requests[0].body.sampleIds,['a','b']);assert(h.reviews[0].options.note.includes('2 ảnh'));
  h=await check(cut(source,'runTargetedRetryQueue'),context=>context.runTargetedRetryQueue(),{task:'tryon',url:'/api/batch-tryon',count:2});
  assert.equal(h.reviews[0].request.generativeRefine,true,'The seam step is shown when any image needs it');
  assert.deepEqual(h.requests.map(request=>request.body.generativeRefine),[false,true]);
  h=await check(cut(source,'runAdetailerRefine'),context=>context.runAdetailerRefine(),{task:'adetailer',url:'/api/adetailer-refine'},{context:{regionController:null,regionDetection:{model:'adetailer'},selectedRegions:()=>[{index:2}]}});
  assert.deepEqual(h.requests[0].body.faceIndices,[2]);
  // Finishing a layout is a new run: it never inherits the confirmation saved with the layout.
  const outpaint=cut(read(path.join(root,'app/public/outpaint.js'),'utf8'),'submitOutpaint');
  const layout={sampleId:'a',prompt:'sea',runMode:'refine',promptEdited:true,confirmedPrompts:{version:1,steps:{outpaint:{prompt:'older',negativePrompt:''}}}};
  h=await check(outpaint,context=>context.submitOutpaint(layout,'a'),{task:'outpaint',url:'/api/outpaint'});
  assert(!('confirmedPrompts' in h.reviews[0].request));assert(h.reviews[0].options.note.includes('mô tả ban đầu'));
  h=await check(outpaint,context=>context.submitOutpaint({sampleId:'a',runMode:'layout'},'a'),{task:'outpaint',url:'/api/outpaint'});assert.equal(h.reviews[0].options.note,'');

  // A new screen that posts to a generation route has to add the review step too.
  const routes=/['"]\/api\/(inpaint|anatomy-inpaint|adetailer-refine|outpaint|tryon|batch-tryon|chroma-generate|makeup|makeup-compare|enhance)['"]/g;
  const found=new Set();
  for(const folder of ['core','features'])for(const file of fs.readdirSync(path.join(root,'apps/web',folder))){
    const text=fs.readFileSync(path.join(root,'apps/web',folder,file),'utf8'),matches=[...text.matchAll(routes)];
    if(!matches.length)continue;
    for(const match of matches)found.add(match[1]);
    assert(text.includes('PromptConfirmation.review('),file+' starts a generation without showing its prompts');
    assert(text.includes('confirmedPrompts'),file+' does not send the confirmed prompts');
  }
  assert.equal(found.size,10,'Every generation route is covered: '+[...found]);
  const proxy=fs.readFileSync(path.join(root,'apps/local-api/services/routes.js'),'utf8');assert(proxy.includes("'/api/prompt-plan') return deps.proxyToAi(req,res,'/prompt-plan'"));
  const ids=[...read('app/public/index.html','utf8').matchAll(/id="([^"]+)"/g)].map(match=>match[1]);
  for(const id of ['generationPromptDialog','generationPromptForm','generationPromptTitle','generationPromptNote','generationPromptSteps','generationPromptStatus','confirmGenerationPrompt','resetGenerationPrompt','backGenerationPrompt','cancelGenerationPrompt'])assert.equal(ids.filter(item=>item===id).length,1,id);
  console.log('OK: single, batch, retry, face and outpaint payloads, cancelled and failed reviews, and every generation route.');
})().catch(error=>{console.error(error);process.exitCode=1;});
