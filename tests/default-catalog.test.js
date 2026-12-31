'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { seedCatalog, DEFAULT } = require('../packages/prompting/seed-catalog'),
  store = require('../apps/local-api/domain/catalog/prompt-store'),
  library = require('../apps/local-api/domain/catalog/catalog-library'),
  neutral = require('../scripts/update-default-catalog');
const shipped = JSON.parse(fs.readFileSync(DEFAULT, 'utf8'));

function temporaryRoot(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-seed-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('a clean installation gets a usable catalog and keeps later edits', (t) => {
  const root = temporaryRoot(t),
    file = path.join(root, 'workspace', 'prompts.json');
  assert.equal(seedCatalog(root), true);
  assert.deepEqual(fs.readdirSync(path.dirname(file)), ['prompts.json']);
  store.updateCatalog((catalog) => {
    catalog.presets.hat.prompt = 'My own prompt';
  }, file);
  assert.equal(seedCatalog(root), false);
  assert.equal(store.readCatalog(file).presets.hat.prompt, 'My own prompt');
  const colors = path.join(root, 'workspace', 'manual/presets.json');
  assert.deepEqual(library.read(colors, []), []);
  assert.equal(library.write(colors, []), true);
});

test('the shipped catalog is valid and holds no personal data', () => {
  store.validate(structuredClone(shipped));
  assert.deepEqual(shipped.personalLibraries, {});
  for (const key of ['userDefaults', 'migrations', 'legacyLibrary']) assert(!Object.hasOwn(shipped, key), key);
  for (const [id, preset] of Object.entries(shipped.presets))
    assert.equal(preset.prompt, shipped.defaults.presets[id], id);
  assert.deepEqual(shipped.library, shipped.defaults.library);
});

test('rebuilding the shipped catalog drops customized prompts', () => {
  const personal = structuredClone(shipped);
  personal.presets.hat.prompt = 'Private wording';
  personal.processingModes.background.prompt = 'Private wording';
  personal.userDefaults = { presets: { hat: 'Private wording' } };
  personal.library.push({ ...personal.library[0], id: 'mine', text: 'Private wording', builtin: false });
  personal.personalLibraries = { color: [{ id: 'mine', name: 'Private wording' }] };
  assert.deepEqual(neutral(personal), shipped);
});

test('offline packages ship the neutral catalog', () => {
  const script = fs.readFileSync(path.join(__dirname, '../build-offline-release.ps1'), 'utf8');
  assert(!/Join-Path \$PSScriptRoot 'workspace\\prompts\.json'/.test(script));
  assert(script.includes("'packages\\prompting\\default-catalog.json'"));
});
