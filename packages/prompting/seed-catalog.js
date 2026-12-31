'use strict';
const fs = require('node:fs');
const path = require('node:path');

const DEFAULT = path.join(__dirname, 'default-catalog.json');

// Only fill in a missing catalog. Saved prompts must survive upgrades.
function seedCatalog(root) {
  const target = path.join(root, 'workspace', 'prompts.json');
  if (fs.existsSync(target)) return false;
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // The AI service reads this file too, so it must never see a partial copy.
  const partial = `${target}.${process.pid}.tmp`;
  try {
    fs.copyFileSync(DEFAULT, partial);
    fs.renameSync(partial, target);
  } finally {
    fs.rmSync(partial, { force: true });
  }
  return true;
}

module.exports = { seedCatalog, DEFAULT };
