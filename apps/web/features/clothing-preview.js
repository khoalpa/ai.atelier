'use strict';
window.ClothingPreview=(()=>{
  const $=id=>document.getElementById(id), app=()=>window.AtelierApp;
  const dialog=$('clothEditor'), view=$('clothView'), ctx=view.getContext('2d');
  const buffer=document.createElement('canvas'), pen=buffer.getContext('2d',{willReadFrequently:true});
  let saved=null, source=null, original=null, baseline=null, corePixels=null, locked=null, undo=[], redo=[], stroke=null, erase=false, revision=0;
  function sync(){
    $('clothingPreviewTools').hidden=$('inpaintFillMode').value!=='restore_person';
  }
  function reset(){
    revision++;saved=null;dialog.close();
    $('clothingPreviewOpen').disabled=false;
    $('clothingPreviewStatus').textContent='Tự động bảo vệ trang phục';
  }
  function mask(){return saved?.source===app().sourceImage?saved?.value:undefined;}
  async function load(url){
    const img=new Image();img.src=url;await img.decode();return img;
  }
  function pixels(img){
    pen.drawImage(img,0,0,buffer.width,buffer.height);
    return pen.getImageData(0,0,buffer.width,buffer.height);
  }
  const frame=$('clothFrame');
  let zoom=1, actualSize=false, offsetX=0, offsetY=0, pan=false, drag=null;
  const clamp=(n,limit)=>Math.max(-limit,Math.min(limit,n));
  const cursor=document.createElement('span');
  cursor.id='clothBrushCursor';
  cursor.hidden=true;
  cursor.setAttribute('aria-hidden','true');
  frame.append(cursor);
  let pointer=null, comparing=false;
  function updateCursor(){
    cursor.hidden=true;
    if(comparing||!pointer||drag||pan||!dialog.open)return;
    const r=view.getBoundingClientRect(), f=frame.getBoundingClientRect();
    const {x,y}=pointer;
    if(x<Math.max(r.left,f.left)||x>=Math.min(r.right,f.right)||
       y<Math.max(r.top,f.top)||y>=Math.min(r.bottom,f.bottom))return;
    const size=Number($('clothSize').value);
    cursor.style.left=(x-f.left-frame.clientLeft)+'px';
    cursor.style.top=(y-f.top-frame.clientTop)+'px';
    cursor.style.width=size*r.width/view.width+'px';
    cursor.style.height=size*r.height/view.height+'px';
    cursor.classList.toggle('erase',stroke?.erase??erase);
    cursor.hidden=false;
  }
  function trackPointer(e){
    pointer=e.pointerType==='touch'?null:{x:e.clientX,y:e.clientY};
    updateCursor();
  }
  frame.onpointerenter=trackPointer;
  frame.onpointerleave=()=>{pointer=null;updateCursor();};
  dialog.addEventListener('scroll',updateCursor);
  function position(verticalEdge=null){
    if(!dialog.open||!frame.clientWidth||!frame.clientHeight)return;
    const w=frame.clientWidth,h=frame.clientHeight;
    const fit=Math.min(w/view.width,h/view.height);
    if(actualSize)zoom=1/fit;
    const scale=actualSize?1:fit*zoom;
    const width=view.width*scale,height=view.height*scale;
    offsetX=clamp(offsetX,Math.max(0,(width-w)/2));
    const limitY=Math.max(0,(height-h)/2);
    if(verticalEdge==='Home')offsetY=limitY;
    else if(verticalEdge==='End')offsetY=-limitY;
    else offsetY=clamp(offsetY,limitY);
    view.style.width=view.width+'px';
    view.style.height=view.height+'px';
    const left=(w-width)/2+offsetX,top=(h-height)/2+offsetY;
    view.style.transform='translate('+(actualSize?Math.round(left):left)+'px,'+(actualSize?Math.round(top):top)+'px) scale('+scale+')';
    updateCursor();
    $('clothZoomLevel').textContent=actualSize?'1:1':Math.round(zoom*100)+'%';
    $('clothActual').setAttribute('aria-pressed',String(actualSize));
    $('clothZoomOut').disabled=zoom<=Math.min(1,1/fit);
    $('clothZoomIn').disabled=zoom>=Math.max(16,1/fit);
  }
  function zoomTo(value,x=0,y=0,native=false){
    if(stroke||drag)return;
    const ratio=Math.max(view.width/frame.clientWidth,view.height/frame.clientHeight);
    const next=native?ratio:Math.max(Math.min(1,ratio),Math.min(Math.max(16,ratio),value));
    actualSize=native;
    offsetX=x+(offsetX-x)*next/zoom;
    offsetY=y+(offsetY-y)*next/zoom;
    zoom=next;
    position();
  }
  function setPan(active){
    pan=active;
    updateCursor();
    frame.classList.toggle('pan',pan);
    $('clothPan').setAttribute('aria-pressed',String(pan));
    $('clothAdd').setAttribute('aria-pressed',String(!pan&&!erase));
    $('clothErase').setAttribute('aria-pressed',String(!pan&&erase));
  }
  $('clothZoomIn').onclick=()=>zoomTo(zoom*1.25);
  $('clothZoomOut').onclick=()=>zoomTo(zoom/1.25);
  $('clothFit').onclick=()=>zoomTo(1);
  $('clothActual').onclick=()=>zoomTo(1,0,0,true);
  $('clothCenter').onclick=()=>{
    if(stroke||drag)return;
    offsetX=offsetY=0;
    position();
  };
  function resizeBrush(increase){
    const size=$('clothSize');
    if(increase)size.stepUp(2);
    else size.stepDown(2);
    size.dispatchEvent(new Event('input',{bubbles:true}));
  }
  function changeOpacity(increase){
    const alpha=$('clothAlpha');
    if(increase)alpha.stepUp(5);
    else alpha.stepDown(5);
    alpha.dispatchEvent(new Event('input',{bubbles:true}));
  }
  const help=$('clothHelp');
  const toolbarToggle=$('clothToolbarToggle');
  function setCompact(compact){
    const oldWidth=view.getBoundingClientRect().width;
    dialog.classList.toggle('clothCompact',compact);
    toolbarToggle.textContent=compact?'Hiện công cụ (Tab)':'Ẩn công cụ (Tab)';
    toolbarToggle.setAttribute('aria-expanded',String(!compact));
    if(!dialog.open)return;
    dialog.scrollTop=0;
    // Keep the same image point centered when the fit scale changes.
    const fit=Math.min(frame.clientWidth/view.width,frame.clientHeight/view.height);
    const ratio=oldWidth&&!actualSize?fit*view.width*zoom/oldWidth:1;
    offsetX*=ratio;
    offsetY*=ratio;
    position();
    toolbarToggle.focus({preventScroll:true});
  }
  toolbarToggle.onclick=()=>{
    if(!stroke&&!drag)setCompact(!dialog.classList.contains('clothCompact'));
  };
  dialog.addEventListener('close',()=>setCompact(false));
  const fullscreenButton=$('clothFullscreen');
  let ownsFullscreen=false, switching=false;
  function showFullscreen(active){
    dialog.classList.toggle('clothFull',active);
    fullscreenButton.setAttribute('aria-pressed',String(active));
    fullscreenButton.textContent=active?'Thoát toàn màn hình (F11)':'Toàn màn hình (F11)';
    dialog.scrollTop=0;
    position();
  }
  async function leaveFullscreen(){
    showFullscreen(false);
    if(ownsFullscreen&&document.fullscreenElement===document.documentElement){
      await document.exitFullscreen().catch(()=>{});
    }
    ownsFullscreen=false;
  }
  async function toggleFullscreen(){
    if(!dialog.open||stroke||drag||switching)return;
    switching=true;
    try{
      if(dialog.classList.contains('clothFull')){
        await leaveFullscreen();
        return;
      }
      showFullscreen(true);
      // Modal dialogs cannot request fullscreen directly. Keep the editor in the top layer.
      if(document.fullscreenEnabled&&!document.fullscreenElement){
        await document.documentElement.requestFullscreen();
        ownsFullscreen=true;
        if(!dialog.open||!dialog.classList.contains('clothFull'))await leaveFullscreen();
      }
    }catch{
      // The viewport-sized editor remains usable when native fullscreen is denied.
      ownsFullscreen=false;
    }finally{switching=false;}
  }
  fullscreenButton.onclick=toggleFullscreen;
  document.addEventListener('fullscreenchange',()=>{
    if(ownsFullscreen&&document.fullscreenElement!==document.documentElement){
      ownsFullscreen=false;
      showFullscreen(false);
    }
  });
  dialog.addEventListener('close',leaveFullscreen);
  dialog.addEventListener('cancel',event=>{
    if(dialog.classList.contains('clothFull')){
      event.preventDefault();
      leaveFullscreen();
    }
  });
  function toggleHelp(){
    if(help.open)return help.close();
    if(!dialog.open||stroke||drag)return;
    compareOriginal(false);
    pointer=null;
    updateCursor();
    help.showModal();
    help.scrollTop=0;
  }
  $('clothHelpOpen').onclick=toggleHelp;
  $('clothHelpClose').onclick=()=>help.close();
  dialog.addEventListener('close',()=>help.close());
  const panDirections={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1],PageUp:[0,-1],PageDown:[0,1]};
  window.addEventListener('keydown',event=>{
    if(!dialog.open||event.isComposing)return;
    const byPage=event.key==='PageUp'||event.key==='PageDown';
    const jumpEdge=event.ctrlKey&&(event.key==='Home'||event.key==='End');
    if(!help.open&&zoom>1&&(jumpEdge||Object.hasOwn(panDirections,event.key))&&
       !(byPage&&event.ctrlKey)&&
       !event.altKey&&!event.metaKey&&!(event.ctrlKey&&event.shiftKey)&&
       !event.target.closest?.('input,textarea,select,[contenteditable]')){
      event.preventDefault();
      event.stopPropagation();
      if(stroke||drag)return;
      if(jumpEdge)return position(event.key);
      const [dx,dy]=panDirections[event.key];
      if(byPage){
        if(event.shiftKey)offsetX+=dy*frame.clientWidth;
        else offsetY+=dy*frame.clientHeight;
      }else{
        const step=event.ctrlKey?1:event.shiftKey?96:32;
        offsetX+=dx*step;
        offsetY+=dy*step;
      }
      position();
      return;
    }
    if(!help.open&&!event.ctrlKey&&!event.altKey&&!event.metaKey&&!event.shiftKey&&
       (event.key==='F11'||(event.key==='Escape'&&dialog.classList.contains('clothFull')))){
      event.preventDefault();
      event.stopPropagation();
      if(!event.repeat){
        if(event.key==='Escape')leaveFullscreen();
        else toggleFullscreen();
      }
      return;
    }
    if(!help.open&&event.key==='Tab'&&!event.shiftKey&&!event.ctrlKey&&!event.altKey&&!event.metaKey){
      event.preventDefault();
      event.stopPropagation();
      if(!event.repeat)toolbarToggle.click();
      return;
    }
    const question=event.key==='?'&&!event.ctrlKey&&!event.altKey&&!event.metaKey;
    if(!question&&!help.open)return;
    event.stopPropagation();
    if(question||event.key==='Escape'){
      event.preventDefault();
      if(!event.repeat)toggleHelp();
    }
  },true);
  const shortcuts={'+':'clothZoomIn','-':'clothZoomOut',b:'clothAdd',e:'clothErase',f:'clothFit',home:'clothCenter',end:'clothActual',h:'clothPan',r:'clothReset'};
  document.addEventListener('keydown',event=>{
    const key=event.code==='NumpadAdd'?'+':event.code==='NumpadSubtract'?'-':event.key.toLowerCase();
    const decrease=key==='['||(event.shiftKey&&(key==='{'||event.code==='BracketLeft'));
    const increase=key===']'||(event.shiftKey&&(key==='}'||event.code==='BracketRight'));
    const bracket=decrease||increase;
    if(!dialog.open||(!bracket&&!Object.hasOwn(shortcuts,key))||event.isComposing||
       event.ctrlKey||event.metaKey||event.altKey||(event.shiftKey&&!bracket&&key!=='+'))return;
    event.preventDefault();
    event.stopPropagation();
    if(bracket){
      if(event.shiftKey)changeOpacity(increase);
      else if(!drag)resizeBrush(increase);
      return;
    }
    if(event.repeat||stroke||drag)return;
    if(key==='h')setPan(true);
    else $(shortcuts[key]).click();
  },true);
  $('clothPan').onclick=()=>setPan(!pan);
  frame.addEventListener('wheel',e=>{
    e.preventDefault();
    if(e.ctrlKey){
      e.stopPropagation();
      if(!e.deltaY||drag||pan)return;
      pointer={x:e.clientX,y:e.clientY};
      resizeBrush(e.deltaY<0);
      return;
    }
    if(e.shiftKey){
      e.stopPropagation();
      // Some browsers map Shift + vertical wheel to horizontal scrolling.
      const direction=e.deltaY||e.deltaX;
      if(!direction)return;
      changeOpacity(direction<0);
      return;
    }
    const rect=frame.getBoundingClientRect();
    const delta=e.deltaY*(e.deltaMode===1?16:e.deltaMode===2?rect.height:1);
    zoomTo(zoom*Math.exp(-clamp(delta,240)*.002),e.clientX-rect.left-rect.width/2,e.clientY-rect.top-rect.height/2);
  },{passive:false});
  new ResizeObserver(position).observe(frame);
  function tool(remove){
    erase=remove;
    setPan(false);
  }
  function compareOriginal(active){
    if(comparing===active)return;
    comparing=active;
    if(active&&stroke){
      stroke=null;
      refresh();
    }else if(source&&dialog.open)draw();
    updateCursor();
  }
  document.addEventListener('keydown',event=>{
    if(!dialog.open||event.code!=='Space'||event.isComposing||event.ctrlKey||event.altKey||event.metaKey)return;
    event.preventDefault();
    event.stopPropagation();
    if(!event.repeat)compareOriginal(true);
  },true);
  document.addEventListener('keyup',event=>{
    if(event.code!=='Space'||!comparing)return;
    event.preventDefault();
    event.stopPropagation();
    compareOriginal(false);
  },true);
  window.addEventListener('blur',()=>compareOriginal(false));
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden)compareOriginal(false);
  });
  function draw(){
    ctx.clearRect(0,0,view.width,view.height);
    ctx.drawImage(source,0,0);
    if(comparing)return;
    ctx.globalAlpha=Number($('clothAlpha').value)/100;
    ctx.drawImage(buffer,0,0);
    ctx.globalAlpha=1;
  }
  function snapshot(){return pen.getImageData(0,0,buffer.width,buffer.height);}
  function historyButtons(){
    $('clothUndo').disabled=!undo.length;
    $('clothRedo').disabled=!redo.length;
  }
  function remember(){
    redo.length=0;
    const layer=snapshot();
    const limit=Math.max(1,Math.min(12,Math.floor(64000000/layer.data.length)));
    while(undo.length>=limit)undo.shift();
    undo.push({layer,baseline});
    historyButtons();
  }
  function restore(from,to){
    if(stroke||drag||!from.length)return;
    const previous=from.pop();
    to.push({layer:snapshot(),baseline});
    baseline=previous.baseline;
    pen.putImageData(previous.layer,0,0);
    historyButtons();
    refresh();
  }
  // A disabled history button can return keyboard focus to the document.
  document.addEventListener('keydown',event=>{
    if(!dialog.open||!event.ctrlKey||event.altKey||event.shiftKey||event.isComposing)return;
    const key=event.key.toLowerCase();
    if(key!=='z'&&key!=='y')return;
    event.preventDefault();
    event.stopPropagation();
    if(key==='z')restore(undo,redo);
    else restore(redo,undo);
  });
  function refresh(){
    const data=snapshot(),d=data.data;
    let count=0;
    for(let i=0;i<d.length;i+=4){
      if(locked[i/4]){d[i]=255;d[i+1]=193;d[i+2]=45;d[i+3]=255;}
      else if(corePixels[i/4]&&d[i+3]>127){d[i]=52;d[i+1]=135;d[i+2]=255;}
      if(d[i+3]>127)count++;
    }
    pen.putImageData(data,0,0);
    $('clothStats').textContent='Được bảo vệ '+(400*count/d.length).toFixed(1)+'% ảnh';
    draw();
  }
  function showMask(data){
    const layer=pen.createImageData(view.width,view.height);
    for(let i=0;i<data.data.length;i+=4){
      if(data.data[i]>127){layer.data[i+1]=244;layer.data[i+2]=174;layer.data[i+3]=255;}
    }
    pen.putImageData(layer,0,0);refresh();
  }
  async function open(){
    const a=app(), image=a.sourceImage, id=a.current?.id;
    if(!image||!id)return a.setMessage('Hãy chọn ảnh trước khi xem vùng bảo vệ.','error');
    const ticket=++revision, status=$('clothingPreviewStatus');
    $('clothingPreviewOpen').disabled=true;status.textContent='Đang nhận diện trang phục…';
    try{
      const res=await fetch('/api/clothing-preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({sampleId:id})});
      const result=await res.json();
      if(!res.ok||!result.ok)throw Error(result.error||'Không thể nhận diện trang phục.');
      const [auto,core,manual,combined,edited]=await Promise.all([load(result.mask),load(result.core),
        load(a.binaryMaskDataUrl(false,true,true)),load(a.binaryMaskDataUrl(false,true)),mask()?load(mask()):null]);
      if(ticket!==revision||image!==a.sourceImage||$('inpaintFillMode').value!=='restore_person')return;
      source=image;
      view.width=buffer.width=auto.naturalWidth;view.height=buffer.height=auto.naturalHeight;
      original=pixels(auto);
      const fixed=pixels(core).data, keep=pixels(manual).data;
      const all=pixels(combined).data;
      locked=new Uint8Array(fixed.length/4);
      corePixels=new Uint8Array(locked.length);
      for(let i=0;i<fixed.length;i+=4){
        locked[i/4]=Number(keep[i]>16);
        corePixels[i/4]=Number(fixed[i]>127);
        if(all[i]>16&&!locked[i/4])original.data[i]=255;
      }
      undo=[];redo=[];historyButtons();tool(false);
      baseline=edited?pixels(edited):original;
      showMask(baseline);
      status.textContent=saved?'Đã áp dụng vùng tùy chỉnh':'Tự động bảo vệ trang phục';
      actualSize=false;zoom=1;offsetX=offsetY=0;dialog.showModal();position();
    }catch(error){if(ticket===revision)status.textContent=error.message;}
    finally{if(ticket===revision)$('clothingPreviewOpen').disabled=false;}
  }
  function paint(event){
    if(event.pointerId!==stroke?.id)return;
    const r=view.getBoundingClientRect(), x=(event.clientX-r.left)*view.width/r.width,y=(event.clientY-r.top)*view.height/r.height;
    pen.save();pen.globalCompositeOperation=stroke.erase?'destination-out':'source-over';
    pen.strokeStyle='#00f4ae';pen.lineWidth=Number($('clothSize').value);pen.lineCap='round';
    pen.beginPath();pen.moveTo(stroke.x??x-.01,stroke.y??y);pen.lineTo(x,y);pen.stroke();pen.restore();
    stroke.x=x;stroke.y=y;draw();
  }
  frame.oncontextmenu=e=>e.preventDefault();
  frame.onpointerdown=e=>{
    if(stroke||drag)return;
    if(dialog.contains(document.activeElement)&&document.activeElement.matches('input[type=range]')){
      document.activeElement.blur();
    }
    if(e.button===1||(e.button===0&&(pan||e.altKey))){
      e.preventDefault();
      frame.setPointerCapture(e.pointerId);
      drag={id:e.pointerId,x:e.clientX-offsetX,y:e.clientY-offsetY};
      frame.classList.add('dragging');
      updateCursor();
    }else if(!comparing&&!pan&&e.target===view&&(e.button===0||e.button===2)){
      e.preventDefault();
      view.setPointerCapture(e.pointerId);
      remember();
      stroke={id:e.pointerId,erase:e.button===2||erase};
      trackPointer(e);
      paint(e);
    }
  };
  frame.onpointermove=e=>{
    if(drag?.id===e.pointerId){
      offsetX=e.clientX-drag.x;offsetY=e.clientY-drag.y;position();
    }else {trackPointer(e);paint(e);}
  };
  frame.onlostpointercapture=e=>{
    if(drag?.id===e.pointerId){drag=null;frame.classList.remove('dragging');trackPointer(e);}
    if(stroke?.id===e.pointerId){stroke=null;updateCursor();refresh();}
  };
  $('clothAdd').onclick=()=>tool(false);
  $('clothErase').onclick=()=>tool(true);
  $('clothSize').oninput=e=>{$('clothPixels').textContent=e.target.value+' px';updateCursor();};
  $('clothAlpha').oninput=()=>{
    $('clothAlphaValue').textContent=$('clothAlpha').value+'%';
    draw();
  };
  $('clothUndo').onclick=()=>restore(undo,redo);
  $('clothRedo').onclick=()=>restore(redo,undo);
  $('clothReset').onclick=()=>{remember();baseline=original;showMask(original);};
  document.addEventListener('keydown',event=>{
    if(!dialog.open||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
    if(event.key!=='Enter'&&event.key!=='Escape')return;
    event.preventDefault();
    event.stopPropagation();
    if(!event.repeat)$(event.key==='Enter'?'clothApply':'clothCancel').click();
  },true);
  $('clothCancel').onclick=()=>dialog.close();
  $('clothApply').onclick=()=>{
    if(source!==app().sourceImage)return dialog.close();
    const out=snapshot(),d=out.data;
    for(let i=0;i<d.length;i+=4){
      const on=locked[i/4]?baseline.data[i]>127:d[i+3]>127;
      d[i]=d[i+1]=d[i+2]=on?255:0;d[i+3]=255;
    }
    pen.putImageData(out,0,0);
    saved={source,value:buffer.toDataURL('image/png')};
    $('clothingPreviewStatus').textContent='Đã áp dụng vùng tùy chỉnh cho ảnh này';
    dialog.close();
  };
  dialog.onclose=()=>{comparing=false;pointer=null;cursor.hidden=true;drag=null;frame.classList.remove('dragging');stroke=source=locked=corePixels=baseline=original=null;undo=[];redo=[];buffer.width=view.width=1;};
  $('clothingPreviewOpen').onclick=open;
  sync();
  return {reset,sync,mask};
})();

