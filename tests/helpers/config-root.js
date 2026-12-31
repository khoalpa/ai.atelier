'use strict';
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const project = path.resolve(__dirname, '../..');

// A temporary installation built only from repository files, so the result does
// not depend on the models and settings saved on this machine.
module.exports = function createConfigRoot(prefix) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  require('../../scripts/seed-models')(root);
  require('../../packages/prompting/seed-catalog').seedCatalog(root);
  fs.mkdirSync(path.join(root, 'themes'));
  for (const name of ['tokens.json', 'project.json'])
    fs.copyFileSync(path.join(project, 'themes', name), path.join(root, 'themes', name));
  // The installer writes this file; it is never part of a checkout.
  const config = {
    inpaintModel: 'models/controlnet/qwen-image-inpainting',
    chromaModel: 'models/flux/chroma1-hd',
    modelAppliedPaths: { inpaintModel: 'models/controlnet/qwen-image-inpainting' },
    featureModels: { inpainting: 'qwen-image-controlnet-inpainting' },
    modelRestartRequired: false,
  };
  fs.writeFileSync(path.join(root, 'workspace', 'config.json'), JSON.stringify(config, null, 2) + '\n');
  return root;
};
