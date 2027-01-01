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

test('a failed reading is never reported with the previous result', () => {
  assert.match(source, /summary\.textContent='';reader\.click\(\)/);
  assert.match(source, /const ok=summary\.textContent;/);
});

test('searching by name is reachable in Basic mode', () => {
  assert.match(read('apps/web/features/removal-tools.js'), /panel\.classList\.remove\('expert-only'\)/);
});
