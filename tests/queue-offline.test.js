'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  http = require('node:http'),
  path = require('node:path'),
  os = require('node:os');
const { createQueueStore } = require('../apps/local-api/repositories/work-queue-store'),
  { createRunner } = require('../apps/local-api/queue/work-queue-runner'),
  { createTaskCoordinator } = require('../apps/local-api/task-coordinator'),
  metadata = require('../packages/storage/metadata');

const refused = () => Object.assign(Error('down'), { code: 'AI_CONNECTION', refused: true });
const lost = () => Object.assign(Error('lost'), { code: 'AI_CONNECTION', refused: false });

async function fixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-offline-'));
  let runner;
  try {
    metadata.migrate(path.join(root, 'workspace'));
    const store = createQueueStore(root),
      calls = [],
      service = { respond: () => ({ ok: true, results: [{ file: 'saved.png' }] }) };
    const ai = async (route, body) => {
      if (body.jobId !== 'connection-check') calls.push(route);
      return service.respond(route, body);
    };
    const exported = [];
    runner = createRunner(root, {
      store,
      manualStore: {
        save: async () => ({ id: 'p', revision: 1, document: {} }),
        exportImage: async (body) => {
          exported.push(body.name);
          return { url: '/outputs/manual/x/result.png' };
        },
      },
      renderer: { stop() {}, available: () => true, render: async () => '' },
      ai,
      pollMs: 1,
    });
    const coordinator = createTaskCoordinator({
      store,
      ai,
      aiOffline: () => runner.status().aiOffline,
      pollMs: 1,
    });
    await run({ root, store, runner, coordinator, calls, service, exported });
  } finally {
    await runner?.stop();
    metadata.close(path.join(root, 'workspace'));
    assert(root.startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  }
}

test('a job sent before the AI service starts waits, then runs once', () =>
  fixture(async ({ store, runner, coordinator, calls, service }) => {
    const online = service.respond;
    service.respond = () => {
      throw refused();
    };
    const first = await coordinator.enqueue('/enhance', { jobId: 'early' });
    await runner.tick();
    await runner.tick();
    const waiting = await store.get(first.queueId);
    assert.equal(waiting.status, 'queued');
    assert.equal(waiting.items[0].status, 'pending');
    assert.equal(waiting.items[0].error, '');
    assert.equal(waiting.items[0].checkpoint, null);
    await coordinator.enqueue('/enhance', { jobId: 'behind' });
    for (const jobId of ['early', 'behind']) {
      const state = await coordinator.status(jobId);
      assert.equal(state.status, 'queued');
      assert.equal(state.waitingForAi, true);
      assert.equal(state.waitSeconds, null);
    }
    service.respond = online;
    calls.length = 0;
    await runner.tick();
    assert.equal((await coordinator.status('early')).status, 'completed');
    assert.equal((await coordinator.status('behind')).waitingForAi, false);
    assert.deepEqual(calls, ['/enhance']);
  }));

test('local work runs while an AI job waits for the service', () =>
  fixture(async ({ store, runner, coordinator, service, exported }) => {
    service.respond = () => {
      throw refused();
    };
    await coordinator.enqueue('/enhance', { jobId: 'blocked' });
    await runner.tick();
    const asset = { url: '/samples/a.png', width: 8, height: 8, name: 'a.png' };
    const local = await store.action({
      action: 'create',
      kind: 'manual-color',
      items: [{ name: 'local.png', payload: { asset } }],
    });
    await store.action({ action: 'start', id: local.id });
    await runner.tick();
    assert.equal((await store.get(local.id)).status, 'completed');
    assert.deepEqual(exported, ['local.png']);
    assert.equal((await coordinator.status('blocked')).status, 'queued');
  }));

