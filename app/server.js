'use strict';
// Stable entry point for installed shortcuts and existing launchers.
require('../scripts/seed-models')(require('node:path').resolve(__dirname, '..'));
module.exports = require('../apps/local-api/application');
