'use strict';
const fs = require('node:fs/promises'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { atomic, read } = require('./asset-catalog');
const { locked, alive } = require('../../../packages/runtime/process-lock');
const metadata = require('../../../packages/storage/metadata');
const contracts = require('../../../packages/contracts/jobs');
const { createSummaries, rows } = require('./record-summaries');
const ID = /^[a-f0-9-]{36}$/;
const isQueue = (name) => /^[a-f0-9-]{36}\.json$/.test(name);
// The list keeps the plain values of a result, such as its download address and duration.
// Images, prompts and per-image details stay in the full record that get() returns.
const plainValues = (result) =>
  result &&
  Object.fromEntries(
    Object.entries(result).filter(([, value]) =>
      typeof value === 'string' ? !value.startsWith('data:') : typeof value !== 'object',
    ),
  );
function createQueueStore(root) {
  const directory = path.join(root, 'workspace/work-queue');
  let tail = Promise.resolve();
  const serial = (fn) => {
    const task = tail.then(() => locked(path.join(directory, 'mutation.lock'), fn));
    tail = task.catch(() => {});
    return task;
  };
  async function get(id) {
    if (!ID.test(id || '')) throw Error('Hàng đợi không hợp lệ.');
    const q = await read(path.join(directory, id + '.json'), null);
    if (!q) throw Error('Không tìm thấy hàng đợi.');
    return q;
  }
  const summaries = createSummaries((file) => {
    const q = metadata.read(file, null);
    return (
      q && {
        ...q,
        owner: undefined,
        items: q.items.map(({ payload, ...i }) => ({ ...i, result: plainValues(i.result) })),
      }
    );
  });
  async function list() {
    await fs.mkdir(directory, { recursive: true });
    return rows(directory)
      .filter((row) => isQueue(row.name))
      .map((row) => summaries.get(directory, row))
      .filter(Boolean)
      .map((q) => ({
        ...q,
        status: q.status === 'running' && q.leaseUntil < Date.now() ? 'interrupted' : q.status,
      }))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }
  const warm = () => summaries.warm(directory, isQueue);
  // Internal scheduler reads only active queues and, for ETA, recent samples.
  async function schedulingRows(history = false) {
    const db = metadata.open(path.dirname(directory));
    if (!db) return list();
    // Project scheduling fields only. Image payloads stay in SQLite until claim.
    const rows = db
      .prepare(
        `
   SELECT status,json_extract(data,'$.id') AS id,json_extract(data,'$.kind') AS kind,
          json_extract(data,'$.createdAt') AS createdAt,json_extract(data,'$.currentItemStartedAt') AS currentItemStartedAt,
          json_extract(data,'$.leaseUntil') AS leaseUntil,
          CASE WHEN ? THEN (SELECT count(*) FROM json_each(documents.data,'$.items') AS item
             WHERE json_extract(item.value,'$.status') NOT IN ('completed','cancelled')) END AS remaining
   FROM documents WHERE kind='work-queue' AND status IN ('queued','running','interrupted')
     AND json_extract(data,'$.execution')='server' AND json_extract(data,'$.requested')=1
     AND coalesce(json_extract(data,'$.stopRequested'),0)=0
   ORDER BY updated_at DESC
  `,
      )
      .all(Number(history));
    for (const row of rows) {
      row.execution = 'server';
      row.requested = true;
      if (row.status === 'running' && row.leaseUntil < Date.now()) row.status = 'interrupted';
    }
    if (history) {
      const recent = db
        .prepare(
          `
    SELECT json_extract(data,'$.kind') AS kind,
           json_extract(data,'$.items[0].result.totalSeconds') AS total,
           json_extract(data,'$.items[0].result.elapsedSeconds') AS elapsed,
           json_extract(data,'$.startedAt') AS started,
           json_extract(data,'$.updatedAt') AS finished,
           json_array_length(data,'$.items') AS count
    FROM documents WHERE kind='work-queue' AND status='completed'
    ORDER BY updated_at DESC LIMIT 100
   `,
        )
        .all();
      for (const r of recent) {
        const seconds =
          r.total || r.elapsed || (Date.parse(r.finished) - Date.parse(r.started)) / 1000 / r.count;
        rows.push({ kind: r.kind, status: 'completed', seconds });
      }
    }
    return rows;
  }
  async function action(body) {
    return serial(async () => {
      let q;
      if (body.action === 'create') {
        if (
          !['manual-color', 'export', ...Object.keys(contracts.tasks)].includes(body.kind) ||
          !Array.isArray(body.items) ||
          !body.items.length ||
          body.items.length > 48
        )
          throw Error('Hàng đợi cần từ 1 đến 48 mục hợp lệ.');
        if (JSON.stringify(body).length > 32 * 1024 * 1024) throw Error('Hàng đợi quá lớn.');
        let id = crypto.randomUUID();
        if (body.requestKey) {
          contracts.jobId(body.requestKey);
          const hash = crypto.createHash('sha256').update(body.requestKey).digest('hex').slice(0, 32);
          id = [
            hash.slice(0, 8),
            hash.slice(8, 12),
            hash.slice(12, 16),
            hash.slice(16, 20),
            hash.slice(20),
          ].join('-');
          const previous = await read(path.join(directory, id + '.json'), null);
          if (previous) {
            if (previous.kind !== body.kind || previous.requestHash !== body.requestHash)
              throw Error('Mã tác vụ đã được dùng với thiết lập khác.');
            return previous;
          }
        }
        q = {
          id,
          requestKey: body.requestKey || '',
          requestHash: body.requestHash || '',
          name: String(body.name || 'Xử lý ảnh').slice(0, 120),
          kind: body.kind,
          status: 'paused',
          createdAt: new Date().toISOString(),
          stopRequested: false,
          owner: null,
          leaseUntil: 0,
          items: body.items.map((i) => ({
            id: crypto.randomUUID(),
            name: String(i.name || 'Ảnh').slice(0, 160),
            status: 'pending',
            payload: i.payload,
            jobId: i.jobId || '',
            result: null,
            error: '',
          })),
        };
      } else {
        q = await get(body.id);
        // A runner may still own a snapshot taken just before cancellation.
        if (q.status === 'cancelled') {
          if (body.action === 'item' && body.status === 'running') return q;
          if (
            ['finish', 'heartbeat', 'postpone', 'cancel-pending', 'cancel-offline', 'stop', 'start'].includes(
              body.action,
            )
          )
            return q;
          throw Error('Tác vụ đã được hủy.');
        }
        if (body.action === 'start') {
          if (['completed', 'cancelled'].includes(q.status)) return q;
          if (q.status === 'running' && q.leaseUntil > Date.now()) return q;
          q.execution = 'server';
          q.requested = true;
          q.stopRequested = false;
          q.status = 'queued';
          q.owner = null;
          q.leaseUntil = 0;
          for (const item of q.items)
            if (item.status === 'failed') {
              item.status = 'pending';
              item.error = '';
            }
        } else if (body.action === 'claim') {
          if (q.execution === 'server' && (!q.requested || q.stopRequested))
            throw Error('Lô đã được yêu cầu dừng.');
          if (typeof body.owner !== 'string' || !ID.test(body.owner))
            throw Error('Phiên xử lý không hợp lệ.');
          const deadRunner =
            q.execution === 'server' &&
            Number.isSafeInteger(q.runnerPid) &&
            q.runnerPid > 0 &&
            !alive(q.runnerPid);
          if (q.owner && q.owner !== body.owner && q.leaseUntil > Date.now() && !deadRunner)
            throw Error('Hàng đợi đang chạy ở cửa sổ khác.');
          q.runnerPid = q.execution === 'server' ? process.pid : null;
          q.owner = body.owner;
          q.leaseUntil = Date.now() + 30000;
          q.stopRequested = false;
          q.currentItemStartedAt = null;
          q.startedAt = new Date().toISOString();
          q.status = 'running';
          for (const item of q.items) if (item.status === 'running') item.status = 'pending';
        } else if (body.action === 'cancel-pending') {
          if (
            q.status === 'completed' ||
            q.items.some((i) => i.status === 'running' || i.checkpoint?.submitted)
          )
            throw Error('Tác vụ đã được chuyển cho bộ xử lý.');
          for (const item of q.items) if (item.status === 'pending') item.status = 'cancelled';
          q.status = 'cancelled';
          q.owner = null;
          q.leaseUntil = 0;
          q.requested = false;
          q.stopRequested = true;
        } else if (body.action === 'cancel-offline') {
          // The AI service is gone and does not resume work on its own, so the
          // cancellation is final here even if the item had been submitted.
          if (q.status === 'completed') return q;
          for (const item of q.items) if (item.status !== 'completed') item.status = 'cancelled';
          q.status = 'cancelled';
          q.owner = null;
          q.leaseUntil = 0;
          q.requested = false;
          q.stopRequested = true;
        } else if (body.action === 'stop') {
          q.stopRequested = true;
          q.requested = false;
          if (q.status !== 'running' || q.leaseUntil < Date.now()) q.status = 'paused';
        } else if (body.action === 'retry') {
          if (q.status === 'running' && q.leaseUntil > Date.now())
            throw Error('Dừng hàng đợi trước khi chạy lại.');
          for (const item of q.items)
            if (item.status === 'failed') {
              item.status = 'pending';
              item.error = '';
            }
          q.status = 'paused';
          q.stopRequested = false;
        } else {
          // An expired lease only makes the queue available for another owner to
          // claim.  It must not invalidate the current owner while no takeover has
          // happened: a suspended machine or a temporarily blocked event loop can
          // delay the heartbeat beyond 30 seconds even though the AI job is still
          // running.  The serialized mutation lock makes the owner comparison the
          // authoritative takeover check.
          if (!body.owner || q.owner !== body.owner)
            throw Error('Phiên xử lý hết hiệu lực. Kết nối lại tại Hoạt động.');
          q.leaseUntil = Date.now() + 30000;
          if (body.action === 'item') {
            const item = q.items.find((i) => i.id === body.itemId);
            if (!item) throw Error('Mục không thuộc hàng đợi.');
            if (!['running', 'completed', 'failed'].includes(body.status))
              throw Error('Trạng thái không hợp lệ.');
            if (item.status === 'completed' && body.status !== 'completed')
              throw Error('Ảnh hoàn tất không được chạy lại.');
            if (body.status !== 'running') {
              q.currentItemStartedAt = null;
            } else if (item.status !== 'running' || !q.currentItemStartedAt) {
              q.currentItemStartedAt = new Date(Date.now()).toISOString();
            }
            item.status = body.status;
            item.error = String(body.error || '').slice(0, 1000);
            if (body.result !== undefined) item.result = body.result;
            if (body.checkpoint !== undefined) item.checkpoint = body.checkpoint;
            if (body.jobId) item.jobId = String(body.jobId).slice(0, 100);
          } else if (body.action === 'postpone') {
            const item = q.items.find((i) => i.id === body.itemId);
            if (!item) throw Error('Mục không thuộc hàng đợi.');
            item.status = 'pending';
            if (body.unsent) {
              item.checkpoint = null;
              item.jobId = '';
            }
            q.status = q.stopRequested ? 'paused' : 'queued';
            q.currentItemStartedAt = null;
            q.owner = null;
            q.leaseUntil = 0;
          } else if (body.action === 'finish') {
            q.status = q.items.every((i) => i.status === 'completed') ? 'completed' : 'paused';
            q.requested = false;
            q.owner = null;
            q.leaseUntil = 0;
          } else if (body.action !== 'heartbeat') throw Error('Thao tác hàng đợi không hợp lệ.');
        }
      }
      q.updatedAt = new Date().toISOString();
      await atomic(path.join(directory, q.id + '.json'), q);
      return q;
    });
  }
  // Deleting saved work waits its turn, so no queue starts between the check and the deletion.
  const exclusive = (fn) => serial(async () => fn());
  return { get, list, warm, action, schedulingRows, exclusive };
}
module.exports = { createQueueStore };
