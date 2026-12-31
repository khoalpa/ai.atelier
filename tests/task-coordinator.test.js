'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { createQueueStore } = require('../apps/local-api/repositories/work-queue-store'),
  { createRunner } = require('../apps/local-api/queue/work-queue-runner'),
  { createTaskCoordinator } = require('../apps/local-api/task-coordinator'),
  { tasks } = require('../packages/contracts/jobs'),
  metadata = require('../packages/storage/metadata');
async function fixture(run) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-coordinator-'));
  let runner;
  try {
    metadata.migrate(path.join(root, 'workspace'));
    const store = createQueueStore(root),
      calls = [];
    const ai = async (route, body) => {
      calls.push({ route, body });
      return route === '/job-status'
        ? { status: 'unknown' }
        : { ok: true, results: [{ file: 'saved.png' }], jobId: body.jobId };
    };
    runner = createRunner(root, {
      store,
      manualStore: {},
      renderer: {
        stop() {},
        available() {
          return true;
        },
      },
      ai,
      pollMs: 1,
    });
    const coordinator = createTaskCoordinator({ store, ai, pollMs: 1 });
    await run({ root, store, runner, coordinator, calls });
  } finally {
    await runner?.stop();
    metadata.close(path.join(root, 'workspace'));
    assert(root.startsWith(path.resolve(os.tmpdir()) + path.sep));
    fs.rmSync(root, { recursive: true, force: true });
  }
}
test('all generation contracts use the durable queue and preserve the complete response', () =>
  fixture(async ({ coordinator, runner, calls }) => {
    for (const [kind, definition] of Object.entries(tasks)) {
      const jobId = 'contract-' + kind,
        accepted = await coordinator.enqueue(definition.route, { jobId, seed: 42 });
      assert.equal((await coordinator.status(jobId)).status, 'queued');
      await runner.tick();
      assert.equal((await coordinator.wait(accepted.queueId)).results[0].file, 'saved.png');
      assert.equal((await coordinator.status(jobId)).status, 'completed');
      assert.equal(calls.find((c) => c.body.jobId === jobId).route, definition.route);
    }
  }));
test('repeated requests are idempotent and conflicting requests cannot overwrite them', () =>
  fixture(async ({ coordinator, runner, calls }) => {
    const first = await coordinator.enqueue('/enhance', { jobId: 'same', seed: 2 });
    assert.equal((await coordinator.enqueue('/enhance', { seed: 2, jobId: 'same' })).queueId, first.queueId);
    await assert.rejects(coordinator.enqueue('/enhance', { jobId: 'same', seed: 3 }), /thiết lập khác/);
    await runner.tick();
    await coordinator.enqueue('/enhance', { jobId: 'same', seed: 2 });
    await runner.tick();
    assert.equal(calls.filter((c) => c.route === '/enhance').length, 1);
  }));
test('closing the waiting client does not cancel queued work; pending cancellation does', () =>
  fixture(async ({ coordinator, runner, calls }) => {
    const first = await coordinator.enqueue('/enhance', { jobId: 'closed' });
    assert.equal(await coordinator.wait(first.queueId, () => true), null);
    await runner.tick();
    assert.equal((await coordinator.wait(first.queueId)).ok, true);
    await coordinator.enqueue('/tryon', { jobId: 'cancelled' });
    await coordinator.cancel('cancelled');
    await runner.tick();
    assert.equal((await coordinator.status('cancelled')).status, 'cancelled');
    assert(!calls.some((c) => c.route === '/tryon'));
  }));
test('rollback does not resurrect removed metadata; migrating again retains the rollback state', () =>
  fixture(async ({ root }) => {
    const home = path.join(root, 'workspace'),
      file = path.join(home, 'jobs/old.json');
    metadata.write(file, { status: 'completed' });
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, '{"status":"obsolete"}');
    metadata.remove(file);
    metadata.exportLegacy(home);
    assert(!fs.existsSync(file));
    metadata.migrate(home);
    assert.equal(metadata.exists(file), false);
  }));
test('queue position, historical wait and lost AI connection', () =>
  fixture(async ({ store, coordinator, runner }) => {
    const route = tasks.inpaint.route;
    await coordinator.enqueue(route, { jobId: 'history' });
    await runner.tick();
    await coordinator.enqueue(route, { jobId: 'first' });
    const next = await coordinator.enqueue(route, { jobId: 'second' });
    const state = await coordinator.status('second');
    assert.equal(state.queuePosition, 2);
    assert.equal(state.queueLength, 2);
    assert.ok(state.waitSeconds > 0);
    const q = await store.action({ action: 'claim', id: next.queueId, owner: next.queueId });
    await store.action({
      action: 'item',
      id: q.id,
      owner: next.queueId,
      itemId: q.items[0].id,
      status: 'running',
      checkpoint: { submitted: true, jobId: 'second' },
      jobId: 'second',
    });
    const offline = createTaskCoordinator({
      store,
      ai: async () => {
        throw Error('offline');
      },
    });
    assert.equal((await offline.status('second')).disconnected, true);
  }));

