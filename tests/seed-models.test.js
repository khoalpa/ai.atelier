'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const seed = require('../scripts/seed-models');

test('empty installation gets catalogs and preserves local changes on retry', t => {
  const root = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'atelier-catalog-'));
  t.after(() => fs.rmSync(root, {recursive:true, force:true}));
  seed(root);
  const file = name => path.join(root, 'models', name);
  for (const name of ['registry','lora/registry','external-sources','inpaint-candidates']) {
    JSON.parse(fs.readFileSync(file(name+'.json'), 'utf8'));
  }
  fs.writeFileSync(file('registry.json'), '{"local":true}');
  fs.unlinkSync(file('lora/registry.json'));
  seed(root);
  assert.equal(fs.readFileSync(file('registry.json'), 'utf8'), '{"local":true}');
  assert.ok(fs.existsSync(file('lora/registry.json')));
});
