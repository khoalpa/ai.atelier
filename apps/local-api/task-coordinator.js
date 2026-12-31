'use strict';
const crypto = require('node:crypto');
const contracts = require('../../packages/contracts/jobs');
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function queueId(key) {
  const h = crypto.createHash('sha256').update(key).digest('hex').slice(0, 32);
  return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20)].join('-');
}
function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])]),
    );
  return value;
}
function createTaskCoordinator({ store, ai, aiOffline = () => false, pollMs = 300 }) {
  async function enqueue(route, body) {
    const definition = contracts.forRoute(route);
    if (!definition) throw Error('Loại tác vụ không được hỗ trợ.');
    const [kind, task] = definition,
      jobId = contracts.jobId(body.jobId || kind + '-' + crypto.randomUUID());
    const payload = { ...body, jobId },
      requestHash = crypto
        .createHash('sha256')
        .update(JSON.stringify(canonical(payload)))
        .digest('hex');
    const queue = await store.action({
      action: 'create',
      kind,
      name: task.label,
      requestKey: jobId,
      requestHash,
      items: [{ name: task.label, payload }],
    });
    if (queue.status === 'paused' && !queue.items.some((i) => i.status === 'failed'))
      await store.action({ action: 'start', id: queue.id });
    return { ok: true, jobId, queueId: queue.id, resumeMode: task.resume };
  }
  async function find(jobId) {
    try {
      return await store.get(queueId(jobId));
    } catch (e) {
      if (!/Không tìm thấy/.test(e.message)) throw e;
      return null;
    }
  }
  async function position(queue) {
    const rows = await (store.schedulingRows ? store.schedulingRows(true) : store.list());
    const pending = rows
      .filter(
        (q) =>
          q.execution === 'server' &&
          q.requested &&
          !q.stopRequested &&
          !['completed', 'cancelled'].includes(q.status),
      )
      .sort(
        (a, b) =>
          Number(b.status === 'running') - Number(a.status === 'running') ||
          a.createdAt.localeCompare(b.createdAt),
      );
    const index = pending.findIndex((q) => q.id === queue.id);
    if (index < 0) return {};
    const history = new Map();
    for (const row of rows) {
      if (row.status !== 'completed') continue;
      const result = row.items?.[0]?.result;
      const duration =
        row.seconds ??
        (result?.totalSeconds ||
          result?.elapsedSeconds ||
          (Date.parse(row.updatedAt) - Date.parse(row.startedAt)) / 1000 / row.items.length);
      const samples = history.get(row.kind) || [];
      if (duration > 0 && Number.isFinite(duration) && samples.length < 10) {
        samples.push(duration);
        history.set(row.kind, samples);
      }
    }
    let wait = 0;
    for (const q of pending.slice(0, index)) {
      const samples = history.get(q.kind) || [];
      if (!samples.length) {
        wait = null;
        break;
      }
      const seconds = samples.reduce((a, b) => a + b, 0) / samples.length;
      const remaining =
        q.remaining ?? q.items.filter((i) => !['completed', 'cancelled'].includes(i.status)).length;
      if (!remaining) continue;
      // Elapsed time can reduce the active item's estimate only.
      const started = Date.parse(q.currentItemStartedAt);
      const elapsed =
        q.status === 'running' && Number.isFinite(started) ? Math.max(0, (Date.now() - started) / 1000) : 0;
      wait += seconds * (remaining - 1) + Math.max(1, seconds - elapsed);
    }
    const waitingForAi = aiOffline();
    return {
      queuePosition: index + 1,
      queueLength: pending.length,
      waitingForAi,
      waitSeconds: wait === null || waitingForAi ? null : Math.ceil(wait),
    };
  }
  async function status(jobId) {
    contracts.jobId(jobId);
    const queue = await find(jobId),
      item = queue?.items[0];
    const base = { ok: true, jobId };
    if (item) {
      const task = contracts.tasks[queue.kind];
      Object.assign(base, { taskType: task.taskType, updatedAt: queue.updatedAt, resumeMode: task.resume });
      if (queue.status === 'cancelled' || item.status === 'cancelled')
        return { ...base, status: 'cancelled', stage: 'cancelled', resumable: false, results: [] };
      if (item.status === 'completed')
        return {
          ...item.result,
          ...base,
          status: 'completed',
          stage: 'done',
          results: item.result?.results || [],
          response: item.result,
        };
      if (queue.status === 'paused' && item.status !== 'failed')
        return { ...base, status: 'interrupted', stage: 'queued', results: [], resumable: true };
      if (
        queue.status === 'queued' ||
        (item.status !== 'failed' && !item.checkpoint?.submitted && !item.jobId)
      )
        return {
          ...base,
          status: 'queued',
          stage: 'queued',
          ...(await position(queue)),
          results: [],
          resumable: false,
        };
    }
    let disconnected = false;
    try {
      const state = await ai('/job-status', { jobId });
      if (state.status !== 'unknown' || !item) return state;
    } catch (error) {
      if (!item) throw error;
      disconnected = true;
    }
    if (disconnected && item.status !== 'failed') return { ok: true, jobId, disconnected: true };
    return {
      ok: true,
      jobId,
      taskType: contracts.tasks[queue.kind].taskType,
      status: item?.status === 'failed' ? 'interrupted' : 'running',
      stage: 'preparing',
      error: item?.error || '',
      resumable: false,
    };
  }
  async function cancel(jobId) {
    contracts.jobId(jobId);
    const queue = await find(jobId);
    if (queue?.items[0]?.status === 'completed') return status(jobId);
    if (queue) {
      try {
        await store.action({ action: 'cancel-pending', id: queue.id });
        return { ok: true, jobId, status: 'cancelled' };
      } catch (e) {
        if (!/bộ xử lý/.test(e.message)) throw e;
      }
    }
    try {
      return await ai('/cancel-job', { jobId });
    } catch (error) {
      if (!queue || error.code !== 'AI_CONNECTION') throw error;
      const saved = await store.action({ action: 'cancel-offline', id: queue.id });
      return saved.status === 'completed' ? status(jobId) : { ok: true, jobId, status: 'cancelled' };
    }
  }
  async function wait(id, isClosed = () => false) {
    while (!isClosed()) {
      const q = await store.get(id),
        item = q.items[0];
      if (item.status === 'completed') return item.result;
      if (item.status === 'cancelled' || q.status === 'cancelled') throw Error('Tác vụ đã được hủy.');
      if (item.status === 'failed') throw Error(item.error || 'Tác vụ chưa hoàn tất.');
      if (q.status === 'paused') throw Error('Tác vụ đã dừng. Tiếp tục tại Hoạt động.');
      await delay(pollMs);
    }
    return null;
  }
  async function resume(jobId, isClosed) {
    const q = await find(contracts.jobId(jobId));
    if (!q) return ai('/resume-job', { jobId });
    await store.action({ action: 'start', id: q.id });
    return wait(q.id, isClosed);
  }
  return { enqueue, status, cancel, wait, resume, find };
}
module.exports = { createTaskCoordinator, queueId };
