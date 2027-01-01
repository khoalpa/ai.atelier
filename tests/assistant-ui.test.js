'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const test = require('node:test');
const read = (file) => fs.readFileSync(file, 'utf8');
const source = read('apps/web/features/assistant.js');
const html = read('app/public/index.html');
const manifest = JSON.parse(read('apps/web/manifest.json'));
const { TOOL_NAMES } = require('../apps/local-api/domain/assistant/intents');

test('the panel is on the page, closed, and its button says what it controls', () => {
  assert.match(html, /<aside id="assistantPanel"[^>]* hidden /);
  assert.match(html, /id="assistantToggle"[^>]*aria-expanded="false" aria-controls="assistantPanel"/);
  assert.match(html, /id="assistantLog"[^>]*role="log" aria-live="polite"/);
  assert.match(html, /<label for="assistantInput">/);
  assert(html.includes('/styles/assistant.css') && html.includes('/assistant.js'));
  // It waits for an event that app.js sends, so it has to load first.
  assert(manifest.browserScripts.indexOf('assistant.js') < manifest.browserScripts.indexOf('app.js'));
});

test('every Studio step the planner can return has a form to fill', () => {
  for (const tool of TOOL_NAMES.filter((name) => !['find_images', 'job_errors'].includes(name)))
    assert.match(source, new RegExp(`\\n    ${tool}[:(]`), tool);
});

test('every control the assistant fills exists in Studio', () => {
  const pages = html + fs.readdirSync('apps/web/features').filter((name) => name !== 'assistant.js').map((name) => read('apps/web/features/' + name)).join('\n');
  const ids = new Set([...source.matchAll(/field\('[^']*','(\w+)'/g), ...source.matchAll(/\$\('(\w+)'\)/g)].map((match) => match[1]));
  assert(ids.size > 20);
  for (const id of ids) assert(pages.includes(`id="${id}"`) || pages.includes(`id='${id}'`) || pages.includes(`.id='${id}'`), id);
});

test('the assistant fills forms only: it starts no job and changes no data', () => {
  const calls = [...source.matchAll(/(?:fetch|read)\('([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(calls)].sort(), ['/api/assistant/plan', '/api/jobs', '/api/library-assets?']);
  assert.equal((source.match(/method:'/g) || []).length, 1, 'the plan request is the only one that sends data');
  assert.doesNotMatch(source, /PromptConfirmation|startStudio|runStudio|primaryAction|DELETE/);
  assert.match(source, /Đã điền thiết lập\. Chưa tạo ảnh\./);
});

test('the conversation is not stored, and text is never read as HTML', () => {
  const stored = [...source.matchAll(/(?:localStorage|sessionStorage)\.\w+\('([^']+)'/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(stored)], ['assistantOpen']);
  assert.doesNotMatch(source, /indexedDB|innerHTML|insertAdjacentHTML|outerHTML/);
});

test('a changed picture or setting needs a second look before filling', () => {
  assert.match(source, /card\.image!==currentImage\(\)/);
  assert.match(source, /card\.seen!==snapshot\(/);
  assert.match(source, /if\(jobRunning\(\)\)return draw/);
});

test('a step says when its result is chosen, and a waiting step names the button to press', () => {
  const results = fs.readFileSync('apps/web/core/results.js', 'utf8');
  const waiting = /Chờ kết quả của bước trước[^']*“([^”]+)”/.exec(source);
  assert(waiting && results.includes(waiting[1]), 'the button must exist in the results screen');
  // The finished text has to come before the "not made yet" text is considered.
  assert(source.indexOf("'Đã chọn kết quả.'") > 0 && source.indexOf("'Đã chọn kết quả.'") < source.indexOf('Chưa tạo ảnh.'));
});

test('a removal tells Studio what must not be left, for that removal only', () => {
  assert.match(source, /'inpaintObjectLabel',args\.check/);
  assert.match(source, /\$\('accessoryPreset'\)\.addEventListener\('change'/);
});

test('a failed reading is never reported with the previous result', () => {
  assert.match(source, /summary\.textContent='';reader\.click\(\)/);
  assert.match(source, /const ok=summary\.textContent;/);
});

test('every button named in the next-step hints is a real Studio button', () => {
  const hints = source.slice(source.indexOf('const NEXT={'), source.indexOf('const SKIPPED={'));
  const named = [...hints.matchAll(/“([^”]+)”/g)].map((match) => match[1]);
  assert.deepEqual(named, ['Tìm đối tượng', 'Áp dụng vùng đã chọn'], 'removal needs both presses, in this order');
  for (const name of named) assert(html.includes(`>${name}</button>`), name);
});

test('searching by name is reachable in Basic mode', () => {
  assert.match(read('apps/web/features/removal-tools.js'), /panel\.classList\.remove\('expert-only'\)/);
});
