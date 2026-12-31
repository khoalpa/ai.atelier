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
      await new Promise((resolve) => setTimeout(resolve, 5));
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
}

test('unchanged records are not read again', () =>
  fixture(true, async ({ jobs, file }) => {
    metadata.write(file('old-inpaint'), oldRecord);
    metadata.write(file('second'), { jobId: 'second', status: 'completed' });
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

test('GET /api/jobs sends the summary over HTTP', () =>
  fixture(true, async ({ jobs, file }) => {
    metadata.write(file('old-inpaint'), oldRecord);
    const deps = {
      ...jobs, path, fs, HOST: '127.0.0.1', PORT: 80, ROOT: path.resolve(__dirname, '..'), PROMPTS_FILE: '',
      taskRoutes: async () => false,
      send: (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body); },
    };
    const { handleRequest } = require('../apps/local-api/services/routes')(deps);
    const server = http.createServer((req, res) => handleRequest(req, res).catch((error) => deps.send(res, 500, error.stack)));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/api/jobs`);
      const text = await response.text();
      assert.equal(response.status, 200, text);
      assert(text.length < 2000);
      assert.equal(JSON.parse(text).jobs[0].jobId, 'old-inpaint');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  }));
