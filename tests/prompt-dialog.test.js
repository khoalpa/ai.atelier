const assert=require('assert');
const {setup,step,settle,plain}=require('./helpers/prompt-dialog');
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
(async()=>{
  // Several steps, with an edit to one of them.
  let app={activeJobId:'',inpaintPromptReviewPending:false},ui=setup({app,steps:()=>[step('outpaint'),step('detail',{condition:'Chỉ chạy khi cần.',safetyText:'fixed safety',prompt:'default detail, fixed safety.'}),step('fixed',{locked:true})]});
  let pending=ui.review('outpaint',{sampleId:'a',protectedDetailMask:'data:image/png;base64,AAAA',nested:{mask:'data:image/png;base64,BBBB',keep:1}},{title:'Mở rộng ảnh',note:'Dùng cho cả 3 ảnh.'});await settle();
  assert(ui.dialog.open);assert.equal(app.inpaintPromptReviewPending,true,'Other tasks wait while the dialog is open');
  assert.deepEqual(ui.plans[0],{task:'outpaint',request:{sampleId:'a',nested:{keep:1}}},'Images stay out of the plan request');
  assert.equal(ui.cards().length,3);assert(ui.cards()[1].textContent.includes('Chỉ chạy khi cần.'));assert(ui.cards()[1].textContent.includes('Luôn gửi kèm: fixed safety'));
  assert(ui.prompt(2).readOnly&&!ui.prompt(0).readOnly);assert(ui.get('generationPromptNote').textContent.includes('Dùng cho cả 3 ảnh.'));
  assert.equal(await ui.review('outpaint',{}),null,'A second review cannot open');
  ui.type(ui.prompt(0),'my text');ui.type(ui.negative(0),'noise');
  const restore=ui.cards()[0].all(item=>item.tagName==='button')[0];assert.equal(restore.hidden,false);
  restore.click();assert.equal(ui.prompt(0).value,'default outpaint');assert.equal(ui.negative(0).value,'noise','Each text is restored on its own');
  ui.type(ui.prompt(0),'my text');await ui.submit();let result=plain(await pending);
  assert.deepEqual(result.confirmedPrompts,{version:1,steps:{outpaint:{prompt:'my text',negativePrompt:'noise'},detail:{prompt:'default detail, fixed safety.',negativePrompt:''},fixed:{prompt:'default fixed',negativePrompt:''}}});
  assert.equal(result.edited,true);assert.equal(app.inpaintPromptReviewPending,false);
  // Blank text and text over the limit are refused; PowerPaint cuts the text itself.
  ui=setup();pending=ui.review('text-to-image',{});await settle();
  ui.type(ui.prompt(),'  ');await ui.submit();assert(ui.dialog.open);assert(ui.prompt().validation);
  ui.type(ui.prompt(),'word '.repeat(80).trim());await ui.submit();assert(ui.dialog.open);assert(ui.prompt().validation.includes('giới hạn token'));
  ui.type(ui.prompt(),'short');await ui.submit();assert.equal((await pending).confirmedPrompts.steps.main.prompt,'short');
  ui=setup({steps:()=>[step('main',{truncates:true})]});pending=ui.review('inpaint',{});await settle();
  ui.type(ui.prompt(),'word '.repeat(80).trim());await ui.submit();assert((await pending).edited);
  // An edit made while the last count is running is not confirmed by accident.
  ui=setup();pending=ui.review('inpaint',{});await settle();ui.type(ui.prompt(),'first');
  let release;ui.state.delay=new Promise(resolve=>{release=resolve;});await ui.submit();ui.type(ui.prompt(),'second');release();await settle();
  assert(ui.dialog.open);ui.state.delay=null;await ui.submit();assert.equal((await pending).confirmedPrompts.steps.main.prompt,'second');
  // No prompt, no dialog.
  ui=setup({steps:()=>[]});result=await ui.review('tryon',{});assert.equal(result.confirmedPrompts,undefined);assert(!ui.dialog.open);
  // Closing cancels; a changed image, a service error or an outdated service stops the run.
  ui=setup();pending=ui.review('inpaint',{});await settle();ui.dialog.close();assert.equal(await pending,null);
  let image='a';pending=ui.review('inpaint',{},{watch:()=>[image]});await settle();image='b';ui.get('generationPromptForm').dispatchEvent(new Event('submit',{cancelable:true}));
  await assert.rejects(pending,/đã đổi trong lúc xem prompt/);
  app={activeJobId:'',inpaintPromptReviewPending:false};ui=setup({app});pending=ui.review('inpaint',{});await settle();app.activeJobId='other';
  ui.get('generationPromptForm').dispatchEvent(new Event('submit',{cancelable:true}));await assert.rejects(pending,/tác vụ khác đang chạy/);assert.equal(app.inpaintPromptReviewPending,false);
  for(const status of [404,405]){ui=setup({status});await assert.rejects(ui.review('inpaint',{}),/khởi động lại/);}
  ui=setup({status:500});await assert.rejects(ui.review('inpaint',{}),/Lỗi dịch vụ/);assert(!ui.dialog.open);
  // A preview's confirmation is reused once for the matching apply, and only for it.
  let text='default main';ui=setup({steps:()=>[step('main',{prompt:text,editPrompt:text})]});
  const preview=async()=>{pending=ui.review('makeup',{lip:'red',seed:1,preview:true},{preview:true});await settle();ui.type(ui.prompt(),'edited look');await ui.submit();return pending;};
  await preview();result=await ui.review('makeup',{lip:'red',seed:9,preview:false},{preview:false});
  assert(!ui.dialog.open);assert.equal(result.confirmedPrompts.steps.main.prompt,'edited look');
  for(const change of [()=>({lip:'red'}),()=>({lip:'pink'}),()=>{text='new default';return {lip:'red'};}]){
    if(change()?.lip==='pink'||text==='new default'){text='default main';await preview();}
    pending=ui.review('makeup',{...change(),seed:1,preview:false},{preview:false});await settle();assert(ui.dialog.open,'Changed or already used confirmations ask again');
    ui.dialog.close();assert.equal(await pending,null);
  }
  await wait(0);
  console.log('OK: multi-step review, edits, restore, limits, safety text, stale input, outdated service and preview reuse.');
})().catch(error=>{console.error(error);process.exitCode=1;});
