'use strict';
const {split,build,needsEnglish,subject,TOOL_NAMES}=require('./intents');
const {clean,has}=require('./language');
const prompts=require('../../../../packages/prompting/assistant.json');
const MAX_TEXT=500;
const NON_TOOLS={vague:'choose',unsupported:'unsupported',unclear:'unclear'};
const english=value=>typeof value==='string'?value.normalize('NFKC').replace(/[\u2018\u2019]/g,"'").replace(/[\u201c\u201d]/g,'"').replace(/[\u2013\u2014]/g,'-').replace(/\s+/g,' ').trim():'';
// A description with Vietnamese left in it was not translated.
const usable=value=>value&&!/[^\x20-\x7e]/.test(value);

// Everyday objects have a fixed translation, so those steps skip the model.
const objectName=part=>part.tool==='inpaint'?{...prompts.glossary,...prompts.objects}[subject('inpaint',part.text).replace(/^(?:cái|chiếc|cây|con|tấm|bức) (?=\p{L}+)/u,'')]||'':'';

// The model sometimes invents a colour, mostly when a word is misspelt.
const addedColours=(source,description)=>Object.entries(prompts.colours).filter(([name,words])=>new RegExp(`\\b${name}\\b`,'i').test(description)&&!has(clean(source),words)).map(([name])=>name);

async function ask(parts,request,model){
  const input=parts.map(part=>({text:subject(part.tool,part.text),tool:part.tool||'?'}));
  const words=clean(input.map(part=>part.text).join(', '));
  const glossary=Object.entries(prompts.glossary).filter(([term])=>has(words,term)).map(([term,meaning])=>`${term} = ${meaning}`);
  const system=[...prompts.system,...(glossary.length?['Use these translations: '+glossary.join('; ')+'.']:[])].join('\n');
  const step={type:'object',properties:{tool:{type:'string',enum:[...TOOL_NAMES,...Object.keys(NON_TOOLS)]},english:{type:'string',maxLength:600}},required:['tool','english'],additionalProperties:false};
  const format={type:'object',properties:{steps:{type:'array',items:step,minItems:input.length,maxItems:input.length}},required:['steps'],additionalProperties:false};
  const examples=prompts.examples.flatMap(item=>[{role:'user',content:JSON.stringify(item.parts)},{role:'assistant',content:JSON.stringify({steps:item.steps})}]);
  // The image models need the GPU next, so the language model leaves it at once.
  const response=await request({model,stream:false,think:false,format,keep_alive:0,options:{temperature:0,num_predict:700,num_ctx:4096},messages:[{role:'system',content:system},...examples,{role:'user',content:JSON.stringify(input)}]});
  let steps;
  try{steps=JSON.parse(response.message?.content||response.response||'').steps;}catch{throw Error('Trợ lý chưa trả lời trọn vẹn. Thử lại với câu ngắn hơn.');}
  if(!Array.isArray(steps)||steps.length!==input.length)throw Error('Trợ lý chưa trả lời trọn vẹn. Thử lại với câu ngắn hơn.');
  return steps;
}

// Turns one Vietnamese request into at most three Studio steps. Nothing here
// runs a step or changes data: the browser fills the form, the user starts it.
async function plan(body,request,model){
  const text=typeof body?.text==='string'?body.text.trim():'';
  if(!text||text.length>MAX_TEXT)throw Error(`Nhập yêu cầu từ 1 đến ${MAX_TEXT} ký tự.`);
  const {parts,dropped}=split(text);
  if(!parts.length)return {ok:true,steps:[],skipped:[{text,reason:'unclear'}],dropped,usedModel:false};
  let answers=[],offline='';
  const needed=parts.some(part=>!part.tool||(needsEnglish(part.tool,part.text)&&!objectName(part)));
  if(needed){
    try{answers=await ask(parts,request,model);}
    catch(error){
      if(['ECONNREFUSED','ECONNRESET','ENOTFOUND'].includes(error.code))error=Error('Chưa kết nối được mô hình ngôn ngữ. Mở Ollama rồi gửi lại, hoặc viết rõ việc cần làm, ví dụ “xóa cái ghế bên trái”.');
      // Clear requests still work without the language model.
      if(error.name==='AbortError'||error.code==='BUSY'||parts.some(part=>!part.tool))throw error;
      offline=error.message;
    }
  }
  const steps=[],skipped=[];
  for(const [index,part] of parts.entries()){
    const answer=answers[index],tool=part.tool||answer?.tool;
    if(!TOOL_NAMES.includes(tool)){
      const reason=part.reason||NON_TOOLS[tool]||(tool==='choose'?'choose':'unclear');
      if(!skipped.some(item=>item.reason===reason))skipped.push({text:part.text,reason});
      continue;
    }
    const wanted=needsEnglish(tool,part.text),written=objectName(part)||english(answer?.english);
    const description=wanted&&(objectName(part)||answer?.tool===tool)&&usable(written)?written:'';
    const colours=addedColours(part.text,description);
    steps.push({...build(tool,part.text,description),...(colours.length?{addedColours:colours}:{}),...(wanted&&!description?{untranslated:true,fallback:subject(tool,part.text)}:{})});
  }
  return {ok:true,steps,skipped,dropped,usedModel:needed&&!offline,...(offline?{offline}:{})};
}
module.exports={plan,MAX_TEXT};
