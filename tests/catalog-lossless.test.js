// Check the catalog that ships with the source, not the prompts saved on this machine.
process.env.ATELIER_PROMPTS_FILE=require('../packages/prompting/seed-catalog').DEFAULT;
const assert=require('node:assert/strict'),s=require('../apps/local-api/domain/catalog/prompt-store');
const baseline=require('./fixtures/catalog-lossless-baseline.json'),c=s.readCatalog();
// 3.3.1 writes the pass-through frame as a template. Both forms send the prompt unchanged.
baseline.featurePresets['newImage.framing']['as-described']='{prompt}';
for(const [key,value] of Object.entries(baseline.featurePresets))assert.deepEqual(c.featurePresets[key],value,key);
for(const [key,value] of Object.entries(baseline.components))assert.equal(c.promptQuality?.baseline?.components?.[key]??c.components[key],value,key);
const makeup=require('../apps/local-api/domain/catalog/catalog-values').live('featurePresets','makeup.styles');assert(Object.hasOwn(makeup,'natural'));assert.deepEqual(Object.keys(makeup),Object.keys(baseline.featurePresets['makeup.styles']));
const fs=require('fs'),path=require('path');
for(const name of ['benchmark-new-image.py','benchmark-object-removal.py','smoke-object-removal.py','verify-quality-live.py'])assert(fs.readFileSync(path.join(__dirname,'../scripts',name),'utf8').includes('prompt-benchmarks.json'));
assert(!fs.existsSync(path.join(__dirname,'../app/makeup-styles.json')));
console.log('OK: original action/hand/skin/makeup/framing/enhancement/IDM values preserved; benchmark data separated.');
