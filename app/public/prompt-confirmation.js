// Show every prompt a task may send, let the user edit it, then return the exact
// confirmed text. The AI service refuses any other text for that run.
window.PromptConfirmation=(()=>{
  'use strict';
  const el=id=>document.getElementById(id);
  const VERSION=1;
  const OUTDATED='Studio hoặc dịch vụ AI đang chạy bản cũ nên chưa liệt kê được prompt. Khi hàng đợi rảnh, hãy khởi động lại rồi chạy lại.';
  const STALE='Ảnh, vùng chọn hoặc thiết lập đã đổi trong lúc xem prompt. Hãy kiểm tra và xác nhận lại.';
  const previews=new Map();
  let busy=false;

  // Images and masks never change the text, so they stay out of the plan request.
  function textOnly(value){
    if(typeof value==='string')return value.startsWith('data:')?undefined:value;
    if(Array.isArray(value))return value.map(textOnly);
    if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([key,item])=>[key,textOnly(item)]));
    return value;
  }
  async function loadPlan(task,request,steps){
    const description=textOnly(request);delete description.confirmedPrompts;
    if(steps)description.confirmedPrompts={version:VERSION,steps};
    const response=await fetch('/api/prompt-plan',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({task,request:description})});
    const result=await response.json().catch(()=>({}));
    // An older web server answers an unknown POST with 405, an older AI service with 404.
    if([404,405].includes(response.status))throw new Error(OUTDATED);
    if(!response.ok||!result.ok)throw new Error(result.error||'Không thể liệt kê prompt của tác vụ.');
    return result;
  }
  // A seed only changes the variation, so it does not call for another confirmation.
  function settingsKey(request,plan){
    const settings={...request};for(const name of ['preview','previewX','previewY','seed','jobId','confirmedPrompts'])delete settings[name];
    return JSON.stringify([settings,plan.steps.map(step=>[step.id,step.prompt,step.negativePrompt])]);
  }
  const make=(tag,className='',text='')=>{const node=document.createElement(tag);if(className)node.className=className;if(text)node.textContent=text;return node;};
  const exceeds=(count,limit)=>count!=null&&count>limit;
  const tooLong=step=>!step.truncates&&step.encoders.some(item=>exceeds(item.tokens,item.limit)||(step.supportsNegative&&exceeds(item.negativeTokens,item.limit)));

  function renderTokens(panel,step){
    if(step.tokenError||!step.encoders.length){panel.replaceChildren(make('p','',step.tokenError||'Chưa xác định được số token.'));return;}
    panel.replaceChildren(...step.encoders.map(item=>{
      const article=make('article','encoder-prompt encoder-'+(item.kind==='t5'?'t5':'clip'));
      const over=exceeds(item.tokens,item.limit)||(step.supportsNegative&&exceeds(item.negativeTokens,item.limit));
      const negative=step.supportsNegative&&item.negativeTokens!=null?` · negative ${item.negativeTokens} / ${item.limit}`:'';
      article.append(make('strong','',`${item.name} · ${item.tokens} / ${item.limit} token${negative}`));
      if(over)article.append(make('small','prompt-over-limit',step.truncates?'Vượt giới hạn: model sẽ bỏ phần cuối.':'Vượt giới hạn: hãy rút ngắn trước khi chạy.'));
      // FLUX gives CLIP a shorter overview; show it whenever it differs from the full text.
      if(item.prompt&&item.prompt.trim()!==step.prompt.trim())article.append(make('pre','',item.prompt));
      return article;
    }));
  }
  function textField(id,label,text,rows,locked,onInput){
    const node=make('div','prompt-field'),heading=make('div','prompt-field-heading'),caption=make('label','',label),restore=make('button','','Khôi phục'),area=document.createElement('textarea');
    caption.htmlFor=area.id=id;area.rows=rows;area.readOnly=locked;area.value=text;restore.type='button';restore.hidden=true;
    restore.setAttribute('aria-label',`Khôi phục ${label.toLowerCase()} ban đầu`);
    const original=area.value;
    const changed=()=>area.value!==original;
    const update=()=>{area.setCustomValidity('');restore.hidden=!changed();onInput();};
    const reset=()=>{if(!changed())return;area.value=original;update();};
    area.addEventListener('input',update);restore.addEventListener('click',()=>{reset();area.focus();});
    heading.append(caption,restore);node.append(heading,area);
    return {node,area,changed,reset};
  }
  function stepCard(step,index,total,onInput){
    const node=make('fieldset','prompt-step');node.append(make('legend','',total>1?`${index+1}. ${step.label}`:step.label));
    if(step.condition)node.append(make('p','prompt-step-condition',step.condition));
    node.append(make('p','prompt-step-model','Model: '+step.model));
    if(step.locked)node.append(make('p','prompt-safety','Nội dung an toàn cố định, chỉ xem.'));
    const prompt=textField(`generationPrompt-${index}`,'Prompt',step.editPrompt,total>1?4:8,step.locked,onInput);node.append(prompt.node);
    if(step.safetyText)node.append(make('p','prompt-safety','Luôn gửi kèm: '+step.safetyText));
    let negative=null;
    if(step.supportsNegative){negative=textField(`generationNegativePrompt-${index}`,'Negative prompt',step.negativePrompt,total>1?2:4,step.locked,onInput);node.append(negative.node);}
    else node.append(make('small','','Bước này không dùng negative prompt.'));
    const tokens=make('section','encoder-prompts');tokens.setAttribute('aria-live','polite');tokens.setAttribute('aria-label','Số token · '+step.label);renderTokens(tokens,step);node.append(tokens);
    return {step,node,prompt,negative,tokens,
      changed:()=>prompt.changed()||Boolean(negative?.changed()),
      reset(){prompt.reset();negative?.reset();},
      // Unedited text is sent as assembled, with the safety sentence in its original place.
      value:()=>({prompt:prompt.changed()?prompt.area.value:step.prompt,negativePrompt:negative?.changed()?negative.area.value:step.negativePrompt})};
  }
  function ask(task,request,plan,{title='',note=''}){
    const dialog=el('generationPromptDialog'),form=el('generationPromptForm'),status=el('generationPromptStatus'),confirm=el('confirmGenerationPrompt');
    let cards=[],latest=plan,revision=0,timer,closed=false,outcome=null;
    const collect=()=>Object.fromEntries(cards.map(card=>[card.step.id,card.value()]));
    const edited=()=>cards.some(card=>card.changed());
    const show=result=>{latest=result;for(const card of cards)renderTokens(card.tokens,result.steps.find(step=>step.id===card.step.id)||card.step);};
    const count=async()=>{
      clearTimeout(timer);const version=++revision;
      const result=edited()?await loadPlan(task,request,collect()):plan;
      if(!closed&&version===revision)show(result);
      return {result,current:version===revision};
    };
    const schedule=()=>{
      status.textContent='';clearTimeout(timer);++revision;
      if(cards.some(card=>!card.prompt.area.value.trim()))return;
      for(const card of cards)if(card.changed())card.tokens.replaceChildren(make('p','','Đang đếm token…'));
      timer=setTimeout(()=>count().catch(error=>{if(!closed)status.textContent=error.message;}),300);
    };
    cards=plan.steps.map((step,index)=>stepCard(step,index,plan.steps.length,schedule));
    el('generationPromptTitle').textContent=title?'Xác nhận prompt · '+title:'Xác nhận prompt';
    el('generationPromptNote').textContent=[note,plan.steps.length>1?`Tác vụ này có ${plan.steps.length} bước dùng prompt.`:''].filter(Boolean).join(' ');
    el('generationPromptNote').hidden=!el('generationPromptNote').textContent;
    el('generationPromptSteps').replaceChildren(...cards.map(card=>card.node));
    status.textContent='';confirm.disabled=false;
    return new Promise(resolve=>{
      const close=()=>dialog.close();
      const resetAll=()=>{for(const card of cards)card.reset();};
      const reject=(card,message)=>{card.prompt.area.setCustomValidity(message);card.prompt.area.reportValidity();};
      const submit=async event=>{
        event.preventDefault();if(confirm.disabled)return;
        const blank=cards.find(card=>!card.prompt.area.value.trim());if(blank)return reject(blank,'Hãy nhập prompt trước khi xác nhận.');
        confirm.disabled=true;
        try{
          const {result,current}=await count();if(closed||!current)return;
          const long=result.steps.find(tooLong);
          if(long)return reject(cards.find(card=>card.step.id===long.id),'Nội dung vượt giới hạn token của model. Hãy rút ngắn.');
          outcome={confirmedPrompts:{version:VERSION,steps:Object.fromEntries(result.steps.map(step=>[step.id,{prompt:step.prompt,negativePrompt:step.negativePrompt}]))},edited:edited(),steps:latest.steps};
          dialog.close();
        }catch(error){if(!closed)status.textContent=error.message;}
        finally{confirm.disabled=false;}
      };
      const finished=()=>{
        closed=true;++revision;clearTimeout(timer);form.removeEventListener('submit',submit);
        for(const id of ['cancelGenerationPrompt','backGenerationPrompt'])el(id).removeEventListener('click',close);
        el('resetGenerationPrompt').removeEventListener('click',resetAll);
        resolve(outcome);
      };
      dialog.addEventListener('close',finished,{once:true});form.addEventListener('submit',submit);
      for(const id of ['cancelGenerationPrompt','backGenerationPrompt'])el(id).addEventListener('click',close);
      el('resetGenerationPrompt').addEventListener('click',resetAll);
      el('resetGenerationPrompt').hidden=plan.steps.every(step=>step.locked);
      dialog.showModal();form.scrollTop=0;
      (cards.find(card=>!card.step.locked)?.prompt.area||confirm).focus();
    });
  }
  /**
   * Returns null when the user goes back, otherwise the text to send with the job.
   * A task without prompts returns no confirmation and opens no dialog.
   * watch() describes the image, masks and settings; a change while reviewing is an error.
   * preview: true remembers the confirmation so the matching apply (preview: false) does not ask again.
   */
  async function review(task,request,{title,note,watch,preview}={}){
    if(busy)return null;
    const app=globalThis.AtelierApp,pending=app?.inpaintPromptReviewPending;
    busy=true;if(app)app.inpaintPromptReviewPending=true;
    try{
      const before=watch&&JSON.stringify(watch());
      const plan=await loadPlan(task,request);
      const unchanged=()=>{if(watch&&JSON.stringify(watch())!==before)throw new Error(STALE);};
      if(!plan.steps.length){unchanged();return {confirmedPrompts:undefined,edited:false,steps:[]};}
      const key=preview===undefined?'':settingsKey(request,plan),saved=previews.get(task);previews.delete(task);
      const outcome=preview===false&&saved?.key===key?saved.outcome:await ask(task,request,plan,{title,note});
      if(!outcome)return null;
      unchanged();
      if(app?.activeJobId)throw new Error('Một tác vụ khác đang chạy. Hãy thử lại sau.');
      if(preview===true)previews.set(task,{key,outcome});
      return outcome;
    }finally{busy=false;if(app)app.inpaintPromptReviewPending=pending;}
  }
  return {review,isOpen:()=>busy};
})();
