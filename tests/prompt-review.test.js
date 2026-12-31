const assert = require('node:assert/strict');
const c = require('../apps/local-api/domain/catalog/prompt-store').readCatalog();
require('../scripts/apply-prompt-review')(c);
const {compile} = require('../packages/prompting/compiler');
const presets = c.featurePresets['promptBuilder.presets'];
const modelId = 'flux-chroma1-hd';
for(const t of c.promptQuality.benchmark.cases){
  const components={...presets[t.preset],subject:t.subject};
  const build=(extra={})=>compile(c,{modelId,components,...extra});
  const patch=c.promptQuality.reviewedVariants[t.preset]?.patch??{};
  for(const [key,value] of Object.entries(patch)){
    assert.equal(build().components[key],value);
    assert.equal(build({locked:{[key]:'My exact text'}}).components[key],'My exact text');
    assert.equal(build({components:{...components,[key]:'Manual input'}}).components[key],'Manual input');
    assert.equal(build({modelId:'flux-2-klein-4b'}).components[key],components[key]??'');
  }
}
for(const subject of ['One adult looking at the camera','Một người nhìn sang phải','One adult not looking to the left of the frame']){
  const result=compile(c,{modelId,components:{...presets.portrait,subject}});
  assert.equal(result.components.composition,presets.portrait.composition);
}
console.log('OK: contextual variants, manual input, locked fields, model isolation.');
