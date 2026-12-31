'use strict';
const path = require('node:path');
const metadata = require('../../../packages/storage/metadata');
const embedded = (value) => typeof value === 'string' && value.startsWith('data:');
function withoutImages(value) {
  if (Array.isArray(value)) return value.filter((item) => !embedded(item)).map(withoutImages);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, item]) => !embedded(item))
        .map(([key, item]) => [key, withoutImages(item)]),
    );
  return value;
}
function rows(directory) {
  return metadata.index(directory) || metadata.entries(directory).map((name) => ({ name }));
}
// Short copies of saved records for the lists. Finished records can hold megabytes of images.
// SQLite dates every write, so each version is read once.
function createSummaries(build) {
  const saved = new Map();
  function get(directory, row) {
    const file = path.join(directory, row.name),
      last = saved.get(file);
    if (row.updatedAt && last?.updatedAt === row.updatedAt && last.status === row.status) return last.value;
    const value = build(file);
    // Another write in the same millisecond would carry the same date, so wait until it has passed.
    if (value && Date.now() - Date.parse(row.updatedAt) > 1)
      saved.set(file, { updatedAt: row.updatedAt, status: row.status, value });
    return value;
  }
  // Reading a long history for the first time takes about a second. Do it in small steps after start-up.
  async function warm(directory, wanted) {
    for (const row of rows(directory).filter((row) => row.updatedAt && wanted(row.name))) {
      try {
        get(directory, row);
      } catch {
        // One unreadable record must not leave the others cold. The list deals with it.
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
  }
  return { get, warm };
}
module.exports = { createSummaries, rows, withoutImages };
