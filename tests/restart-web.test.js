const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');

test('web restart helper resolves the project root and stable server entry point',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../apps/local-api/infrastructure/restart-web.js'),'utf8');
  assert.match(source,/path\.resolve\(__dirname, '\.\.', '\.\.', '\.\.'\)/);
  assert.match(source,/path\.join\(root, 'app', 'server\.js'\)/);
});

test('web restart launches the helper from the infrastructure directory',()=>{
  const source=fs.readFileSync(path.join(__dirname,'../apps/local-api/services/administration.js'),'utf8');
  assert.match(source,/deps\.path\.join\(__dirname, '\.\.', 'infrastructure', 'restart-web\.js'\)/);
});
