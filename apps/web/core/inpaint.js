'use strict';
// Owned state: inpaintPromptReviewPending
// Dependencies: $, activeJobId, binaryMaskDataUrl, createJobId, current, currentRunDirectory, editableMaskStats, presentStudioResults, seedForRun, selectPrimary, setActiveJob, setMessage, settleJob, showCompare, showMaskGuide, showStudioResultInstructions, sourceImage, studioResultInstructionsDirty
module.exports=function createInpaint(deps){
let inpaintPromptReviewPending;
async function save() {
  if (!deps.current || !deps.sourceImage) return deps.setMessage('Hãy chọn ảnh trước khi lưu vùng chỉnh sửa.', 'error');
  deps.setMessage('Đang lưu…');
  try {
    const response = await fetch('/api/masks', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sampleId: deps.current.id,
        imageWidth: deps.sourceImage.naturalWidth,
        imageHeight: deps.sourceImage.naturalHeight,
        label: deps.$('labelSelect').value,
        notes: deps.$('notes').value,
        brushSize: Number(deps.$('brushSize').value),
        editableMask: deps.binaryMaskDataUrl(false),
        protectedDetailMask: deps.binaryMaskDataUrl(false, true),
        protectedMask: deps.binaryMaskDataUrl(true),
      }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Không thể lưu');
    deps.setMessage(`Đã lưu: ${result.directory}`, 'success');
  } catch (error) {
    deps.setMessage(error.message, 'error');
  }
}

function reviewGenerationPrompts(initial,request={}){
  const dialog=deps.$('generationPromptDialog'),form=deps.$('generationPromptForm'),positive=deps.$('generationPrompt'),negative=deps.$('generationNegativePrompt');
  const panel=deps.$('generationEncoderPrompts');
  const label=request.fillMode&&deps.$('inpaintFillMode').selectedOptions?.[0]?.textContent;
  deps.$('generationPromptTitle').textContent=label?'Xác nhận prompt · '+label:'Xác nhận prompt tổng hợp';
  let revision=0,timer,closed=false;
  const render=(result)=>{
    if(result.encoders?.length)negative.disabled=result.encoders.every(encoder=>encoder.negativeTokens==null);
    const safe=value=>String(value).replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
    panel.innerHTML=(result.encoders||[]).map(encoder=>`<article class="encoder-prompt encoder-${encoder.kind==='t5'?'t5':'clip'}"><strong>${safe(encoder.name)} · ${safe(encoder.tokens)} / ${safe(encoder.limit)} token${encoder.tokens>encoder.limit?' · Vượt giới hạn':''}</strong><pre>${safe(encoder.prompt)}</pre><small>${encoder.negativeTokens==null?'Model không dùng negative prompt':`Negative prompt: ${safe(encoder.negativeTokens)} / ${safe(encoder.limit)} token${encoder.negativeTokens>encoder.limit?' · Vượt giới hạn':''}`}</small></article>`).join('');
    if(result.tokenError)panel.textContent=result.tokenError;
  };
  const refresh=()=>{
    const version=++revision;clearTimeout(timer);panel.textContent='Đang cập nhật token…';
    timer=setTimeout(async()=>{
      try{
        const response=await fetch('/api/inpaint-prompts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...request,confirmedPrompts:{prompt:positive.value,negativePrompt:negative.value}})});
        const result=await response.json();if(!response.ok||!result.ok)throw new Error();
        if(!closed&&version===revision)render(result);
      }catch{if(!closed&&version===revision)panel.textContent='Chưa xác định được số token. Hãy kiểm tra nội dung prompt và tokenizer của model.';}
    },300);
  };
  const reset=()=>{++revision;clearTimeout(timer);positive.value=initial.prompt;negative.value=initial.negativePrompt;positive.setCustomValidity('');render(initial);};
  reset();
  return new Promise((resolve)=>{
    const close=()=>dialog.close();
    const submit=(event)=>{
      event.preventDefault();
      if(!positive.value.trim()){positive.setCustomValidity('Hãy nhập prompt trước khi xác nhận.');positive.reportValidity();return;}
      dialog.returnValue='confirmed';dialog.close();
    };
    const clearValidity=()=>{positive.setCustomValidity('');refresh();};
    const finished=()=>{
      closed=true;++revision;clearTimeout(timer);negative.removeEventListener('input',refresh);
      form.removeEventListener('submit',submit);positive.removeEventListener('input',clearValidity);
      for(const id of ['cancelGenerationPrompt','backGenerationPrompt'])deps.$(id).removeEventListener('click',close);
      deps.$('resetGenerationPrompt').removeEventListener('click',reset);
      resolve(dialog.returnValue==='confirmed'?{prompt:positive.value,negativePrompt:negative.value}:null);
    };
    dialog.returnValue='';
    dialog.addEventListener('close',finished,{once:true});form.addEventListener('submit',submit);positive.addEventListener('input',clearValidity);negative.addEventListener('input',refresh);
    for(const id of ['cancelGenerationPrompt','backGenerationPrompt'])deps.$(id).addEventListener('click',close);
    deps.$('resetGenerationPrompt').addEventListener('click',reset);dialog.showModal();positive.focus();
  });
}

function matchInnerFabric(pixels, mask, width, height, target=null, strength=1, onSample=()=>{}, effect="fabric", smoothing=0) {
  const auto=!target;
  if(auto){
    // Count adjacent visible colors in coarse RGB bins to tolerate fabric grain.
    const bins=new Map();
    const stride=width*4;
    let best;
    for(let i=0;i<pixels.length;i+=4){
      if(mask[i] || !pixels[i+3]) continue;
      const x=(i/4)%width;
      if(!(mask[i-stride] || mask[i+stride] || (x && mask[i-4]) || (x<width-1 && mask[i+4]))) continue;
      const r=pixels[i],g=pixels[i+1],b=pixels[i+2];
      // A warm adjacent color is only an estimate. Manual sampling bypasses this filter.
      if(effect!=='fabric' && !(r>g && g>=b && r-b>=6 && r-b<115 && r-g<75 && g-b<65 && r>35)) continue;
      const key=(r>>5)*64+(g>>5)*8+(b>>5);
      if(!bins.has(key)) bins.set(key,[0,0,0,0]);
      const bin=bins.get(key);
      bin[0]+=r; bin[1]+=g; bin[2]+=b; bin[3]++;
      if(!best || bin[3]>best[3]) best=bin;
    }
    if(!best) return 0;
    target=best.slice(0,3).map(v=>Math.round(v/best[3]));
    onSample(target);
  }
  function editable(i){
    if(!mask[i] || !pixels[i+3]) return false;
    return !auto || Math.max(Math.abs(pixels[i]-target[0]),Math.abs(pixels[i+1]-target[1]),Math.abs(pixels[i+2]-target[2]))>8;
  }
  const light=i=>.2126*pixels[i]+.7152*pixels[i+1]+.0722*pixels[i+2];
  let sum=0,count=0;
  for(let i=0;i<pixels.length;i+=4){
    if(editable(i)){sum+=light(i);count++;}
  }
  if(!count) return 0;
  const mean=sum/count;
  // Average luminance along contiguous selected runs. Keep locked pixels out of both passes.
  let filtered;
  if(effect==='smooth' && smoothing>0){
    const radius=Math.max(1,Math.min(18,Math.round(Math.min(width,height)/160)));
    filtered=new Float32Array(width*height);
    const line=new Float32Array(Math.max(width,height));
    function pass(start,step,length,vertical){
      let end=0;
      while(end<length){
        const first=end;
        while(end<length && editable(4*(start+end*step))){
          const p=start+end*step;
          line[end++]=vertical?filtered[p]:light(4*p);
        }
        let total=0,left=first,right=first;
        for(let j=first;j<end;j++){
          while(right<end && right<=j+radius) total+=line[right++];
          while(left<j-radius) total-=line[left++];
          filtered[start+j*step]=total/(right-left);
        }
        end++;
      }
    }
    for(let y=0;y<height;y++) pass(y*width,1,width,false);
    for(let x=0;x<width;x++) pass(x,width,height,true);
  }
  for(let i=0;i<pixels.length;i+=4){
    if(!editable(i)) continue;
    const original=light(i);
    const delta=original-mean+(filtered?smoothing*(filtered[i/4]-original):0);
    for(let c=0;c<3;c++){
      // Compress shadows and highlights smoothly near the limits of the gamut.
      const room=delta<0?target[c]:255-target[c];
      const tone=target[c]+(room?room*Math.tanh(delta/room):0);
      pixels[i+c]+=strength*(tone-pixels[i+c]);
    }
  }
  return count;
}

async function tintInnerLayer() {
  const src=deps.sourceImage;
  const revision=++fabricRevision;
  const output=deps.$('tintInnerOutput');
  output.replaceChildren();
  if(!src || !deps.current || !deps.editableMaskStats().selected)
    return deps.setMessage('Chọn ảnh và tô vùng trang phục cần đổi màu.','error');
  const mode=deps.$('fabricMode').value;
  if(mode==='pick' && pickedSource!==src){
    showFabricPicker();
    return deps.setMessage('Chạm vào ảnh gốc để lấy màu.','error');
  }
  const hex=deps.$('fabricHex').value.trim();
  if(mode!=='auto' && !/^#?[a-f0-9]{6}$/i.test(hex))
    return deps.setMessage('Nhập mã HEX gồm 6 ký tự, ví dụ #587BA2.','error');
  try {
    const mask=new Image();
    mask.src=deps.binaryMaskDataUrl(false);
    await mask.decode();
    if(src!==deps.sourceImage || revision!==fabricRevision) return;
    const canvas=document.createElement('canvas');
    const w=canvas.width=src.naturalWidth,h=canvas.height=src.naturalHeight;
    const ctx=canvas.getContext('2d',{willReadFrequently:true});
    ctx.imageSmoothingEnabled=false;
    ctx.drawImage(mask,0,0,w,h);
    const selection=ctx.getImageData(0,0,w,h);
    ctx.clearRect(0,0,w,h);
    ctx.drawImage(src,0,0,w,h);
    const image=ctx.getImageData(0,0,w,h);
    const target=mode==='auto'?null:hex.match(/[a-f0-9]{2}/gi).map(v=>parseInt(v,16));
    const effect=deps.$('fabricEffect').value;
    const count=matchInnerFabric(image.data,selection.data,w,h,target,Number(deps.$('fabricStrength').value)/100,setFabricColor,
      effect,Number(deps.$('fabricSmooth').value)/100);
    if(!count && effect!=='fabric' && !target)
      return deps.setMessage('Không tìm được tông da phù hợp sát vùng tô. Hãy hút màu từ tay hoặc chân trên ảnh gốc.','error');
    if(!count) return deps.setMessage('Không tìm thấy màu khác biệt sát vùng tô. Hãy hút màu hoặc chọn màu thủ công.','error');
    ctx.putImageData(image,0,0);
    const result=canvas.toDataURL('image/png');
    const link=document.createElement('a');
    link.href=result;
    link.download='trang-phuc.png';
    link.textContent='Lưu ảnh đã đổi màu (PNG)';
    canvas.style.width='100%';
    output.replaceChildren(canvas,link);
    deps.showCompare(deps.current.url,result);
    deps.setMessage('Đã đổi màu. Kiểm tra vùng tô trước khi lưu PNG.','success');
  } catch(error){deps.setMessage(error.message,'error');}
}

let fabricRevision=0,pickedSource=null;
function setFabricColor(rgb){
  const hex='#'+Array.from(rgb).slice(0,3).map(v=>v.toString(16).padStart(2,'0')).join('');
  deps.$('fabricColor').value=hex;
  deps.$('fabricHex').value=hex.toUpperCase();
}
function clearFabricPreview(){
  fabricRevision++;
  deps.$('tintInnerOutput').replaceChildren();
}
function showFabricPicker(){
  clearFabricPreview();
  pickedSource=null;
  const box=deps.$('fabricPicker'),src=deps.sourceImage;
  box.hidden=deps.$('fabricMode').value!=='pick';
  box.replaceChildren();
  if(box.hidden) return;
  if(!src){box.textContent='Hãy chọn ảnh gốc trước.';return;}
  const img=new Image();
  img.src=src.src;
  img.alt='Chạm vào ảnh để lấy màu';
  img.style.cssText='width:100%;height:auto;cursor:crosshair';
  img.onclick=e=>{
    if(src!==deps.sourceImage) return showFabricPicker();
    const rect=img.getBoundingClientRect();
    const x=Math.min(src.naturalWidth-1,Math.floor((e.clientX-rect.left)*src.naturalWidth/rect.width));
    const y=Math.min(src.naturalHeight-1,Math.floor((e.clientY-rect.top)*src.naturalHeight/rect.height));
    const sample=document.createElement('canvas');
    sample.width=sample.height=1;
    const ctx=sample.getContext('2d');
    ctx.drawImage(src,x,y,1,1,0,0,1,1);
    setFabricColor(ctx.getImageData(0,0,1,1).data);
    pickedSource=src;
    clearFabricPreview();
  };
  box.append(img.alt,img);
}
async function runInpaint() {
  if(descriptionTryonRunning)return deps.setMessage('Hãy hoàn tất tác vụ thay trang phục hiện tại.', 'error');
  if (!deps.current || !deps.sourceImage) return deps.setMessage('Hãy chọn ảnh cần chỉnh sửa trước.', 'error');
  if(typeof syncRemovalFillMode==='function')syncRemovalFillMode();
  const maskStats = deps.editableMaskStats();
  if(maskStats.overlap && !window.confirm(maskStats.overlap+' pixel nằm trong cả vùng xóa và vùng bảo vệ. Các pixel này sẽ giữ nguyên. Tiếp tục?')){
    deps.$('inspectSelection')?.click();
    return;
  }
  if (maskStats.selected < maskStats.minimum) {
    deps.showMaskGuide(maskStats);
    return;
  }
  if(inpaintPromptReviewPending||deps.activeJobId)return deps.setMessage('Hãy hoàn tất xác nhận hoặc tác vụ hiện tại.', 'error');
  const selectedObject=deps.$('accessoryPreset').selectedOptions[0];
  const preset=selectedObject.dataset.preset||selectedObject.value;
  const request={
        sampleId: deps.current.id,
        modelId: deps.$('inpaintModelSelect').value,
        removalPreset: selectedObject.value,
        removalTarget: ['sleepwear','underwear','mannequin'].includes(preset)?'custom':preset,
        objectLabel: deps.$('inpaintObjectLabel')?.value?.trim() || selectedObject.dataset.classes || '',
        fillMode: deps.$('inpaintFillMode').value,
        forbiddenReplacement: deps.$('inpaintFillMode').value==='base_layer'?'':['sleepwear','underwear','mannequin'].includes(preset)?'':['outfit','shirt'].includes(preset)?'upper-body garment':preset==='pants'?'lower-body garment':'replacement object',
        editableMask: deps.binaryMaskDataUrl(false),
        protectedDetailMask: deps.binaryMaskDataUrl(false,true),
        prompt: deps.$('inpaintPrompt').value,
        negativePrompt: deps.$('inpaintNegativePrompt').disabled ? '' : deps.$('inpaintNegativePrompt').value,
        seed: deps.seedForRun('inpaintSeed'),
        count: Number(deps.$('inpaintCount').value),
        expand: Number(deps.$('maskExpand').value),
        garmentStructure: {
          enabled: deps.$('garmentGuard')?.checked === true,
          level: deps.$('garmentLevel')?.value || 'balanced',
          seams: deps.$('garmentSeams')?.checked === true,
          contours: deps.$('garmentContours')?.checked === true,
          repair: deps.$('garmentRepair')?.checked === true,
          preview: deps.$('garmentProtectionPreview')?.checked === true,
        },
        removalSurface: deps.$('removalSurface')?.value || 'auto',
        removeEdgeHalo: deps.$('removeEdgeHalo')?.checked === true,
        removeContactShadow: deps.$('removeContactShadow')?.checked === true,
        repairContactEdge: deps.$('removeContactShadow')?.checked === true,
        blur: Number(deps.$('maskBlur').value),
        steps: Number(deps.$('inpaintSteps').value),
        strength: Number(deps.$('inpaintStrength').value),
        guidance: Number(deps.$('inpaintGuidance').value),
        cropPadding: Number(deps.$('cropPadding').value), contextRatio: 0.30,
        maxSide: Number(deps.$('inpaintResolution').value),
        useModelProfile: true,
        semanticCheck: true,
        ...globalThis.RemovalReview.options(),
      };
  const fill=deps.$('inpaintFillMode');
  const instruction=deps.$('inpaintFillModePrompt');
  if(!['background','base_layer','reconstruct_body','restore_person'].includes(request.fillMode))return deps.setMessage('Hãy chọn cách lấp vùng xóa.', 'error');
  const useModel=request.removalEngine!=='local';
  if(request.removalEngine==='locked'&&request.modelId==='powerpaint-v2-1'&&request.fillMode==='background'){
    const mode=deps.$('powerPaintMode')?.value;
    if(mode==='size'&&maskStats.coverage<=.05)request.modelId='big-lama';
    if(mode==='edges')request.refineLamaEdges=true;
    if((request.refineLamaEdges||request.modelId==='big-lama')&&!window.ATELIER_INPAINT_MODELS.some(m=>m.id==='big-lama'&&m.ready&&m.operationalReady!==false))
      return deps.setMessage('Chế độ này cần cài Big-LaMa.', 'error');
  }
  const restorePerson=request.fillMode==='restore_person';
  if(restorePerson)Object.assign(request,{clothingProtectionMask:window.ClothingPreview?.mask(),prompt:'',negativePrompt:'',autoRetry:false,semanticCheck:false,
    removalTarget:'custom',forbiddenReplacement:'',removalEngine:'locked',compositeExpand:0,expand:0});
  const quickRemoval=useModel&&request.modelId==='big-lama';
  if(restorePerson&&request.clothingProtectionMask){
    request.editableMask=deps.binaryMaskDataUrl(false,false,true);
    request.protectedDetailMask=deps.binaryMaskDataUrl(false,true,true);
  }
  if(useModel&&['big-lama','powerpaint-v2-1'].includes(request.modelId)&&request.fillMode!=='background'&&!restorePerson)
    return deps.setMessage('Hãy chọn Phục hồi nền trong mục Cách lấp vùng.', 'error');
  if(quickRemoval)Object.assign(request,{prompt:'',negativePrompt:'',count:1,autoRetry:false});
  if(useModel&&!quickRemoval&&!restorePerson){
    if (['sleepwear','underwear','mannequin'].includes(deps.$('accessoryPreset').value) && !deps.$('inpaintPrompt').value.trim()) return deps.setMessage('Preset này đang trống. Hãy nhập mô tả trong Studio hoặc chỉnh sửa tại màn Prompt trước khi tạo ảnh.', 'error');
    if(deps.studioResultInstructionsDirty())return deps.setMessage('Hãy lưu hướng dẫn kết quả sau khi xóa trước khi tạo ảnh.', 'error');
    if(instruction.disabled||!instruction.value.trim())return deps.setMessage('Chưa tải được hướng dẫn lấp vùng xóa. Hãy tải lại Studio.', 'error');
    request.fillInstruction=instruction.value.trim();
  }
  const inputSource=deps.current, originalImage=deps.sourceImage;
  const originalVersion=deps.history?.at(-1);
  let confirmedPrompts;
  inpaintPromptReviewPending=true;
  try{
    if(request.removalEngine!=='locked'||request.adaptiveRetry||request.tileRemoval||request.adaptiveMemory){
      const health=await fetch('/api/system-check',{cache:'no-store'}).then(r=>r.json());
      if(!(health.objectRemovalVersion>=36))throw Error('Dịch vụ AI chưa nạp Xóa vật thể V3.6. Khi hàng đợi rảnh, hãy khởi động lại dịch vụ AI.');
    }
    if(useModel&&!quickRemoval&&!restorePerson){
      const preservation=deps.$('inpaintPreservationPrompt').value.trim();
      const prompt=[request.prompt.trim(),request.fillInstruction,preservation].filter(Boolean).join('\n');
      const {modelId,fillMode,fillInstruction,removalPreset,removalTarget,forbiddenReplacement,negativePrompt}=request;
      const preview={modelId,fillMode,fillInstruction,removalPreset,removalTarget,forbiddenReplacement,negativePrompt,previewPrompt:prompt};
      const response=await fetch('/api/inpaint-prompts',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(preview)});
      const result=await response.json();
      if(!response.ok||!result.ok)throw new Error(result.error||'Không thể tổng hợp prompt');
      if(result.prompt!==prompt||typeof result.negativePrompt!=='string'||fill.value!==request.fillMode)
        throw Error('Hướng dẫn lấp vùng xóa đã thay đổi. Hãy tải lại Studio và kiểm tra trước khi chạy.');
      confirmedPrompts=await reviewGenerationPrompts(result,{modelId:request.modelId,fillMode:request.fillMode,fillInstruction:request.fillInstruction});
      if(!confirmedPrompts)return;
      request.promptEdited=confirmedPrompts.prompt!==result.prompt||
        confirmedPrompts.negativePrompt!==result.negativePrompt;
      Object.assign(request,confirmedPrompts);
    }
    if(fill.value!==request.fillMode||selectedObject.value!==deps.$('accessoryPreset').selectedOptions[0]?.value||
       (request.fillInstruction&&(instruction.value.trim()!==request.fillInstruction||deps.studioResultInstructionsDirty())))
      throw Error('Vật thể hoặc cách lấp vùng xóa đã thay đổi. Hãy xác nhận lại prompt.');
    if(inputSource!==deps.current||originalImage!==deps.sourceImage||deps.history?.at(-1)!==originalVersion)
      throw Error('Ảnh hoặc vùng chọn đã thay đổi. Hãy kiểm tra lại.');
    if(deps.activeJobId)return deps.setMessage('Một tác vụ khác đang chạy. Hãy thử lại sau.', 'error');
  }catch(error){deps.setMessage(error.message,'error');return;}
  finally{inpaintPromptReviewPending=false;}
  deps.setMessage('Đang kiểm tra ảnh và chuẩn bị Inpainting…');
  const wasDisabled=fill.disabled;
  fill.dataset.runningMode=request.fillMode;
  fill.dataset.runningPrompt=confirmedPrompts?.prompt??instruction.value;
  fill.disabled=true;
  deps.showStudioResultInstructions();
  const jobId=deps.createJobId('inpaint');deps.setActiveJob(jobId);let jobSucceeded=false,jobError='';
  try {
    const response = await fetch('/api/inpaint', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({...request, jobId, confirmedPrompts}),
    });
    const result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'Không thể inpaint');
    jobSucceeded=true;
    globalThis.RemovalReview.remember(result,inputSource,request);
    if(deps.sourceImage!==originalImage||deps.studioMode!=='inpaint'){
      deps.setMessage('Đã lưu kết quả trong Lịch sử xóa.','success');return;
    }
    deps.currentRunDirectory = result.directory;
    const sourceCard = `<article class="result-card"><img src="${deps.current.url}" alt="Ảnh gốc"><p>Ảnh gốc</p></article>`;
    const preview = result.structurePreview ? `<article class="result-card" data-structure-preview><img src="${result.structurePreview}" alt="Cấu trúc trang phục"><p>Xanh lá là vùng bảo vệ. Vàng là đường nối dự kiến.</p></article>` : '';
    function structureNote(info) {
      if (!info) return request.garmentStructure.enabled
        ? '<br><strong>Chưa có xác nhận bảo vệ trang phục. Kiểm tra phiên bản dịch vụ AI.</strong>' : '';
      const label = {light:'Nhẹ', balanced:'Cân bằng', high:'Cao'}[info.effectiveLevel];
      return `<br>Bảo toàn ${label} · Giữ ${info.protectedPixels} px · Nối ${info.repaired}/${info.checked} đoạn đã kiểm tra`;
    }
    deps.$('resultsGrid').innerHTML = sourceCard + preview + result.results.map((item) => `
      <article class="result-card" data-removal-result>
        <img src="${item.image}" alt="Kết quả seed ${item.seed}">
        <p>Seed ${item.seed} · ${result.width} × ${result.height} · ${result.device}<br>Thay đổi ngoài mask: ${(item.outsideMaskMAE * 100).toFixed(3)}% · ${item.removalCheck?.statusLabel||'Chưa kiểm tra phần còn sót'}${structureNote(item.removalCheck?.garmentStructure)}</p>
        <button data-seed="${item.seed}">Chọn làm kết quả chính</button>
      </article>`).join('');
    for (const button of deps.$('resultsGrid').querySelectorAll('[data-seed]')) {
      button.addEventListener('click', () => deps.selectPrimary(Number(button.dataset.seed), button));
    }
    globalThis.RemovalReview.attach(result,inputSource);
    const selected = result.results.find((item)=>item.seed===result.selectedSeed) || result.results[0];
    deps.presentStudioResults(deps.current.url,selected?.image||'');
    if (selected) deps.showCompare(deps.current.url, selected.image);
    deps.setMessage(`Đã tạo ${result.results.length} phương án bằng ${result.modelName||'model mặc định'} · ${result.removalPassed||0} vượt kiểm tra nhận diện. Hãy xem lại nền và đường biên trước khi chọn.`, result.removalPassed ? 'success' : 'info');
  } catch (error) { jobError=error.message;deps.setMessage(error.message, 'error'); }
  finally {
    delete fill.dataset.runningMode;
    delete fill.dataset.runningPrompt;
    if(fill.dataset.nextMode)fill.value=fill.dataset.nextMode;
    fill.disabled=fill.dataset.nextDisabled===undefined?wasDisabled:fill.dataset.nextDisabled==='true';
    delete fill.dataset.nextMode;
    delete fill.dataset.nextDisabled;
    deps.showStudioResultInstructions();
    await deps.settleJob(jobId,jobSucceeded?'completed':'failed',jobError);
  }
}
return {bindings:{get save(){return save;},set save(value){save=value;},
get inpaintPromptReviewPending(){return inpaintPromptReviewPending;},set inpaintPromptReviewPending(value){inpaintPromptReviewPending=value;},
get reviewGenerationPrompts(){return reviewGenerationPrompts;},set reviewGenerationPrompts(value){reviewGenerationPrompts=value;},
get runInpaint(){return runInpaint;},set runInpaint(value){runInpaint=value;}},steps:[
function initialize(){
(inpaintPromptReviewPending = false);
deps.$('fabricEffect')?.addEventListener('change',e=>{
  const body=e.target.value!=='fabric';
  deps.$('fabricBodyHint').hidden=!body;
  deps.$('fabricSmoothBox').hidden=e.target.value!=='smooth';
  deps.$('fabricMode').options[0].textContent=body?'Ước lượng màu da sát vùng tô':'Tự động lấy màu sát vùng tô';
  deps.$('tintInnerLayer').textContent=body?'Xem trước hiệu ứng':'Xem trước màu trang phục';
  clearFabricPreview();
});
deps.$('fabricSmooth')?.addEventListener('input',e=>{
  deps.$('fabricSmoothValue').textContent=e.target.value+'%';
  clearFabricPreview();
});
deps.$('fabricMode')?.addEventListener('change',showFabricPicker);
for(const id of ['fabricColor','fabricHex']){
  deps.$(id)?.addEventListener('input',()=>{
    deps.$('fabricMode').value='custom';
    showFabricPicker();
    const value=deps.$(id).value.trim();
    if(id==='fabricColor') deps.$('fabricHex').value=value.toUpperCase();
    else if(/^#?[a-f0-9]{6}$/i.test(value)) deps.$('fabricColor').value='#'+value.slice(-6);
  });
}
deps.$('fabricStrength')?.addEventListener('input',e=>{
  deps.$('fabricPercent').textContent=e.target.value+'%';
  clearFabricPreview();
});


deps.$('tintInnerLayer')?.addEventListener('click',tintInnerLayer);
}
]};
};
