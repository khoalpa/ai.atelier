'use strict';
window.RemovalTools = (() => {
  const app=()=>window.AtelierApp, $=id=>document.getElementById(id);
  let mode='', drag=null, layers=[], pending=null, rev=0;
  const words={
    'túi xách':'handbag','túi':'bag','người':'person','chai nước':'water bottle','chai':'bottle',
    'dây điện':'power line','dây đeo':'strap','kính':'glasses','mũ':'hat','xe máy':'motorcycle',
    'ô tô':'car','bàn tay':'hand','khuôn mặt':'face','tóc':'hair','áo':'shirt','ghế':'chair',
    'cốc':'cup','ly':'glass','rác':'litter','biển báo':'traffic sign','chữ':'text','bóng đổ':'shadow'
  };
  function parse(input){
    const raw=input.trim().toLowerCase();
    const side=/bên trái/.test(raw)?'left':/bên phải/.test(raw)?'right':'all';
    const text=raw.replace(/^(xóa |xoá )?(tất cả )?(chiếc |cái )?/,'').replace(/ (bên trái|bên phải|trên bàn|trên trời|phía sau)$/,'')
      .split(/,| và /).map(value=>{
        const colors={'đỏ':'red','xanh lá':'green','xanh dương':'blue','đen':'black','trắng':'white','vàng':'yellow'};
        const match=value.trim().match(/^(.+?) (?:màu )?(đỏ|xanh lá|xanh dương|đen|trắng|vàng)$/);
        const name=match?match[1]:value.trim();
        return (match?colors[match[2]]+' ':'')+(Object.hasOwn(words,name)?words[name]:name);
      }).join(', ');
    return {text,side};
  }
  let hover=null, original=false;
  function clearPreview(){
    if(hover||original){hover=null;original=false;app().render();}
  }
  async function preview(item){
    if(hover===item||original)return;
    const a=app(),source=a.sourceImage;
    hover=item;
    const image=new Image();image.src=item.mask;await image.decode();
    if(hover!==item||a.sourceImage!==source||a.studioMode!=='inpaint')return;
    const layer=document.createElement('canvas');layer.width=a.canvas.width;layer.height=a.canvas.height;
    const ctx=layer.getContext('2d');ctx.drawImage(image,0,0,layer.width,layer.height);
    const pixels=ctx.getImageData(0,0,layer.width,layer.height);
    for(let i=0;i<pixels.data.length;i+=4){
      pixels.data[i+3]=pixels.data[i]>127&&pixels.data[i+3]?150:0;
      pixels.data[i]=255;pixels.data[i+1]=193;pixels.data[i+2]=40;
    }
    ctx.putImageData(pixels,0,0);a.render();a.ctx.drawImage(layer,0,0);
  }
  function message(text){$('layerHint').textContent=text;}
  function stop(){
    clearPreview();drag=null;mode='';pending?.abort();rev++;
    for(const id of ['smartPick','boxPick'])$(id)?.setAttribute('aria-pressed','false');
  }
  function reset(){stop();layers=[];$('removalLayers').replaceChildren();message('Lưu vùng tô để dùng lại trên ảnh này.');}
  function ready(){
    if(!app().sourceImage||!app().current||app().studioMode!=='inpaint')throw Error('Hãy chọn ảnh trong Xóa vật thể.');
    if(app().activeJobId)throw Error('Hãy chờ tác vụ hiện tại hoàn tất.');
  }
  const safe=fn=>async(...args)=>{try{await fn(...args);}catch(e){if(e.name!=='AbortError')app().setMessage(e.message,'error');}};
  function buffer(){
    const c=document.createElement('canvas');
    c.width=app().maskCanvas.width;c.height=app().maskCanvas.height;
    return c.getContext('2d',{willReadFrequently:true});
  }
  function storeLayer(item){
    if(layers.some(layer=>layer.mask===item.mask))return;
    if(layers.length>=24){message('Đã đủ 24 lớp. Xóa lớp không dùng để lưu thêm.');return;}
    layers.push({mask:item.mask,label:item.label||'Vùng chọn',visible:true});
    list();
  }
  function list(){
    const host=$('removalLayers');host.replaceChildren();
    for(const layer of layers){
      const row=document.createElement('div'),name=document.createElement('label'),check=document.createElement('input');
      check.type='checkbox';check.checked=layer.visible;check.onchange=()=>{layer.visible=check.checked;};
      name.append(check,document.createTextNode(layer.label));row.append(name);
      const action=(title,fn)=>{
        const b=document.createElement('button');b.type='button';b.textContent=title;b.onclick=safe(fn);row.append(b);
      };
      name.onpointerenter=safe(()=>preview(layer));name.onpointerleave=clearPreview;
      action('Chỉnh',()=>apply([layer],'replace'));
      action(layer.locked?'Mở khóa':'Khóa',()=>{layer.locked=!layer.locked;list();});
      action('Cập nhật',()=>{ready();if(layer.locked)throw Error('Mở khóa lớp trước khi cập nhật.');if(!app().editableMaskStats().selected)throw Error('Vùng đang trống.');layer.mask=app().binaryMaskDataUrl();});
      action('Bỏ',()=>{if(layer.locked)throw Error('Mở khóa lớp trước khi bỏ.');layers=layers.filter(x=>x!==layer);list();});
      host.append(row);
    }
    if(!layers.length)return;
    for(const [key,title] of [['replace','Gộp lớp đã đánh dấu'],['subtract','Bớt'],['protect','Giữ nguyên']]){
      const b=document.createElement('button');b.type='button';b.textContent=title;
      b.onclick=safe(()=>apply(layers.filter(x=>x.visible),key));host.append(b);
    }
  }
  async function apply(items,merge){
    ready();
    if(!items.length)throw Error('Chọn ít nhất một lớp.');
    const a=app(),image=a.sourceImage,history=a.history.at(-1),version=++rev,tmp=buffer(),{width:w,height:h}=tmp.canvas;
    const union=new Uint8Array(w*h);
    for(const item of items){
      const img=new Image();img.src=item.mask;await img.decode();
      if(version!==rev||a.sourceImage!==image||a.studioMode!=='inpaint')return;
      tmp.clearRect(0,0,w,h);tmp.drawImage(img,0,0,w,h);
      const data=tmp.getImageData(0,0,w,h).data;
      for(let i=0;i<union.length;i++)if(data[i*4]>127&&data[i*4+3])union[i]=1;
    }
    if(a.history.at(-1)!==history)throw Error('Vùng tô đã đổi. Hãy áp dụng lại.');
    ready();clearPreview();commit(union,merge);
    if(merge!=='subtract')for(const item of items)storeLayer(item);
  }
  function commit(union,merge){
    const a=app(),{width:w,height:h}=a.maskCanvas,protect=merge==='protect';
    const editable=a.maskCtx.getImageData(0,0,w,h),locked=a.protectCtx.getImageData(0,0,w,h);
    const manual=protect?a.manualProtectCtx.getImageData(0,0,w,h):null;
    let overlap=0;
    for(let i=0;i<union.length;i++){
      const j=i*4;
      if(union[i]&&(protect?editable:locked).data[j+3])overlap++;
      if(protect){
        if(union[i]){locked.data.set([40,190,135,255],j);manual.data.set([40,190,135,255],j);}
      }else if(merge==='replace'||union[i]){
        editable.data[j]=255;editable.data[j+1]=40;editable.data[j+2]=40;
        editable.data[j+3]=union[i]&&merge!=='subtract'?255:0;
      }
    }
    a.snapshot();
    if(protect){a.protectCtx.putImageData(locked,0,0);a.manualProtectCtx.putImageData(manual,0,0);}
    else a.maskCtx.putImageData(editable,0,0);
    a.aiPoints=[];a.render();a.refreshStudioReadiness();
    message(overlap&&merge!=='subtract'?overlap+' pixel giao nhau sẽ được giữ nguyên. Kiểm tra vùng xanh.':'Đã cập nhật vùng. Có thể hoàn tác bằng Ctrl + Z.');
  }
  async function smart(point,merge){
    ready();pending?.abort();
    const a=app(),image=a.sourceImage,history=a.history.at(-1),controller=pending=new AbortController(),version=++rev;
    message('SAM đang chọn vật thể…');
    try{
      const response=await fetch('/api/segment',{method:'POST',signal:controller.signal,headers:{'Content-Type':'application/json'},
        body:JSON.stringify({sampleId:a.current.id,points:[{...point,label:1}]})});
      const data=await response.json();
      if(!response.ok||!data.ok)throw Error(data.error||'Không thể phân vùng.');
      if(version===rev&&a.sourceImage===image&&a.history.at(-1)===history&&a.studioMode==='inpaint')
        await apply([{mask:data.mask,label:'Vật thể '+(layers.length+1)}],merge);
    }finally{if(pending===controller){pending=null;if($('layerHint').textContent.includes('SAM đang'))message('Chọn lại hoặc chuyển sang cọ.');}}
  }
  function pointer(e){
    const a=app();
    if(!mode||a.studioMode!=='inpaint'||e.button!==0)return false;
    if(a.activeJobId||pending){message('Chờ thao tác hiện tại hoàn tất.');return true;}
    clearPreview();e.preventDefault();const p=a.canvasPoint(e),merge=e.altKey?'subtract':e.shiftKey?'add':'replace';
    if(mode==='smartPick')safe(smart)(p,merge);
    else{drag={p,merge,id:e.pointerId};a.canvas.setPointerCapture(e.pointerId);}
    return true;
  }
  function move(e){
    const a=app();
    if(drag?.id===e.pointerId){
      const q=a.canvasPoint(e),{p}=drag;
      a.render();a.ctx.save();a.ctx.scale(a.canvas.width/a.maskCanvas.width,a.canvas.height/a.maskCanvas.height);
      a.ctx.fillStyle='rgba(255,185,45,.45)';a.ctx.fillRect(p.x,p.y,q.x-p.x,q.y-p.y);a.ctx.restore();return true;
    }
    if(mode==='smartPick'&&a.studioMode==='inpaint'&&a.regionDetection?.sampleId===a.current?.id&&a.regionDetection.mode==='inpaint'){
      const {x,y}=a.canvasPoint(e);
      const match=a.regionDetection.items.find(({box:[l,t,r,b]})=>x>=l&&x<=r&&y>=t&&y<=b);
      if(match)safe(preview)(match);else if(hover)clearPreview();
    }
    return false;
  }
  function end(e){
    if(drag?.id!==e.pointerId)return;
    const {p,merge}=drag;drag=null;
    const a=app(),q=a.canvasPoint(e),{width:w,height:h}=a.maskCanvas;
    a.render();if(a.studioMode!=='inpaint'||a.activeJobId)return;
    const union=new Uint8Array(w*h);
    const x=Math.max(0,Math.floor(Math.min(p.x,q.x))),right=Math.min(w,Math.ceil(Math.max(p.x,q.x)));
    for(let y=Math.max(0,Math.floor(Math.min(p.y,q.y)));y<Math.min(h,Math.ceil(Math.max(p.y,q.y)));y++)
      union.fill(1,y*w+x,y*w+right);
    if(union.includes(1))commit(union,merge);
  }
  function inspect(){
    ready();
    const a=app(),tmp=buffer(),{width:w,height:h}=a.maskCanvas;
    const p=a.maskCtx.getImageData(0,0,w,h),lock=a.protectCtx.getImageData(0,0,w,h).data;
    let l=w,t=h,r=-1,b=-1,overlap=0;
    for(let i=0;i<w*h;i++){
      const j=i*4,selected=p.data[j+3]>0;
      if(lock[j+3]){
        p.data.set(selected?[255,194,25,220]:[18,203,142,190],j);
        if(selected)overlap++;
      }else if(selected){
        const x=i%w,y=Math.floor(i/w);
        l=Math.min(l,x);t=Math.min(t,y);r=Math.max(r,x);b=Math.max(b,y);
        p.data.set([255,40,40,190],j);
      }
    }
    clearPreview();a.render();
    tmp.putImageData(p,0,0);
    a.ctx.save();a.ctx.scale(a.canvas.width/w,a.canvas.height/h);a.ctx.drawImage(tmp.canvas,0,0);
    if(r>=0){
      const pad=Math.max(Number($('cropPadding').value),Math.ceil(.3*Math.max(r-l,b-t)));
      a.ctx.strokeStyle='#359aff';a.ctx.lineWidth=2*w/a.canvas.width;
      a.ctx.strokeRect(Math.max(0,l-pad),Math.max(0,t-pad),Math.min(w,r+1+pad)-Math.max(0,l-pad),Math.min(h,b+1+pad)-Math.max(0,t-pad));
    }
    a.ctx.restore();
    message('Vàng: '+overlap+' pixel giao được giữ nguyên. Khung xanh dương ước tính ngữ cảnh chung. AI có thể tách nhiều vùng. Nhấn Esc để đóng.');
  }
  function refine(){
    ready();
    const a=app(),{width:w,height:h}=a.maskCanvas,p=a.maskCtx.getImageData(0,0,w,h).data;
    const out=new Uint8Array(w*h);
    for(let i=0;i<out.length;i++)out[i]=Number(p[i*4+3]>0);
    for(let y=1;y<h-1;y++)for(let x=1;x<w-1;x++){
      const i=y*w+x;
      let n=0;
      for(let j=i-w;j<=i+w;j+=w)for(let k=j-1;k<=j+1;k++)if(k!==i&&p[k*4+3])n++;
      if(n===8)out[i]=1;
      if(!n)out[i]=0;
    }
    if(!out.includes(1))throw Error('Vùng quá nhỏ để làm sạch.');
    commit(out,'replace');
  }
  function mirror(){
    ready();
    const a=app(),tmp=buffer(),{width:w,height:h}=a.maskCanvas;
    const p=a.maskCtx.getImageData(0,0,w,h).data;
    let last=w*h-1;while(last>=0&&!p[last*4+3])last--;
    if(last<0)throw Error('Chọn một vật thể trước.');
    const bottom=Math.floor(last/w);
    tmp.drawImage(a.sourceImage,0,0,w,h);
    const rgb=tmp.getImageData(0,0,w,h).data;
    const out=tmp.createImageData(w,h);
    let count=0;
    // A reflected edge should agree with its vertically mirrored horizontal gradient.
    for(let d=0;d<=Math.min(512,bottom,h-bottom-2);d++){
      for(let x=2;x<w-2;x++){
        const i=((bottom-d)*w+x)*4,j=((bottom+1+d)*w+x)*4;
        if(!p[i+3])continue;
        let dot=0,n=0,m=0;
        for(let c=0;c<3;c++){
          const u=rgb[i+c+8]-rgb[i+c-8],v=rgb[j+c+8]-rgb[j+c-8];
          dot+=u*v;n+=u*u;m+=v*v;
        }
        if(n>400&&m>100&&dot>.85*Math.sqrt(n*m)){out.data.set([255,255,255,255],j);count++;}
      }
    }
    if(count<8)throw Error('Không đủ cạnh trùng khớp. Hãy tô phần phản chiếu bằng cọ.');
    tmp.putImageData(out,0,0);
    if(layers.length>22)throw Error('Cần hai chỗ trống để lưu vật thể và phản chiếu.');
    storeLayer({mask:a.binaryMaskDataUrl(),label:'Vật thể gốc'});
    const layer={label:'Phản chiếu dự kiến',mask:tmp.canvas.toDataURL()};
    storeLayer(layer);
    a.render();a.ctx.save();a.ctx.globalAlpha=.85;tmp.globalCompositeOperation='source-in';tmp.fillStyle='#c478ff';tmp.fillRect(0,0,w,h);
    a.ctx.drawImage(tmp.canvas,0,0,a.canvas.width,a.canvas.height);a.ctx.restore();
    message('Tím là cạnh phản chiếu dự kiến. Dùng Chỉnh để tô kín rồi Cập nhật và gộp với lớp vật thể.');
  }
  window.addEventListener('atelier:ready',()=>{
    const a=app();
    $('regionChoices').addEventListener('pointerover',e=>{
      if(a.studioMode!=='inpaint'||a.regionDetection?.sampleId!==a.current?.id)return;
      const field=e.target.closest('label')?.querySelector('input');
      const item=field&&a.regionDetection.items.find(x=>x.index===Number(field.value));
      if(item)safe(preview)(item);
    });
    $('regionChoices').addEventListener('pointerleave',clearPreview);
    for(const id of ['smartPick','boxPick'])$(id).onclick=()=>{
      const enable=mode!==id;stop();
      if(enable){mode=id;$(id).setAttribute('aria-pressed','true');a.aiPoints=[];a.render();}
    };
    const syncSurface=()=>{
      $('surfaceTools').hidden=$('inpaintFillMode').value!=='background';
    };
    $('inpaintFillMode').addEventListener('change',syncSurface);
    $('accessoryPreset').addEventListener('change',syncSurface);
    syncSurface();
    $('saveSelection').onclick=safe(()=>{
      ready();if(!a.editableMaskStats().selected)throw Error('Hãy chọn vùng trước.');
      storeLayer({mask:a.binaryMaskDataUrl(),label:'Vùng tô '+(layers.length+1)});
    });
    $('inspectSelection').onclick=safe(inspect);
    $('refineSelection').onclick=safe(refine);$('mirrorPick').onclick=safe(mirror);
    const search=protect=>{
      const panel=$('regionDetectButton').closest('details');panel.open=true;
      // Basic mode hides this panel; searching by name needs it there too.
      panel.classList.remove('expert-only');
      $('regionMergeMode').value=protect?'protect':'replace';
      if(protect){$('yoloClasses').value=$('protectKind').value;$('regionDetectButton').click();}
      else $('yoloClasses').focus();
    };
    $('searchPick').onclick=()=>search(false);$('findProtection').onclick=()=>search(true);
    $('accessoryPreset').addEventListener('change',()=>{
      const option=$('accessoryPreset').selectedOptions[0];
      if(!option)return;
      $('removalSurface').value=({wire:'fine',debris:'fine',tableware:'table',furniture:'geometry',outdoor:'scene'})[option.value]||'auto';
      if(option.dataset.classes)$('yoloClasses').value=option.dataset.classes;
    });
    for(const id of ['clearButton','undoButton'])$(id).addEventListener('click',()=>{rev++;pending?.abort();});
    a.canvas.addEventListener('pointerleave',()=>{if(hover)clearPreview();});
    window.addEventListener('keyup',e=>{if(e.code==='Space'&&original)clearPreview();});
    window.addEventListener('blur',clearPreview);
    a.canvas.addEventListener('pointercancel',()=>{drag=null;a.render();});
    document.addEventListener('keydown',e=>{
      if(a.studioMode!=='inpaint'||e.defaultPrevented||e.target.closest('input,textarea,select,[contenteditable],dialog')||document.querySelector('dialog[open]'))return;
      if(e.code==='Space'&&a.sourceImage&&!e.target.closest('button')){
        e.preventDefault();hover=null;original=true;a.ctx.drawImage(a.sourceImage,0,0,a.canvas.width,a.canvas.height);
      }
      if(e.key==='Escape'){stop();a.render();}
      if((e.ctrlKey||e.metaKey)&&!e.shiftKey&&e.key.toLowerCase()==='z'){e.preventDefault();$('undoButton').click();}
    });
  });
  return {stop,reset,apply,parse,pointer,move,end};
})();
