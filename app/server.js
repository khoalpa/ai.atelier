'use strict';
// Stable entry point for installed shortcuts and existing launchers.
const root = require('node:path').resolve(__dirname, '..');
require('../scripts/seed-models')(root);
require('../packages/prompting/seed-catalog').seedCatalog(root);
module.exports = require('../apps/local-api/application');
