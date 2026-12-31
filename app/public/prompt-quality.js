(function(root,factory){if(typeof module==='object'&&module.exports)module.exports=factory();else root.AtelierPromptCompiler=factory();})(globalThis,()=>{
  'use strict';
  const studioModels={
    'sd35-medium':{encoder:'clip+t5',label:'SD 3.5 Medium · CLIP + T5',supportsNegative:true,maxSequenceLength:77},
    'realvisxl-v3-inpaint':{encoder:'clip',label:'RealVis XL · CLIP',supportsNegative:true,maxSequenceLength:77}
  };
  function model(catalog,id){const policy=catalog.promptQuality?.models?.[id]??(Object.hasOwn(studioModels,id)?studioModels[id]:null);if(!policy)throw Error('Chưa có cấu hình encoder cho model: '+id);return policy;}
  function conflicts(catalog,positive,negative=''){
    const hits=(text,terms)=>terms.some(term=>new RegExp('(^|[^\\p{L}\\p{N}])'+term.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')+'(?=$|[^\\p{L}\\p{N}])','iu').test(text));
    const warnings=[];
    for(const rule of catalog.promptQuality.conflictRules)if(hits(positive,rule.a)&&hits(positive,rule.b))warnings.push(rule.message);
    for(const term of negative.split(/[,;\n]+/).map(s=>s.trim()).filter(s=>s.length>3))if(hits(positive,[term]))warnings.push('Nội dung xuất hiện ở cả prompt chính và negative: '+term);
    return [...new Set(warnings)];
  }
  // Only refine untouched V3 defaults. Keep the user's free text and locks verbatim.
  function reviewedComponents(catalog,modelId,components,locked){
    const variants=catalog.promptQuality.reviewedVariants;
    if(!variants||modelId!=='flux-chroma1-hd')return components;
    const input={...components,...locked};
    const text=[input.subject,input.action].filter(v=>typeof v==='string').join(' ').toLowerCase();
    if(input.constraints||input.environment||/\b(?:not|without|avoid|never|no)\b|không|đừng/.test(text))return components;
    let name;
    if(/look(?:ing|s)? (?:to the |toward the )?left (?:of the frame|edge)|nhìn (?:sang |về )?(?:bên )?trái/.test(text)
       && !/right|phải|front|camera|night|đêm|chính diện|multiple|people|two |hai |eyes only|chỉ mắt/.test(text))name='portrait';
    else if(/single (?:streetlamp|streetlight|street lamp)|một (?:ngọn |cột )?đèn đường/.test(text)
       && /night|ban đêm|trời tối/.test(text)&&/\bwet\b|ướt/.test(text))name='cinematic';
    else if(/\b(room|interior|furniture|armchair|sofa|chair|kitchen|bedroom)\b|phòng|nội thất|ghế/.test(text)
       && !/suspended|hanging|floating|treo|lơ lửng/.test(text))name='architecture';
    else if(/\b(two|three|four|pair of|hai|ba|bốn)\b/.test(text))name='illustration';
    const rule=variants[name];
    if(!rule?.defaults||!rule.patch)return components;
    const keys=Object.keys(rule.patch);
    if(!keys.every(k=>['composition','style','lighting','materials','color'].includes(k)
        && !Object.hasOwn(locked,k) && (input[k]??'')===(rule.defaults[k]??'')))return components;
    return {...components,...rule.patch};
  }
  function compile(catalog,{modelId,components={},locked={},negativePrompt=''}){
    const policy=model(catalog,modelId),rules=catalog.promptQuality,seen=new Set(),parts=[],resolved={};
    if(!components||typeof components!=='object'||Array.isArray(components)||!locked||typeof locked!=='object'||Array.isArray(locked))throw Error('Các khối prompt phải là một đối tượng.');
    for(const key of [...Object.keys(components),...Object.keys(locked)])if(!rules.order.includes(key))throw Error('Khối prompt không được hỗ trợ: '+key);
    components=reviewedComponents(catalog,modelId,components,locked);
    for(const key of rules.order){
      const value=Object.hasOwn(locked,key)?locked[key]:components[key]??'';
      if(typeof value!=='string'||value.length>16000)throw Error('Khối prompt không hợp lệ: '+key);
      resolved[key]=value;const normalized=value.trim().replace(/\s+/g,' ').toLocaleLowerCase();
      if(!normalized||(!Object.hasOwn(locked,key)&&seen.has(normalized)))continue;
      seen.add(normalized);parts.push(Object.hasOwn(locked,key)?value:value.trim());
    }
    const prompt=parts.reduce((text,part)=>text?text+(/[.!?]\s*$/.test(text)?' ':'. ')+part:part,'');
    if(prompt.length>16000||typeof negativePrompt!=='string'||negativePrompt.length>16000)throw Error('Prompt vượt giới hạn dữ liệu 16000 ký tự.');
    const warnings=conflicts(catalog,prompt,policy.supportsNegative?negativePrompt:'');
    if(!policy.supportsNegative&&negativePrompt.trim())warnings.push('Model này không áp dụng negative prompt; nội dung này được giữ trong ô nhập và không gửi đến model.');
    return {prompt,negativePrompt:policy.supportsNegative?negativePrompt:'',components:resolved,warnings,policy};
  }
  return {model,compile,conflicts};
});
