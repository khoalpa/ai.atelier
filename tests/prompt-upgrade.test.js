const assert=require('node:assert/strict');
const store=require('../apps/local-api/domain/catalog/prompt-store');
const compiler=require('../packages/prompting/compiler');
const upgrade=require('../scripts/upgrade-prompts-v3');
const c=store.readCatalog();
if(c.promptQuality.revision===2)upgrade(c);
const q=c.promptQuality,prev=q.revisions.find(r=>r.id==='quality-v3').previousPresets;
const presets=c.featurePresets['promptBuilder.presets'];
assert.equal(q.revision,3);
assert.equal(new Set(q.benchmark.cases.map(t=>t.preset)).size,5);
assert(!presets.product.composition.includes('three-quarter'));
assert(compiler.conflicts(c,'overhead view and three-quarter view').length);
for(const t of q.benchmark.cases){
  for(const modelId of [...Object.keys(q.models),'realvisxl-v3-inpaint','sd35-medium']){
    const build=source=>compiler.compile(c,{modelId,components:source[t.preset],locked:{subject:t.subject},negativePrompt:'blur'});
    const next=build(presets);
    assert(next.prompt.startsWith(t.subject));
    assert.notEqual(build(prev).prompt,next.prompt);
    assert.equal(next.negativePrompt,next.policy.supportsNegative?'blur':'');
  }
}
const custom=structuredClone(c);
custom.promptQuality.revision=2;
custom.presets.glasses.prompt='Custom glasses';
const personal=structuredClone(custom.personalLibraries);
upgrade(custom);
assert.equal(custom.presets.glasses.prompt,'Custom glasses');
assert.deepEqual(custom.personalLibraries,personal);
console.log('OK: five presets, seven model policies, locked inputs and custom content.');
