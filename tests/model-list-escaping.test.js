'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');

test('model metadata from outside sources is shown as text', async (t) => {
  const nodes = {},
    hostile = '"><img src=x onerror=alert(1)>';
  const saved = { fetch: global.fetch, document: global.document, window: global.window };
  t.after(() => Object.assign(global, saved));
  global.window = {};
  global.document = { querySelectorAll: () => [] };
  const model = {
    id: hostile,
    name: hostile,
    kind: hostile,
    resolvedPath: hostile,
    path: hostile,
    runtimeReason: hostile,
    reasons: [],
    sizeBytes: 1,
  };
  global.fetch = async () => ({
    ok: true,
    json: async () => ({ ok: true, models: [model], quarantine: [model] }),
  });
  const escapes = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  const { bindings } = require('../apps/web/core/models')({
    $: (id) => (nodes[id] ??= {}),
    escapeHtml: (value) => String(value ?? '').replace(/[&<>"']/g, (char) => escapes[char]),
  });
  // The first renderer; later ones replace its output with the filtered list.
  await bindings.loadModels();
  for (const id of ['modelList', 'quarantineList']) {
    assert(nodes[id].innerHTML.includes('&lt;img'), id);
    assert(!nodes[id].innerHTML.includes('<img'), id);
  }
});
