'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const metadata = require('../packages/storage/metadata');
const createJobs = require('../apps/local-api/services/jobs');
const { createQueueStore } = require('../apps/local-api/repositories/work-queue-store');
const { createTaskCoordinator, queueId } = require('../apps/local-api/task-coordinator');

const IMAGE = 'data:image/png;base64,' + 'A'.repeat(200000);
const oldResponse = {
  ok: true,
  directory: 'workspace/outputs/inpaint_old',
  results: [{ seed: 7, image: IMAGE, outsideMaskMAE: 0 }],
};
const oldRecord = {
  jobId: 'old-inpaint',
  taskType: 'inpaint',
  status: 'completed',
  stage: 'done',
  updatedAt: '2026-01-02T00:00:00.000Z',
  results: [{ kind: 'inpaint', seed: 7, file: 'workspace/outputs/inpaint_old/result_seed_7.png' }],
  promptHistory: [{ prompt: 'x' }],
  events: [{ sequence: 1 }],
  response: oldResponse,
};

async function fixture(sqlite, run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-jobs-'));
  const JOBS_DIR = path.join(root, 'workspace/jobs');
  try {
    if (sqlite) metadata.migrate(path.join(root, 'workspace'));
    const jobs = createJobs({ JOBS_DIR, ROOT: root, path, fs });
    const store = createQueueStore(root);
    await run({ root, jobs, store, file: (name) => path.join(JOBS_DIR, name + '.json') });
  } finally {
    metadata.close();
    assert(root.startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

async function finishedQueue(store, jobId, kind, result) {
  const owner = '11111111-1111-1111-1111-111111111111';
  const queue = await store.action({
    action: 'create', kind, requestKey: jobId, requestHash: 'h', items: [{ payload: { jobId } }],
  });
  await store.action({ action: 'start', id: queue.id });
  await store.action({ action: 'claim', id: queue.id, owner });
  await store.action({
    action: 'item', id: queue.id, owner, itemId: queue.items[0].id, status: 'completed', result,
  });
  await store.action({ action: 'finish', id: queue.id, owner });
  assert.equal(queue.id, queueId(jobId));
  return queue.id;
}
// A record is kept in memory only after the millisecond of its last write has passed.
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

async function overHttp(deps, route, check) {
  const { handleRequest } = require('../apps/local-api/services/routes')({
    path, fs, HOST: '127.0.0.1', PORT: 80, ROOT: path.resolve(__dirname, '..'), PROMPTS_FILE: '',
    taskRoutes: async () => false,
    send: (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body); },
    ...deps,
  });
  const server = http.createServer((req, res) =>
    handleRequest(req, res).catch((error) => { res.writeHead(500); res.end(error.stack); }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${route}`);
    const text = await response.text();
    assert.equal(response.status, 200, text);
    check(JSON.parse(text), text.length);
  } finally {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
}

for (const sqlite of [true, false]) {
  const storage = sqlite ? 'SQLite' : 'JSON files';

  test(`${storage}: the list keeps every job but no embedded image`, () =>
    fixture(sqlite, async ({ jobs, store, file }) => {
      metadata.write(file('old-inpaint'), oldRecord);
      metadata.write(file('old-inpaint.request'), { editableMask: IMAGE });
      await finishedQueue(store, 'old-inpaint', 'inpaint', oldResponse);
      await finishedQueue(store, 'queue-only', 'tryon', {
        ok: true, results: [{ seed: 3, file: 'a.png', image: IMAGE }],
      });
      const list = jobs.listJobs();
      assert.deepEqual(list.map((job) => job.jobId), ['queue-only', 'old-inpaint']);
      assert(JSON.stringify(list).length < 2000);
      const { response, promptHistory, events, ...summary } = oldRecord;
      assert.deepEqual(list[1], summary);
      assert.deepEqual(list[0].results, [{ seed: 3, file: 'a.png' }]);
      assert.equal(list[0].taskType, 'tryon');
    }));

  test(`${storage}: the list follows later changes`, () =>
    fixture(sqlite, async ({ jobs, store, file }) => {
      metadata.write(file('live'), { jobId: 'live', status: 'running', completedSteps: 1 });
      assert.equal(jobs.listJobs()[0].completedSteps, 1);
      await settle();
      metadata.write(file('live'), { jobId: 'live', status: 'running', completedSteps: 2, response: oldResponse });
      assert.equal(jobs.listJobs()[0].completedSteps, 2);
      const queue = await store.action({
        action: 'create', kind: 'enhance', requestKey: 'live', items: [{ payload: {} }],
      });
      await store.action({ action: 'cancel-offline', id: queue.id });
      assert.equal(jobs.listJobs()[0].status, 'cancelled');
      assert.equal(metadata.read(file('live')).status, 'running', 'listing never rewrites the record');
      metadata.remove(file('live'));
      assert.equal(jobs.listJobs().length, 1, 'only the queue remains');
      assert.equal(jobs.listJobs()[0].queueId, queue.id);
    }));

  test(`${storage}: the queue list keeps progress and downloads but no embedded image`, () =>
    fixture(sqlite, async ({ store }) => {
      const id = await finishedQueue(store, 'old-inpaint', 'inpaint', {
        ...oldResponse, structurePreview: IMAGE, promptHistory: [{ prompt: 'x' }],
        url: '/outputs/a.png', filename: 'a.png', totalSeconds: 12,
      });
      const [queue] = await store.list();
      assert(JSON.stringify(queue).length < 1000);
      assert.equal(queue.id, id);
      assert.equal(queue.status, 'completed');
      assert.equal(queue.owner, undefined);
      assert.equal(queue.items[0].status, 'completed');
      assert.equal(queue.items[0].payload, undefined);
      assert.deepEqual(queue.items[0].result, {
        ok: true, directory: oldResponse.directory, url: '/outputs/a.png', filename: 'a.png', totalSeconds: 12,
      });
      const full = await store.get(id);
      assert.equal(full.items[0].result.results[0].image, IMAGE, 'the saved record stays whole');
      assert.deepEqual(full.items[0].payload, { jobId: 'old-inpaint' });
    }));

  test(`${storage}: the queue list follows later changes`, () =>
    fixture(sqlite, async ({ root, store }) => {
      const owner = '11111111-1111-1111-1111-111111111111';
      const { id, items } = await store.action({
        action: 'create', kind: 'export', items: [{ name: 'A', payload: {} }, { name: 'B', payload: {} }],
      });
      await store.action({ action: 'claim', id, owner });
      const states = async () => {
        await settle();
        const [queue] = await store.list();
        return [queue.status, ...queue.items.map((item) => item.status)];
      };
      assert.deepEqual(await states(), ['running', 'pending', 'pending']);
      await store.action({ action: 'item', id, owner, itemId: items[0].id, status: 'completed', result: { url: '/a' } });
      assert.deepEqual(await states(), ['running', 'completed', 'pending']);
      await store.action({ action: 'item', id, owner, itemId: items[1].id, status: 'failed', error: 'x' });
      await store.action({ action: 'finish', id, owner });
      assert.deepEqual(await states(), ['paused', 'completed', 'failed']);
      assert.equal((await store.list())[0].items[1].error, 'x');
      metadata.remove(path.join(root, 'workspace/work-queue', id + '.json'));
      assert.deepEqual(await store.list(), []);
    }));
}

test('unchanged records are not read again', () =>
  fixture(true, async ({ jobs, file }) => {
    metadata.write(file('old-inpaint'), oldRecord);
    metadata.write(file('second'), { jobId: 'second', status: 'completed' });
    await settle();
    await jobs.warmJobs();
    const { readWithout } = metadata;
    let reads = 0;
    metadata.readWithout = (...args) => { reads++; return readWithout(...args); };
    try {
      assert.equal(jobs.listJobs().length, 2);
      assert.equal(reads, 0);
      metadata.write(file('second'), { jobId: 'second', status: 'failed' });
      assert.equal(jobs.listJobs().find((job) => job.jobId === 'second').status, 'failed');
      assert.equal(reads, 1);
    } finally {
      metadata.readWithout = readWithout;
    }
  }));

test('unchanged queues are not read again, but an expired lease still shows', () =>
  fixture(true, async ({ store }) => {
    await finishedQueue(store, 'old-inpaint', 'inpaint', oldResponse);
    const live = await store.action({ action: 'create', kind: 'export', items: [{ payload: {} }] });
    await store.action({ action: 'claim', id: live.id, owner: '11111111-1111-1111-1111-111111111111' });
    await settle();
    await store.warm();
    const { read } = metadata, { now } = Date;
    metadata.read = () => assert.fail('an unchanged queue was read again');
    try {
      const status = async () => (await store.list()).find((queue) => queue.id === live.id).status;
      assert.equal((await store.list()).length, 2);
      assert.equal(await status(), 'running');
      Date.now = () => now() + 60000;
      assert.equal(await status(), 'interrupted');
    } finally {
      metadata.read = read;
      Date.now = now;
    }
  }));

test('a single job still returns an old record with its embedded image', () =>
  fixture(true, async ({ store, file }) => {
    metadata.write(file('old-inpaint'), oldRecord);
    const ai = async (route, { jobId }) => {
      assert.equal(route, '/job-status');
      return { ok: true, ...metadata.read(file(jobId)) };
    };
    const coordinator = createTaskCoordinator({ store, ai });
    const recordOnly = await coordinator.status('old-inpaint');
    assert.equal(recordOnly.response.results[0].image, IMAGE);
    await finishedQueue(store, 'old-inpaint', 'inpaint', oldResponse);
    const queued = await coordinator.status('old-inpaint');
    assert.equal(queued.status, 'completed');
    assert.equal(queued.results[0].image, IMAGE);
  }));

test('the job and queue lists are short over HTTP; one queue is sent whole', () =>
  fixture(true, async ({ jobs, store, file }) => {
    metadata.write(file('old-inpaint'), oldRecord);
    const id = await finishedQueue(store, 'old-inpaint', 'inpaint', oldResponse);
    const deps = { ...jobs, workQueue: store };
    await overHttp(deps, '/api/jobs', (body, size) => {
      assert(size < 2000);
      assert.equal(body.jobs[0].jobId, 'old-inpaint');
    });
    await overHttp(deps, '/api/work-queue', (body, size) => {
      assert(size < 2000);
      assert.equal(body.items[0].id, id);
    });
    await overHttp(deps, '/api/work-queue?id=' + id, (body) =>
      assert.equal(body.queue.items[0].result.results[0].image, IMAGE));
  }));
