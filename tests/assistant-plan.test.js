'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const test = require('node:test');
const { plan, MAX_TEXT } = require('../apps/local-api/domain/assistant/assistant-plan');
const { TOOL_NAMES } = require('../apps/local-api/domain/assistant/intents');
const rows = require('./fixtures/assistant-sentences.json');

const answer = (steps) => ({ message: { content: JSON.stringify({ steps }) } });
// Stands in for the language model: translates known steps, decides nothing.
const translator = (english = 'placeholder') => {
  const calls = [];
  const request = async (payload) => {
    calls.push(payload);
    const parts = JSON.parse(payload.messages.at(-1).content);
    return answer(parts.map((part) => ({ tool: part.tool === '?' ? 'unclear' : part.tool, english })));
  };
  return { calls, request };
};
const never = async () => { throw Error('The language model must not be used here.'); };
const offline = async () => { throw Object.assign(Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }); };
const labels = (result) => [
  ...result.steps.map((step) => step.tool),
  ...result.skipped.map(({ reason }) => (['delete', 'system', 'background', 'manual'].includes(reason) ? 'unsupported' : reason)),
];
// One request gives two different reasons for the same "unsupported" label.
const KNOWN_MISSES = ['xóa phông nền rồi thay bằng nền trắng'];

test('the written rules alone place at least 90% of the Vietnamese sentences', async () => {
  const wrong = [];
  let correct = 0;
  for (const row of rows) {
    const model = translator();
    const result = await plan({ text: row.text }, model.request, 'local');
    const args = Object.assign({}, ...result.steps.map((step) => step.args));
    const good = labels(result).join() === row.expect.join()
      && Object.entries(row.args || {}).every(([key, value]) => args[key] === value);
    const asked = model.calls.some((call) => JSON.parse(call.messages.at(-1).content).some((part) => part.tool === '?'));
    if (good) correct++;
    else if (!asked && !KNOWN_MISSES.includes(row.text)) wrong.push(`${row.text} -> ${labels(result)} ${JSON.stringify(args)}`);
  }
  console.log(`Rules only: ${correct}/${rows.length}`);
  assert(correct / rows.length >= 0.9, `${correct}/${rows.length}`);
  assert(wrong.length <= 1, 'rules chose wrongly:\n' + wrong.join('\n'));
});

test('a common object needs no language model', async () => {
  const result = await plan({ text: 'Xóa cái ghế bên trái' }, never, 'local');
  assert.equal(result.usedModel, false);
  assert.deepEqual(result.steps.map(({ tool, args }) => [tool, args.search, args.side]), [['inpaint', 'chair', 'left']]);
});

test('the check after a removal also covers the general kind of object', async () => {
  const check = async (text, english) => (await plan({ text }, translator(english).request, 'local')).steps[0].args.check;
  // A real run painted a motorboat where the sailboat was; "sailboat" alone missed it.
  assert.equal(await check('Xóa chiếc thuyền buồm', 'sailboat'), 'sailboat, boat');
  assert.equal(await check('Xóa mấy chiếc thuyền buồm', 'white sailboats'), 'white sailboats, boat');
  assert.equal(await check('Xóa dây điện', 'power line'), 'power line');
  assert.equal(await check('Xóa cái ghế bên trái'), 'chair');
  const offlineStep = (await plan({ text: 'Xóa chiếc thuyền buồm' }, offline, 'local')).steps[0];
  assert.equal(offlineStep.args.check, '', 'the check needs an English name');
});

test('the language model is asked once, for fixed fields, and unloaded at once', async () => {
  const model = translator('white ao dai');
  const result = await plan({ text: 'Cho cô ấy mặc áo dài trắng' }, model.request, 'local');
  assert.equal(model.calls.length, 1);
  const [call] = model.calls;
  assert.equal(call.keep_alive, 0);
  assert.equal(call.stream, false);
  const { tool } = call.format.properties.steps.items.properties;
  assert(TOOL_NAMES.every((name) => tool.enum.includes(name)));
  assert.equal(call.format.properties.steps.maxItems, 1);
  assert.equal(result.steps[0].args.prompt, 'white ao dai');
  assert.equal(result.steps[0].addedColours, undefined);
});

test('makeup and face requests keep the exact words for their own readers', async () => {
  const text = 'Đánh son đỏ rượu và kẻ mắt mảnh';
  const result = await plan({ text }, never, 'local');
  assert.deepEqual(result.steps.map((step) => [step.tool, step.args.description]), [['makeup', text]]);
});

test('a colour that the person did not write is reported', async () => {
  const result = await plan({ text: 'Cho cô ấy mặc áo dài trắng' }, translator('black ao dai').request, 'local');
  assert.deepEqual(result.steps[0].addedColours, ['black']);
});

test('at most three steps, in the order written', async () => {
  const result = await plan({ text: 'Xóa cái ghế rồi mở rộng ảnh sang 16:9 rồi làm nét ảnh rồi đánh son đỏ' }, translator().request, 'local');
  assert.deepEqual(result.steps.map((step) => step.tool), ['inpaint', 'outpaint', 'enhance']);
  assert.equal(result.dropped.length, 1);
});

