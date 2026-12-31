const store = require('../apps/local-api/domain/catalog/prompt-store');
const changes = require('./prompt-v3-reviewed.json');

function applyReview(catalog) {
  const q = catalog.promptQuality;
  if (q.revision !== 3) throw Error('Expected V3 presets');
  if (q.reviewedVariants) return;
  const presets = catalog.featurePresets['promptBuilder.presets'];
  q.reviewedVariants = {};
  for (const [name, patch] of Object.entries(changes)) {
    q.reviewedVariants[name] = {defaults:structuredClone(presets[name]), patch:structuredClone(patch)};
  }
}
if (require.main === module && !store.readCatalog().promptQuality.reviewedVariants) store.updateCatalog(applyReview);
module.exports = applyReview;
