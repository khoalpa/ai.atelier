const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');

test('reference conditioning exposes style-only standard and strong Plus variants',()=>{
  const catalog=JSON.parse(fs.readFileSync(path.join(root,'models/inpaint-candidates.json'),'utf8'));
  const standard=catalog.candidates.find(model=>model.id==='ip-adapter-sdxl');
  const plus=catalog.candidates.find(model=>model.id==='ip-adapter-plus-sdxl-vit-h');
  assert.equal(standard.kind,'adapter');
  assert(standard.downloadPatterns.includes('sdxl_models/ip-adapter_sdxl.bin'));
  assert.equal(plus.kind,'adapter');
  assert(plus.requiredFiles.includes('sdxl_models/ip-adapter-plus_sdxl_vit-h.safetensors'));
  const models=fs.readFileSync(path.join(root,'apps/local-api/services/models.js'),'utf8');
  assert.match(models,/includeIds:\['ip-adapter-sdxl','ip-adapter-plus-sdxl-vit-h'\]/);
});

test('SDXL runtime applies InstantStyle to standard and scalar strength to Plus',()=>{
  const runtime=fs.readFileSync(path.join(root,'services/ai/models/pipelines.py'),'utf8');
  assert.match(runtime,/"up": \{"block_0": \[0\.0, 1\.0, 0\.0\]\}/);
  assert.match(runtime,/pipe\.set_ip_adapter_scale\(0\.65\)/);
  assert.match(runtime,/ip-adapter-plus_sdxl_vit-h\.safetensors/);
});