test('requests to delete data or change the system never become steps', async () => {
  for (const [text, reason] of [['Xóa hết ảnh trong thư viện', 'delete'], ['Đổi model khác cho mình', 'system']]) {
    const result = await plan({ text }, translator().request, 'local');
    assert.deepEqual([result.steps, result.skipped.map((item) => item.reason)], [[], [reason]], text);
  }
});

test('without the language model, clear requests still work and say so', async () => {
  const result = await plan({ text: 'Cho cô ấy mặc áo dài trắng' }, offline, 'local');
  assert.equal(result.steps[0].tool, 'tryon');
  assert.equal(result.steps[0].untranslated, true);
  assert(result.steps[0].fallback.includes('áo dài trắng'));
  assert.match(result.offline, /Ollama/);
  await assert.rejects(plan({ text: 'Xin chào' }, offline, 'local'), /Ollama/);
});

test('bad input and bad answers are refused', async () => {
  for (const text of ['', '   ', 'a'.repeat(MAX_TEXT + 1), 5, undefined]) await assert.rejects(plan({ text }, never, 'local'));
  await assert.rejects(plan(null, never, 'local'));
  for (const content of ['not json', '{}', '{"steps":[]}', '{"steps":"x"}'])
    assert.match((await plan({ text: 'Cho cô ấy mặc áo dài trắng' }, async () => ({ message: { content } }), 'local')).offline, /chưa trả lời trọn vẹn/);
  const invented = await plan({ text: 'Xin chào' }, async () => answer([{ tool: 'delete_everything', english: '' }]), 'local');
  assert.deepEqual([invented.steps, invented.skipped[0].reason], [[], 'unclear']);
});

// The real route and the real Ollama client, with a stand-in Ollama server.
async function service({ jobs = [], reply }, check) {
  const seen = [];
  const ollama = http.createServer((req, res) => {
    let body = '';
    req.on('data', (chunk) => { body += chunk; });
    req.on('end', () => { seen.push(JSON.parse(body)); reply(res, JSON.parse(body)); });
  });
  await new Promise((resolve) => ollama.listen(0, '127.0.0.1', resolve));
  const base = { http, path, fs, LLM_BASE_URL: `http://127.0.0.1:${ollama.address().port}` };
  const { requestLocalLlm } = require('../apps/local-api/services/prompts')(base);
  const { handleRequest } = require('../apps/local-api/services/routes')({
    ...base, HOST: '127.0.0.1', PORT: 80, ROOT: path.resolve(__dirname, '..'), PROMPTS_FILE: '', PROMPT_LLM_MODEL: 'local',
    taskRoutes: async () => false, serviceManager: { busy: () => false }, listJobs: () => jobs, requestLocalLlm,
    parseJson: async (req) => { let body = ''; for await (const chunk of req) body += chunk; return JSON.parse(body); },
    send: (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(body); },
  });
  const web = http.createServer((req, res) => handleRequest(req, res).catch((error) => { res.writeHead(500); res.end(error.stack); }));
  await new Promise((resolve) => web.listen(0, '127.0.0.1', resolve));
  const post = (text, signal) => fetch(`http://127.0.0.1:${web.address().port}/api/assistant/plan`, { method: 'POST', body: JSON.stringify({ text }), signal });
  try { await check({ post, seen, requestLocalLlm }); } finally {
    for (const server of [web, ollama]) { server.closeAllConnections(); await new Promise((resolve) => server.close(resolve)); }
  }
}
const translate = (res) => res.end(JSON.stringify(answer([{ tool: 'tryon', english: 'white ao dai' }])));

test('the route answers, and every local model call frees the GPU unless told otherwise', () =>
  service({ reply: translate }, async ({ post, seen, requestLocalLlm }) => {
    const response = await post('Cho cô ấy mặc áo dài trắng');
    assert.equal(response.status, 200);
    assert.equal((await response.json()).steps[0].args.prompt, 'white ao dai');
    assert.equal((await post('')).status, 400);
    await requestLocalLlm({ model: 'local' });
    await requestLocalLlm({ model: 'local', keep_alive: '5m' });
    assert.deepEqual(seen.map((body) => body.keep_alive), [0, 0, '5m']);
  }));

test('the language model stays off the GPU while an image job runs', async () => {
  for (const status of ['running', 'cancelling', 'queued'])
    await service({ jobs: [{ status }], reply: translate }, async ({ post, seen }) => {
      const response = await post('Cho cô ấy mặc áo dài trắng');
      assert.equal(response.status, 409);
      assert.match((await response.json()).error, /Đợi tác vụ ảnh/);
      assert.equal((await post('Xóa cái ghế bên trái')).status, 200);
      assert.equal(seen.length, 0);
    });
});

test('pressing Stop ends the language model call', async () => {
  let reached, ended;
  const started = new Promise((resolve) => { reached = resolve; });
  const dropped = new Promise((resolve) => { ended = resolve; });
  await service({ reply: (res) => { res.once('close', ended); reached(); } }, async ({ post }) => {
    const stop = new AbortController();
    const pending = post('Cho cô ấy mặc áo dài trắng', stop.signal);
    // A reply that comes before the model is reached is a failure, not a wait.
    await Promise.race([started, pending.then(async (response) => { throw Error(await response.text()); })]);
    stop.abort();
    await assert.rejects(pending, { name: 'AbortError' });
    await dropped;
  });
});
