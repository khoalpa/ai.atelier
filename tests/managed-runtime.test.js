const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const defaults=require('../packages/prompting/runtime-defaults.json');
const store=require('../apps/local-api/domain/catalog/prompt-store');
const catalog=structuredClone(store.readCatalog());
const read=file=>fs.readFileSync(path.resolve(__dirname,'..',file),'utf8');
const builder=read('apps/web/features/prompt-builder.js');
const window={ATELIER_PROMPTS:{},ATELIER_RUNTIME_PROMPTS:defaults};
vm.runInNewContext(builder.replace('initialize();return','window.direction=variationDirection;return'),{window});
assert.equal(window.direction('wide'),'Variation direction: wide');
window.ATELIER_PROMPTS.builderVariation={direction:'Try {angle}!'};
assert.equal(window.direction('$&'),'Try $&!');
assert.throws(()=>store.validate({...catalog,builderVariation:{direction:'missing'}}));
assert.throws(()=>store.validate({...catalog,lowerDetection:{skirt:' '}}));
store.validate({...catalog,lowerDetection:{skirt:'custom'},builderVariation:{direction:'Use {angle}'},assistResponse:{limits:''},removalRetry:{boundary:''}});
// Keep natural-language instructions out of the four model input paths.
const removal=read('services/ai/features/object_removal/service.py');
const detection=read('services/ai/imaging/segmentation.py');
const assist=read('apps/local-api/services/prompts.js');
assert.doesNotMatch(removal, /["']promptSuffix["']\s*:\s*["'][^"']+/);
assert.doesNotMatch(detection,/clip\.tokenize\(\s*\[?\s*["']/);
assert.doesNotMatch(assist,/instruction\s*\+=\s*['"`](?:\\n)?[A-Za-z]/);
assert.doesNotMatch(builder,/context\(['"]variant['"]\)\s*\+\s*['"`]\s*[A-Za-z]/);
for(const [group,source] of Object.entries({removalRetry:removal,lowerDetection:detection,assistResponse:assist,builderVariation:builder})){
  for(const value of Object.values(defaults[group]))assert(!source.includes(value.replace('{angle}','').trim()),group);
}
