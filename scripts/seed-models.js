'use strict';
const fs = require('node:fs');
const path = require('node:path');

// Only seed missing files. User-managed catalogs must survive upgrades.
/** @param {string} root */
function seedModels(root) {
  const defaults = path.join(__dirname, 'default-models');
  for (const name of fs.readdirSync(defaults, {recursive: true, encoding: 'utf8'})) {
    const source = path.join(defaults, name);
    if (!fs.statSync(source).isFile()) continue;
    const target = path.join(root, 'models', name);
    if (fs.existsSync(target) && fs.statSync(target).isFile()) continue;
    fs.mkdirSync(path.dirname(target), {recursive: true});
    try {
      fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    } catch (error) {
      if (!(error instanceof Error) || !('code' in error) || error.code !== 'EEXIST' || !fs.statSync(target).isFile()) throw error;
    }
  }
}
module.exports = seedModels;
if (require.main === module) seedModels(path.resolve(__dirname, '..'));
