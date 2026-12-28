const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

test('health endpoint imports feature configuration from canonical packages',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../services/ai/http.py'),'utf8');
  for(const module of ['services.ai.features.character.service','services.ai.features.makeup.service','services.ai.features.enhancement.service'])assert(source.includes(module));
  for(const removed of ['__import__("character")','__import__("makeup")','__import__("image_enhancement")'])assert(!source.includes(removed));
});
