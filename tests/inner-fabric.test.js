const assert = require('node:assert/strict');
const source = require('fs').readFileSync('apps/web/core/inpaint.js','utf8');
const tint = require('vm').runInNewContext('('+source.slice(source.indexOf('function matchInnerFabric'),source.indexOf('async function tintInnerLayer'))+')');
const rgba = new Uint8ClampedArray(40*30*4);
const mask = new Uint8ClampedArray(rgba.length);
for(let y=0;y<30;y++) for(let x=0;x<40;x++){
  const i=4*(y*40+x);
  rgba.set(x>=11 && x<29 && y<22 ? [190-y,180-y,174-y,255] : [130,145,167,255], i);
  if(x>=5 && x<35) mask[i]=255;
}
mask[4*18]=0;
const original=rgba.slice();
assert.equal(tint(rgba,mask,40,30),18*22-1);
for(let i=0;i<rgba.length;i+=4){
  if(!mask[i] || original[i]===130) assert.deepEqual(rgba.slice(i,i+4), original.slice(i,i+4));
  else assert.ok(rgba[i+2]>rgba[i]);
}
assert.ok(rgba[4*15]>rgba[4*55]);
console.log('OK: two layers, lapels, hem, shading and manual lock');
for(const color of [[185,20,12],[0,0,0],[114,65,30],[255,255,255]]){
  const data=new Uint8ClampedArray([...color,255,20,130,88,180,...color,255]);
  const area=new Uint8ClampedArray(12);
  area[4]=255;
  const before=data.slice();
  assert.equal(tint(data,area,3,1),1);
  assert.deepEqual([...data.slice(4,8)],[...color,180]);
  assert.deepEqual(data.slice(0,4),before.slice(0,4));
  tint(data,area,3,1,[100,100,100],0);
  assert.deepEqual([...data.slice(4,7)],color);
  tint(data,area,3,1,[100,100,100],.5);
  for(let c=0;c<3;c++) assert.ok(Math.abs(data[4+c]-(100+color[c])/2)<=.5);
}

{
  const src=new Uint8ClampedArray([135,92,70,255, 80,80,80,255, 200,200,200,255, 80,80,80,255, 20,50,160,255]);
  const area=new Uint8ClampedArray(src.length);
  area[4]=area[8]=area[12]=255;
  const run=(effect,amount,strength=1)=>{
    const out=src.slice();
    assert.equal(tint(out,area,5,1,null,strength,rgb=>assert.equal(String(rgb),'135,92,70'),effect,amount),3);
    assert.deepEqual(out.slice(0,4),src.slice(0,4));
    assert.deepEqual(out.slice(16),src.slice(16));
    return out;
  };
  const plain=run('tone',1),smooth=run('smooth',1);
  assert.deepEqual(run('smooth',0),plain);
  assert.deepEqual(run('smooth',1,0),src);
  assert.ok(Math.abs(smooth[8]-smooth[4])<Math.abs(plain[8]-plain[4]));
  assert.equal(tint(src.slice(),area,5,1,null,1,()=>{},'tone'),3);
  src[0]=20;
  assert.equal(tint(src,area,5,1,null,1,()=>{},'tone'),0);
}
