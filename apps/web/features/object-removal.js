'use strict';
// Removing an object needs a wider selection and no clothing guard. Anything that
// concerns a person or clothing keeps the previous path, settings and prompt.
window.ObjectRemoval=(()=>{
  const app=()=>window.AtelierApp,$=id=>document.getElementById(id);
  const PRESETS=['wire','tableware','furniture','outdoor','lettering','debris'];
  // Names of people, body parts and clothing, in both languages people type here. The
  // service also looks at the photo, so an ambiguous word such as "ring" is left out.
  const PERSON=new RegExp('(^|[^\\p{L}])('+[
    'person','people','man','men','woman','women','boy','girl','child','children','kid','baby','human','bystander','mannequin',
    'face','head','hair','hand','arm','leg','foot','feet','finger','body','skin','tattoo','beard',
    'cloth','clothes','clothing','garment','outfit','suit','shirt','t-shirt','blouse','sweater','hoodie','jacket','blazer','coat','vest','cardigan',
    'pants','trousers','jeans','shorts','skirt','dress','dresses','gown','robe','uniform','underwear','bra','panties','lingerie','bikini','swimsuit','sleepwear','pajamas',
    'sock','stocking','tights','shoe','sandal','boot','sneaker','glove','scarf','hat','helmet','glasses','sunglasses','necklace','earring','bracelet',
    'người','đàn ông','phụ nữ','cô gái','chàng trai','em bé','trẻ em','ma-nơ-canh','khuôn mặt','tóc','bàn tay','cánh tay','ngón tay','bàn chân','làn da','hình xăm',
    'áo','quần','váy','đầm','đồ lót','đồ ngủ','đồ bơi','trang phục','đồng phục','vớ','giày','dép','găng tay','khăn','cà vạt','thắt lưng','mũ','nón','kính mắt','trang sức'
  ].join('|')+')s?(?![\\p{L}])','iu');
  let last=null;
  const hint=text=>{const field=$('objectRegionHint');if(field)field.textContent=text;};
  function active(){
    if($('inpaintFillMode')?.value!=='background'||$('removalEngine')?.value==='local')return false;
    const preset=$('accessoryPreset')?.value,label=$('inpaintObjectLabel')?.value.trim()||'';
    if(PERSON.test(label))return false;
    // An unnamed custom selection may be anything, including a person.
    return PRESETS.includes(preset)||(preset==='custom'&&Boolean(label));
  }
  function read(){
    const a=app(),{width,height}=a.maskCanvas,data=a.maskCtx.getImageData(0,0,width,height).data;
    const pixels=new Uint8Array(width*height);
    for(let i=0;i<pixels.length;i++)pixels[i]=Number(data[i*4+3]>0);
    return pixels;
  }
  function overlap(a,b){
    let both=0,any=0;
    for(let i=0;i<a.length;i++){both+=a[i]&b[i];any+=a[i]|b[i];}
    return any?both/any:0;
  }
  // A correction of the widened area, or going back with Undo, is the person's decision.
  const edited=now=>last&&last.source===app().sourceImage&&last.before.length===now.length&&
    (overlap(now,last.before)===1||overlap(now,last.after)>=.5);
  async function request(widen){
    const a=app(),source=a.sourceImage,mask=a.binaryMaskDataUrl(false),locked=a.binaryMaskDataUrl(false,true),before=read();
    const response=await fetch('/api/object-region',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({sampleId:a.current.id,editableMask:mask,protectedDetailMask:locked,widen})});
    const result=await response.json().catch(()=>({}));
    if(response.status===404)throw Error('Dịch vụ AI chưa có phần xóa đồ vật mới. Khi hàng đợi rảnh, hãy khởi động lại dịch vụ AI.');
    if(!response.ok||!result.ok)throw Error(result.error||'Không nới được vùng chọn.');
    if(a.sourceImage!==source||a.studioMode!=='inpaint'||a.binaryMaskDataUrl(false)!==mask||a.binaryMaskDataUrl(false,true)!==locked)
      throw Error('Ảnh hoặc vùng chọn đã đổi. Hãy thử lại.');
    if(result.person)hint('Vùng chọn chạm vào người, nên vùng, phần bảo vệ trang phục và hướng dẫn được giữ như trước.');
    else if(result.widened){
      await window.RemovalTools.apply([{mask:result.mask,label:'Vùng đã nới'}],'replace');
      last={source,before,after:read()};
      hint(`Đã nới thêm ${Math.round(result.addedRatio*100)}% ${result.shadow?'và lấy cả bóng đổ':'quanh vật. Không thấy bóng đổ rõ, hãy tô thêm nếu có'}. Xóa bớt phần thừa nếu cần.`);
    }
    return result;
  }
  // Returns true when this run may use the object settings.
  async function prepare(){
    const keep=!$('objectAutoRegion').checked||$('strictRegion').checked||edited(read());
    app().setMessage(keep?'Đang kiểm tra vùng chọn…':'Đang nới vùng và tìm bóng đổ…');
    return !(await request(!keep)).person;
  }
  async function preview(){
    const a=app(),button=$('objectRegion');
    if(!a.sourceImage||!a.current||a.studioMode!=='inpaint')throw Error('Hãy chọn ảnh trong Xóa vật thể.');
    if(a.activeJobId||a.inpaintPromptReviewPending)throw Error('Hãy chờ tác vụ hiện tại hoàn tất.');
    if(!a.editableMaskStats().selected)throw Error('Hãy chọn vật thể trước.');
    button.disabled=true;hint('Đang nới vùng và tìm bóng đổ…');
    try{await request(true);}
    catch(error){hint('Chưa nới được vùng.');throw error;}
    finally{button.disabled=false;}
  }
  function sync(){const box=$('objectRegionTools');if(box)box.hidden=!active();}
  window.addEventListener('atelier:ready',()=>{
    for(const id of ['accessoryPreset','inpaintFillMode','removalEngine','inpaintModelSelect'])$(id).addEventListener('change',sync);
    for(const type of ['input','change'])$('inpaintObjectLabel').addEventListener(type,sync);
    $('objectRegion').onclick=()=>preview().catch(error=>app().setMessage(error.message,'error'));
    sync();
  });
  return {active,prepare,sync};
})();
