'use strict';
// Rebuild the catalog shipped with the source from this machine's catalog.
// Personal libraries and customized prompts stay here; factory text is shipped.
const fs = require('node:fs');
const { readCatalog, validate } = require('../apps/local-api/domain/catalog/prompt-store');
const { DEFAULT } = require('../packages/prompting/seed-catalog');

function neutral(source) {
  const catalog = structuredClone(source);
  // An empty group lets each library start from its own built-in defaults.
  catalog.personalLibraries = {};
  for (const key of ['userDefaults', 'migrations', 'legacyLibrary']) delete catalog[key];
  catalog.library = structuredClone(catalog.defaults.library);
  for (const [id, prompt] of Object.entries(catalog.defaults.presets))
    if (catalog.presets[id]) catalog.presets[id].prompt = prompt;
  for (const [id, mode] of Object.entries(catalog.defaults.processingModes))
    if (catalog.processingModes[id]) Object.assign(catalog.processingModes[id], structuredClone(mode));
  const parts = catalog.featurePresets['anatomy.parts.defaults'];
  if (parts) catalog.featurePresets['anatomy.parts'] = structuredClone(parts);
  return validate(catalog);
}

if (require.main === module) {
  fs.writeFileSync(DEFAULT, JSON.stringify(neutral(readCatalog()), null, 2) + '\n');
  console.log('Updated', DEFAULT);
}
module.exports = neutral;
