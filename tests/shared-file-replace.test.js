'use strict';
// Windows refuses to replace a file while another process has it open, even for
// reading. The AI service reads these files, so saving them has to outlast it.
const { test } = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  { spawn } = require('node:child_process');
const { createStore } = require('../apps/local-api/repositories/json-config-store');
const { createBackupStore } = require('../apps/local-api/infrastructure/backup-store');
const { createQueueStore } = require('../apps/local-api/repositories/work-queue-store');
const prompts = require('../apps/local-api/domain/catalog/prompt-store');
const catalogs = require('../apps/local-api/domain/catalog/catalog-transfer-store');
const makeRoot = require('./helpers/config-root');
const windows = { skip: process.platform !== 'win32' && 'only Windows locks a file against replacement' };

// Keeps the file open in another process, starting before the body runs.
async function whileOpen(file, milliseconds, body) {
  const script = `const fs=require('fs'),fd=fs.openSync(process.argv[1],'r');console.log('open');setTimeout(()=>fs.closeSync(fd),${milliseconds});`;
  const reader = spawn(process.execPath, ['-e', script, file], { stdio: ['ignore', 'pipe', 'inherit'] });
  const closed = new Promise((resolve) => reader.once('exit', resolve));
  try {
    await new Promise((resolve, reject) => {
      reader.stdout.once('data', resolve);
      reader.once('exit', () => reject(Error('The reader did not start.')));
    });
    return await body();
  } finally {
    reader.kill();
    await closed;
  }
}
function fixture(body) {
  return async () => {
    const root = makeRoot('atelier-replace-');
    try {
      await body(root, path.join(root, 'workspace/prompts.json'));
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  };
}
const leftovers = (file) => fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.tmp'));

test(
  'saving the prompt catalog outlasts a short reader',
  windows,
  fixture(async (root, file) => {
    await whileOpen(file, 300, () =>
      prompts.updateCatalog((catalog) => {
        catalog.uiPlaceholders.librarySearch = 'Saved';
      }, file),
    );
    assert.equal(prompts.readCatalog(file).uiPlaceholders.librarySearch, 'Saved');
    assert.deepEqual(leftovers(file), []);
  }),
);

test(
  'saving the app configuration outlasts a short reader',
  windows,
  fixture(async (root, file) => {
    const store = createStore(root, file),
      current = store.read('config');
    await whileOpen(path.join(root, 'workspace/config.json'), 300, () =>
      store.save('config', { ...current.data, editorTest: 'Saved' }, current.revision),
    );
    assert.equal(store.read('config').data.editorTest, 'Saved');
  }),
);

test(
  'importing a catalog package outlasts a short reader',
  windows,
  fixture(async (root, file) => {
    // Installations that never moved their libraries into the catalog replace it here.
    const { personalLibraries, ...older } = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert(personalLibraries);
    fs.writeFileSync(file, JSON.stringify(older));
    const store = catalogs.createStore(root, file),
      bundle = store.exported('system');
    bundle.system.uiPlaceholders.librarySearch = 'Imported';
    const { revisions } = store.preview(bundle);
    await whileOpen(file, 300, () => store.apply(bundle, revisions));
    assert.equal(prompts.readCatalog(file).uiPlaceholders.librarySearch, 'Imported');
  }),
);

test(
  'restoring a backup outlasts a short reader of a job record',
  windows,
  fixture(async (root) => {
    const job = path.join(root, 'workspace/jobs/job.json');
    fs.mkdirSync(path.dirname(job), { recursive: true });
    fs.writeFileSync(job, '{"status":"saved"}');
    const store = createBackupStore(root),
      saved = await store.create('working');
    fs.writeFileSync(job, '{"status":"changed"}');
    await whileOpen(job, 300, () => store.restore(saved.name));
    assert.equal(fs.readFileSync(job, 'utf8'), '{"status":"saved"}');
  }),
);

test(
  'the queue keeps saving while a backup copies it',
  windows,
  fixture(async (root) => {
    const queue = createQueueStore(root),
      // Reading a record this large takes many turns of the event loop.
      items = [{ name: 'photo', payload: { image: 'A'.repeat(16 * 1024 * 1024) } }],
      { id } = await queue.action({ action: 'create', kind: 'export', items });
    let copying = true;
    const saving = (async () => {
      let saves = 0;
      for (; copying; saves++) await queue.action({ action: 'stop', id });
      return saves;
    })();
    saving.catch(() => {});
    const store = createBackupStore(root);
    let saved;
    try {
      for (let count = 0; count < 3; count++) saved = await store.create('working');
    } finally {
      copying = false;
    }
    assert((await saving) > 0);
    const copy = path.join(root, saved.backup, 'workspace/work-queue', id + '.json');
    assert.equal(JSON.parse(fs.readFileSync(copy, 'utf8')).id, id);
    assert.equal((await store.verify(saved.name)).verified, true);
  }),
);

test(
  'a file that stays open is reported with the original error and left unchanged',
  windows,
  fixture(async (root, file) => {
    const before = fs.readFileSync(file, 'utf8');
    await whileOpen(file, 30000, () => {
      const started = Date.now();
      assert.throws(() => prompts.updateCatalog(() => {}, file), { code: 'EPERM' });
      assert(Date.now() - started > 500 && Date.now() - started < 5000);
    });
    assert.equal(fs.readFileSync(file, 'utf8'), before);
    assert.deepEqual(leftovers(file), []);
  }),
);
