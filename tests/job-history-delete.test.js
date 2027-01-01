'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const metadata = require('../packages/storage/metadata');
const createJobs = require('../apps/local-api/services/jobs');
const { createQueueStore } = require('../apps/local-api/repositories/work-queue-store');
const { queueId } = require('../apps/local-api/task-coordinator');

const OWNER = '11111111-1111-1111-1111-111111111111';
const DAY = 86400000;
const daysAgo = (days) => new Date(Date.now() - days * DAY).toISOString();

async function fixture(sqlite, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-history-'));
  const JOBS_DIR = path.join(root, 'workspace/jobs');
  try {
    if (sqlite) metadata.migrate(path.join(root, 'workspace'));
    const store = createQueueStore(root);
    const jobs = createJobs({
      JOBS_DIR, ROOT: root, path, fs, workQueue: store,
      parseJson: async (req) => req, send: (res, status, body) => { res.status = status; res.body = JSON.parse(body); },
    });
    const call = async (name, body) => { const res = {}; await jobs[name](body, res); return { status: res.status, ...res.body }; };
    const file = (name) => path.join(JOBS_DIR, name + '.json');
    await run({
      root, store, jobs, file,
      queueFile: (id) => path.join(root, 'workspace/work-queue', id + '.json'),
      remove: (body) => call('deleteJobs', body), cleanup: (body) => call('cleanupJobs', body),
      record: (jobId, status, updatedAt = daysAgo(0), extra = {}) => {
        metadata.write(file(jobId), { jobId, status, updatedAt, taskType: 'inpaint', ...extra });
        metadata.write(file(jobId + '.request'), { jobId });
        metadata.write(file(jobId + '.checkpoint'), {});
      },
      ids: () => jobs.listJobs().map((job) => job.jobId).sort(),
    });
  } finally {
    metadata.close();
    assert(root.startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const single = (store, jobId) =>
  store.action({ action: 'create', kind: 'inpaint', requestKey: jobId, items: [{ payload: { jobId } }] });
async function batch(store, results, finish = true) {
  const queue = await store.action({
    action: 'create', kind: 'character', name: 'Tư thế', items: results.map(([jobId]) => ({ name: jobId, payload: {} })),
  });
  await store.action({ action: 'claim', id: queue.id, owner: OWNER });
  for (const [index, [jobId, status]] of results.entries())
    await store.action({ action: 'item', id: queue.id, owner: OWNER, itemId: queue.items[index].id, status, jobId });
  if (finish) await store.action({ action: 'finish', id: queue.id, owner: OWNER });
  return queue.id;
}

for (const sqlite of [true, false]) {
  const storage = sqlite ? 'SQLite' : 'JSON files';

  test(`${storage}: one job goes with its request, checkpoint and queue; its image stays`, () =>
    fixture(sqlite, async ({ root, store, file, queueFile, remove, record, ids }) => {
      const image = path.join(root, 'workspace/outputs/run/result.png');
      fs.mkdirSync(path.dirname(image), { recursive: true });
      fs.writeFileSync(image, 'image');
      record('one', 'completed', daysAgo(0), { results: [{ file: 'workspace/outputs/run/result.png' }] });
      record('two', 'completed');
      const queue = await single(store, 'one');
      const preview = await remove({ jobIds: ['one'] });
      assert.equal(preview.dryRun, true);
      assert.equal(preview.fileCount, 4);
      assert(preview.bytes > 100);
      assert.deepEqual(ids(), ['one', 'two'], 'a preview deletes nothing');
      const result = await remove({ jobIds: ['one'], confirm: true });
      assert.equal(result.jobCount, 1);
      assert.deepEqual(result.jobIds, ['one']);
      assert.deepEqual(ids(), ['two']);
      for (const name of ['one', 'one.request', 'one.checkpoint']) assert.equal(metadata.exists(file(name)), false, name);
      assert.equal(queue.id, queueId('one'));
      assert.equal(metadata.exists(queueFile(queue.id)), false);
      assert.equal(metadata.exists(file('two.request')), true);
      assert.equal(fs.readFileSync(image, 'utf8'), 'image');
      const again = await remove({ jobIds: ['one'], confirm: true });
      assert.equal(again.status, 200);
      assert.equal(again.jobCount, 0);
    }));

  test(`${storage}: work that is waiting or running cannot be deleted`, () =>
    fixture(sqlite, async ({ store, remove, record, ids }) => {
      record('live', 'running');
      record('stopping', 'cancelling');
      await store.action({ action: 'start', id: (await single(store, 'waiting')).id });
      // The AI service restarted, and its queue is about to continue the job.
      record('resuming', 'interrupted');
      await store.action({ action: 'start', id: (await single(store, 'resuming')).id });
      const before = ids();
      for (const jobId of ['live', 'stopping', 'waiting', 'resuming']) {
        const result = await remove({ jobIds: [jobId], confirm: true });
        assert.equal(result.status, 400, jobId);
        assert.match(result.error, /đang chờ hoặc đang chạy/);
      }
      record('done', 'completed');
      assert.equal((await remove({ jobIds: ['done', 'live'], confirm: true })).status, 400);
      const all = { statuses: ['completed', 'failed', 'cancelled'], olderThanDays: 0, confirm: true };
      assert.deepEqual((await remove(all)).jobIds, ['done']);
      assert.deepEqual(ids(), before);
    }));

  test(`${storage}: a job cancelled while the AI service was away waits for that service`, () =>
    fixture(sqlite, async ({ store, remove, record, ids }) => {
      record('away', 'running');
      await store.action({ action: 'cancel-offline', id: (await single(store, 'away')).id });
      const filter = { statuses: ['cancelled'], olderThanDays: 0, confirm: true };
      assert.match((await remove({ jobIds: ['away'], confirm: true })).error, /chưa xác nhận đã dừng/);
      const kept = await remove(filter);
      assert.deepEqual([kept.jobCount, kept.skipped], [0, 1]);
      assert.deepEqual(ids(), ['away']);
      record('away', 'interrupted');
      assert.equal((await remove(filter)).jobCount, 1);
      assert.deepEqual(ids(), []);
    }));

  test(`${storage}: the filter follows status and age, and never takes interrupted work`, () =>
    fixture(sqlite, async ({ remove, record, ids }) => {
      record('new', 'completed', daysAgo(1));
      record('old', 'completed', daysAgo(10));
      record('old-failed', 'failed', daysAgo(40));
      record('old-cancelled', 'cancelled', daysAgo(40));
      record('old-interrupted', 'interrupted', daysAgo(40));
      const plan = async (statuses, olderThanDays) => (await remove({ statuses, olderThanDays })).jobIds.sort();
      assert.deepEqual(await plan(['completed'], 0), ['new', 'old']);
      assert.deepEqual(await plan(['completed'], 7), ['old']);
      assert.deepEqual(await plan(['failed'], 30), ['old-failed']);
      const all = ['completed', 'failed', 'cancelled'];
      assert.deepEqual(await plan(all, 7), ['old', 'old-cancelled', 'old-failed']);
      await remove({ statuses: all, olderThanDays: 0, confirm: true });
      assert.deepEqual(ids(), ['old-interrupted']);
      assert.equal((await remove({ jobIds: ['old-interrupted'], confirm: true })).jobCount, 1);
      assert.deepEqual(ids(), []);
    }));

  test(`${storage}: work that finishes after the preview is kept`, () =>
    fixture(sqlite, async ({ remove, record, ids }) => {
      record('seen', 'completed', daysAgo(1));
      const filter = { statuses: ['completed'], olderThanDays: 0 };
      const { asOf } = await remove(filter);
      await new Promise((resolve) => setTimeout(resolve, 5));
      record('unseen', 'completed');
      assert.deepEqual((await remove({ ...filter, asOf, confirm: true })).jobIds, ['seen']);
      assert.deepEqual(ids(), ['unseen']);
    }));

  test(`${storage}: a batch goes with its jobs; an unfinished one protects what it still needs`, () =>
    fixture(sqlite, async ({ store, remove, record, ids, queueFile }) => {
      for (const [id, status] of [['a', 'completed'], ['b', 'failed'], ['c', 'completed'], ['d', 'completed']]) record(id, status);
      const stopped = await batch(store, [['a', 'completed'], ['b', 'failed']]);
      const done = await batch(store, [['c', 'completed']]);
      const live = await batch(store, [['d', 'completed']], false);
      assert.match((await remove({ jobIds: ['b'], confirm: true })).error, /lô chưa hoàn tất “Tư thế”/);
      assert.match((await remove({ batchIds: [live], confirm: true })).error, /dừng lô/);
      const filtered = await remove({ statuses: ['completed', 'failed'], olderThanDays: 0 });
      assert.deepEqual(filtered.jobIds.sort(), ['a', 'c', 'd'], 'the batch no longer needs finished images');
      assert.deepEqual([filtered.batchCount, filtered.skipped], [1, 1]);
      const result = await remove({ batchIds: [stopped, done], confirm: true });
      assert.deepEqual([result.batchCount, result.jobCount], [2, 3]);
      assert.deepEqual(ids(), ['d']);
      assert.deepEqual([stopped, done, live].map((id) => metadata.exists(queueFile(id))), [false, false, true]);
    }));

  test(`${storage}: the older cleanup keeps its rules`, () =>
    fixture(sqlite, async ({ cleanup, record, ids }) => {
      record('recent', 'completed', daysAgo(3));
      record('old', 'completed', daysAgo(20));
      record('old-failed', 'failed', daysAgo(20));
      const preview = await cleanup({});
      assert.deepEqual([preview.dryRun, preview.retentionDays, preview.jobCount, preview.fileCount], [true, 14, 1, 3]);
      await cleanup({ retentionDays: 0, confirm: true });
      assert.deepEqual(ids(), ['old-failed', 'recent'], 'an empty field means 14 days, not everything');
    }));
}

test('unclear requests delete nothing', () =>
  fixture(true, async ({ remove, record, ids }) => {
    record('kept', 'completed', daysAgo(40));
    for (const body of [
      {}, { statuses: [], olderThanDays: 0 }, { statuses: ['running'], olderThanDays: 0 },
      { statuses: ['completed'] }, { statuses: ['completed'], olderThanDays: -1 }, { statuses: ['completed'], olderThanDays: '0' },
      { statuses: ['completed'], olderThanDays: 0, asOf: 'x' }, { statuses: ['completed'], olderThanDays: 0, asOf: daysAgo(-1) },
      { jobIds: 'kept' }, { jobIds: [7] }, { batchIds: {} },
    ]) assert.equal((await remove({ ...body, confirm: true })).status, 400, JSON.stringify(body));
    assert.equal((await remove({ jobIds: ['../kept', ''], confirm: true })).jobCount, 0);
    assert.deepEqual(ids(), ['kept']);
  }));

test('a failed deletion leaves every record in place', () =>
  fixture(true, async ({ store, remove, record, ids, root }) => {
    record('one', 'completed');
    await single(store, 'one');
    const db = metadata.open(path.join(root, 'workspace'));
    db.exec("CREATE TRIGGER stop BEFORE DELETE ON documents WHEN old.kind='work-queue' BEGIN SELECT RAISE(ABORT,'stop'); END");
    assert.equal((await remove({ jobIds: ['one'], confirm: true })).status, 400);
    assert.deepEqual(ids(), ['one']);
    assert.equal(metadata.exists(path.join(root, 'workspace/jobs/one.request.json')), true);
  }));

test('starting and deleting the same queue at once never leaves half of each', () =>
  fixture(true, async ({ store, remove, ids }) => {
    const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
    const first = await single(store, 'deleted-first');
    const removing = remove({ jobIds: ['deleted-first'], confirm: true });
    await nextTurn();
    await assert.rejects(store.action({ action: 'start', id: first.id }), /Không tìm thấy hàng đợi/);
    assert.equal((await removing).jobCount, 1);

    const second = await single(store, 'started-first');
    const starting = store.action({ action: 'start', id: second.id });
    assert.match((await remove({ jobIds: ['started-first'], confirm: true })).error, /đang chờ hoặc đang chạy/);
    assert.equal((await starting).status, 'queued');
    assert.deepEqual(ids(), ['started-first']);
  }));

function browser(responses, { confirmed = true } = {}) {
  const calls = [], events = [], notice = { classList: { toggle() {} }, setAttribute() {} };
  const app = { activeJobId: 'gone', setActiveJob(id) { this.activeJobId = id; }, loadJobsOverview: async () => { app.reloads = (app.reloads || 0) + 1; } };
  const window = {
    AtelierApp: app, confirm: (text) => { window.asked = text; return confirmed; }, dispatchEvent: (event) => events.push(event.detail),
  };
  const context = {
    window, setTimeout: () => 0, clearTimeout() {}, CustomEvent: class { constructor(type, { detail }) { this.detail = detail; } },
    document: { createElement: () => notice, body: { append() {} } },
    fetch: async (url, { body }) => { calls.push([url, JSON.parse(body)]); return responses.shift(); },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../apps/web/features/job-history.js'), 'utf8'), context);
  return { app, calls, events, notice, window, history: window.JobHistory };
}
const reply = (status, body) => ({ status, ok: status === 200, json: async () => body });

test('the page deletes only after a confirmation, and lets go of the job it was following', async () => {
  const refused = browser([], { confirmed: false });
  assert.equal(await refused.history.removeOne({ jobId: 'gone', unfinished: true }), false);
  assert.match(refused.window.asked, /không thể tiếp tục[\s\S]*Ảnh đã tạo vẫn được giữ/);
  assert.equal(refused.calls.length, 0);

  const page = browser([reply(200, { ok: true, jobCount: 1, batchCount: 0, jobIds: ['gone'] })]);
  assert.equal(await page.history.removeOne({ jobId: 'gone' }), true);
  assert.equal(JSON.stringify(page.calls), JSON.stringify([['/api/jobs/delete', { jobIds: ['gone'], confirm: true }]]));
  assert.equal(page.app.activeJobId, '');
  assert.equal(page.app.reloads, 1);
  assert.equal(JSON.stringify(page.events), '[["gone"]]');
  assert.match(page.notice.textContent, /Đã xóa 1 tác vụ/);
});

test('the page explains an older server and repeats the reason a job has to stay', async () => {
  const page = browser([reply(405, {}), reply(400, { ok: false, error: 'Hãy dừng tác vụ trước khi xóa.' })]);
  assert.equal(await page.history.removeOne({ jobId: 'x' }), false);
  assert.match(page.notice.textContent, /khởi động lại Studio/);
  assert.equal(await page.history.removeOne({ batchId: 'y' }), false);
  assert.equal(page.notice.textContent, 'Hãy dừng tác vụ trước khi xóa.');
  assert.equal(page.app.reloads, undefined);
});
