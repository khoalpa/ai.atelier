'use strict';
const fs = require('node:fs');
const { randomUUID } = require('node:crypto');
// Windows refuses to replace a file while any process has it open, even for reading.
// The AI service reads some files saved here, so wait for it, about a second in all.
const WAITS = [10, 20, 50, 100, 200, 300, 300];
const busy = (error) => ['EPERM', 'EACCES', 'EBUSY'].includes(error.code);
// For stores whose read-change-write must not be interleaved in this process.
function replaceFileSync(from, to) {
  for (const wait of WAITS)
    try {
      return fs.renameSync(from, to);
    } catch (error) {
      if (!busy(error)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, wait);
    }
  fs.renameSync(from, to);
}
async function replaceFile(from, to) {
  for (const wait of WAITS)
    try {
      return await fs.promises.rename(from, to);
    } catch (error) {
      if (!busy(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  await fs.promises.rename(from, to);
}
// Replaces the whole file at once, so that the AI service never reads part of it.
function saveFileSync(file, text) {
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, text, { encoding: 'utf8', flag: 'wx' });
    replaceFileSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
module.exports = { replaceFileSync, replaceFile, saveFileSync };
