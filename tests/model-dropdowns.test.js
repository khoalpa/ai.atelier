const test = require('node:test');
const assert = require('node:assert/strict');
const {renderHtml} = require('../scripts/render-html');
const html = renderHtml('apps/web/index.html', 'apps/web');

function options(id) {
  const body = html.match(new RegExp('<select id="' + id + '"[^>]*>(.*?)</select>', 's'))[1];
  const entries = [...body.matchAll(/<option value="([^"]+)"[^>]*>([^<]+)<\/option>/g)];
  const values = new Map(entries.map(([, value, label]) => [value, label]));
  assert.ok(values.size > 0, id);
  assert.equal(values.size, entries.length, id);
  return values;
}

for (const field of ['Kind', 'Architecture', 'TextEncoder']) {
  test('Model dropdowns agree on ' + field, () => {
    const local = options('model' + field);
    assert.deepEqual([...options('urlModel' + field)], [...local]);
    if (field === 'TextEncoder') return;
    const inventory = options('modelInventory' + field);
    for (const [value, label] of local) {
      if (value !== 'auto') assert.equal(inventory.get(value), label, value);
    }
  });
}
