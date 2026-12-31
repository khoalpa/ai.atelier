'use strict';
// Choosing a model for one feature must not describe the default inpaint model with another model's architecture.
const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const createModels=require('../apps/local-api/services/models');
const ROOT=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-models-')),at=(...parts)=>path.join(ROOT,...parts);
const CONFIG_FILE=at('config.json'),MODEL_REGISTRY=at('models','registry.json');
const model=(id,extra)=>({id,name:id,path:'models/'+id,textEncoder:'none',requiredFiles:['weights.bin'],...extra});
const registry=[model('qwen-inpaint',{kind:'inpaint',architecture:'qwen-image-controlnet-inpaint',textEncoder:'qwen',configKey:'inpaintModel'}),
  model('big-lama',{kind:'inpaint',architecture:'lama'}),model('sam2-tiny',{kind:'segmentation',architecture:'sam2',configKey:'samModel'})];
(async()=>{
  for(const item of registry){fs.mkdirSync(at(item.path),{recursive:true});fs.mkdirSync(at(item.path,'scheduler'));
    for(const file of ['weights.bin','model_index.json','scheduler/scheduler_config.json','big-lama.pt'])fs.writeFileSync(at(item.path,file),'{}');}
  fs.writeFileSync(MODEL_REGISTRY,JSON.stringify({schemaVersion:1,models:registry}));
  fs.writeFileSync(at('candidates.json'),JSON.stringify({schemaVersion:1,candidates:[]}));
  const service=createModels({fs,path,ROOT,CONFIG_FILE,MODEL_REGISTRY,EXTERNAL_MODEL_SOURCES:at('sources.json'),MODEL_CANDIDATES:at('candidates.json'),MODEL_HISTORY:at('history'),MODEL_DOWNLOADS:new Map(),safeJoin:(root,value)=>path.join(root,value),
    readCatalog:()=>({runtimePresets:{modelInpaintProfiles:{}}}),parseJson:async request=>request,send:(response,status,body)=>Object.assign(response,{status,body:JSON.parse(body)})});
  const choose=async(featureId,modelId)=>{const response={};await service.selectFeatureModel({featureId,modelId},response);assert.equal(response.status,200,JSON.stringify(response.body));return JSON.parse(fs.readFileSync(CONFIG_FILE,'utf8'));};
  let config=await choose('inpainting','qwen-inpaint');
  assert.equal(config.inpaintArchitecture,'qwen-image-controlnet-inpaint');assert.equal(config.inpaintModel,at('models','qwen-inpaint'));
  // Big-LaMa and segmentation models leave the default path alone, so its architecture stays too.
  for(const [feature,id] of [['inpainting','big-lama'],['segmentation','sam2-tiny']]){
    config=await choose(feature,id);assert.equal(config.featureModels[feature],id);
    assert.equal(config.inpaintArchitecture,'qwen-image-controlnet-inpaint',id);assert.equal(config.inpaintModel,at('models','qwen-inpaint'));
  }
  console.log('OK: feature choices keep the default inpaint model and its architecture together.');
})().finally(()=>fs.rmSync(ROOT,{recursive:true,force:true})).catch(error=>{console.error(error);process.exit(1);});