test('an outage during a job releases the queue and continues from the checkpoint', () =>
  fixture(async ({ store, runner, coordinator, calls, service }) => {
    service.respond = () => {
      throw lost();
    };
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'crashed' });
    await runner.tick();
    const released = await store.get(queueId);
    assert.equal(released.status, 'queued');
    assert.equal(released.owner, null);
    assert.equal(released.items[0].checkpoint.submitted, true);
    assert.equal(calls.filter((route) => route === '/enhance').length, 1);
    service.respond = (route) =>
      route === '/job-status'
        ? { status: 'interrupted', resumable: true }
        : { ok: true, results: [{ file: 'resumed.png' }] };
    await runner.tick();
    assert.equal((await coordinator.status('crashed')).results[0].file, 'resumed.png');
    assert.equal(calls.filter((route) => route === '/enhance').length, 1);
    assert.equal(calls.filter((route) => route === '/resume-job').length, 1);
  }));

test('cancel works while the service is away and the job never restarts', () =>
  fixture(async ({ store, runner, coordinator, calls, service }) => {
    let cancelled;
    service.respond = (route) => {
      // Cancel from inside the outage, as the user does while the job is active.
      if (route === '/job-status') cancelled ??= coordinator.cancel('unwanted');
      throw lost();
    };
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'unwanted' });
    await runner.tick();
    assert.equal((await cancelled).status, 'cancelled');
    assert.equal((await coordinator.status('unwanted')).status, 'cancelled');
    service.respond = (route) =>
      route === '/job-status' ? { status: 'interrupted', resumable: true } : { ok: true, results: [] };
    calls.length = 0;
    await coordinator.enqueue('/tryon', { jobId: 'next' });
    await runner.tick();
    assert.equal((await store.get(queueId)).status, 'cancelled');
    assert.equal((await coordinator.status('next')).status, 'completed');
    assert.deepEqual(calls, ['/tryon']);
  }));

test('stop during an outage pauses the queue and can be continued later', () =>
  fixture(async ({ store, runner, coordinator, calls, service }) => {
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'stopped' });
    let polls = 0,
      stopping;
    service.respond = (route) => {
      if (route === '/job-status') {
        polls++;
        stopping ??= store.action({ action: 'stop', id: queueId });
      }
      throw lost();
    };
    await runner.tick();
    await stopping;
    assert.ok(polls < 5, 'stop must not wait for the outage limit');
    assert.equal((await store.get(queueId)).status, 'paused');
    assert.equal((await coordinator.status('stopped')).resumable, true);
    service.respond = () => ({ status: 'completed', results: [{ file: 'kept.png' }] });
    await store.action({ action: 'start', id: queueId });
    await runner.tick();
    assert.equal((await coordinator.status('stopped')).results[0].file, 'kept.png');
    assert.equal(calls.filter((route) => route === '/enhance').length, 1);
  }));

test('an interrupted job is not resumed after a stop request', () =>
  fixture(async ({ store, runner, coordinator, calls, service }) => {
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'late-stop' });
    let stopped = false;
    service.respond = async (route) => {
      if (route === '/enhance') throw lost();
      if (!stopped) await store.action({ action: 'stop', id: queueId });
      stopped = true;
      return { status: 'interrupted', resumable: true };
    };
    await runner.tick();
    assert.equal((await store.get(queueId)).status, 'paused');
    assert(!calls.includes('/resume-job'));
  }));

test('only a refused connection counts as never delivered', async () => {
  const server = http.createServer((req) => req.socket.destroy());
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const { callAiJson } = require('../apps/local-api/services/transport')({ http, AI_PORT: port });
  await assert.rejects(callAiJson('/enhance', {}), { code: 'AI_CONNECTION', refused: false });
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(callAiJson('/enhance', {}), { code: 'AI_CONNECTION', refused: true });
});

test('job history shows a job cancelled during an outage as cancelled', () =>
  fixture(async ({ root, store, coordinator }) => {
    const JOBS_DIR = path.join(root, 'workspace/jobs');
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'stale' });
    metadata.write(path.join(JOBS_DIR, 'stale.json'), { jobId: 'stale', status: 'running', resumable: true });
    await store.action({ action: 'cancel-offline', id: queueId });
    const { listJobs } = require('../apps/local-api/services/jobs')({ JOBS_DIR, ROOT: root, path, fs });
    const jobs = listJobs().filter((job) => job.jobId === 'stale');
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].status, 'cancelled');
    assert.equal(jobs[0].resumable, false);
  }));