for (const boundary of ['claim', 'read'])
  test('cancel after ' + boundary + ' stays terminal', () =>
    fixture(async ({ store, runner, coordinator, calls }) => {
      const { jobId, queueId } = await coordinator.enqueue('/enhance', { jobId: 'race-' + boundary });
      const original = store.get;
      let armed = true;
      store.get = async (id) => {
        if (!armed) return original(id);
        armed = false;
        const snapshot = await original(id);
        assert.equal((await coordinator.cancel(jobId)).status, 'cancelled');
        return boundary === 'read' ? snapshot : original(id);
      };
      await runner.tick();
      assert.equal(armed, false);
      assert.equal(calls.length, 0);
      assert.equal((await original(queueId)).status, 'cancelled');
      assert.equal((await coordinator.status(jobId)).status, 'cancelled');
    }),
  );
test('saved completion wins over stale AI state', () =>
  fixture(async ({ store, runner, coordinator }) => {
    await coordinator.enqueue('/enhance', { jobId: 'saved' });
    await runner.tick();
    const stale = createTaskCoordinator({ store, ai: async () => ({ status: 'interrupted' }) });
    const state = await stale.status('saved');
    assert.equal(state.status, 'completed');
    assert.equal(state.results[0].file, 'saved.png');
  }));

test('paused queue retains its checkpoint when AI state is unknown', () =>
  fixture(async ({ store, coordinator }) => {
    const { jobId, queueId: id } = await coordinator.enqueue('/enhance', { jobId: 'paused' });
    const owner = id;
    const q = await store.action({ action: 'claim', id, owner });
    await store.action({
      action: 'item',
      id,
      owner,
      itemId: q.items[0].id,
      status: 'running',
      jobId,
      checkpoint: { submitted: true, jobId },
    });
    await store.action({ action: 'finish', id, owner });
    const state = await coordinator.status(jobId);
    assert.equal(state.status, 'interrupted');
    assert.equal(state.resumable, true);
  }));
test('SQLite scheduler skips history and limits ETA samples', () =>
  fixture(async ({ root, store, coordinator }) => {
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'live' });
    const q = await store.get(queueId);
    metadata.batchWrite(
      Array.from({ length: 105 }, () => {
        const id = require('node:crypto').randomUUID();
        return [
          path.join(root, 'workspace', 'work-queue', id + '.json'),
          { ...q, id, status: 'completed', items: [{ result: { totalSeconds: 12 } }] },
        ];
      }),
    );
    const active = await store.schedulingRows();
    assert.equal(active.length, 1);
    assert.equal(active[0].items, undefined);
    assert.equal((await store.schedulingRows(true))[0].remaining, 1);
    assert.equal((await store.schedulingRows(true)).length, 101);
    await coordinator.enqueue('/enhance', { jobId: 'behind' });
    assert.equal((await coordinator.status('behind')).waitSeconds, 12);
  }));

test('only the current image can consume its ETA budget', () =>
  fixture(async ({ root, store, coordinator }) => {
    const { queueId } = await coordinator.enqueue('/enhance', { jobId: 'waiting' });
    const { kind } = await store.get(queueId);
    const batch = await store.action({ action: 'create', kind, items: [{}, {}, {}] });
    const id = batch.id;
    await store.action({ action: 'start', id });
    await store.action({ action: 'claim', id, owner: id });
    const update = (index, status) =>
      store.action({
        action: 'item',
        id,
        owner: id,
        itemId: batch.items[index].id,
        status,
      });
    const now = Date.now;
    let clock = now();
    Date.now = () => clock;
    try {
      const history = require('node:crypto').randomUUID();
      metadata.batchWrite([
        [
          path.join(root, 'workspace', 'work-queue', history + '.json'),
          { ...batch, id: history, status: 'completed', items: [{ result: { totalSeconds: 60 } }] },
        ],
      ]);
      await update(0, 'running');
      clock += 60000;
      await update(0, 'completed');
      await update(1, 'running');
      assert.equal((await coordinator.status('waiting')).waitSeconds, 120);
      clock += 20000;
      await update(1, 'running');
      assert.equal((await coordinator.status('waiting')).waitSeconds, 100);
      clock += 60000;
      await store.action({ action: 'heartbeat', id, owner: id });
      assert.equal((await coordinator.status('waiting')).waitSeconds, 61);
    } finally {
      Date.now = now;
    }
  }));
