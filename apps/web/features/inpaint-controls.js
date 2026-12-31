// Model capabilities and effective settings are shown before submitting a job.
let inpaintConfiguredModel = '';
let inpaintSettingsListeners = false;
function refreshInpaintSettingsSummary() {
  const hint = globalThis.AtelierApp.$('inpaintModelHint');
  const id = globalThis.AtelierApp.$('inpaintModelSelect')?.value;
  if (hint && id === 'big-lama') {
    hint.textContent = 'Xóa nhanh · Lấp vùng chọn từ các điểm ảnh xung quanh, một kết quả, không dùng prompt.';
    return;
  }
  if (hint && id === 'powerpaint-v2-1') {
    hint.textContent = 'Xóa nâng cao · BrushNet · ' + globalThis.AtelierApp.$('inpaintSteps').value + ' bước · guidance ' + globalThis.AtelierApp.$('inpaintGuidance').value;
    return;
  }
  if (hint) hint.textContent = `Thông số đang dùng: ${globalThis.AtelierApp.$('inpaintResolution').value}px · ${globalThis.AtelierApp.$('inpaintSteps').value} bước · strength ${globalThis.AtelierApp.$('inpaintStrength').value} · guidance ${globalThis.AtelierApp.$('inpaintGuidance').value}.`;
}
function inpaintControlValues(model, quality = 'balanced', presets = {}) {
  const profile = model.removalProfile || {}, flux = model.architecture === 'flux';
  const baseSteps = Number(profile.steps || 40);
  const preset = presets[quality] || {};
  return {
    count: Number(preset.count || (quality === 'fast' ? 1 : 2)),
    steps: Number(preset.steps || (quality === 'fast' ? Math.min(24, baseSteps) : quality === 'detail' ? Math.min(60, Math.max(45, baseSteps)) : baseSteps)),
    strength: Number(profile.strength ?? (flux ? 1 : 0.9)),
    guidance: Number(profile.guidance ?? (flux ? 30 : 6)),
    resolution: Number(preset.resolution || (quality === 'fast' ? Math.min(768, profile.nativeResolution || 1024) : profile.nativeResolution || 1024)),
    guidanceMax: flux ? 50 : 12,
    negative: profile.supportsNegativePrompt ?? !flux,
  };
}
function syncRemovalFillMode() {
  const fill = globalThis.AtelierApp.$('inpaintFillMode');
  if (!fill || fill.dataset.runningMode) return;
  const id = globalThis.AtelierApp.$('inpaintModelSelect')?.value;
  const dedicated = ['big-lama','powerpaint-v2-1'].includes(id);
  const preset = globalThis.AtelierApp.$('accessoryPreset');
  const garment = ['outfit','sleepwear','underwear','shirt','pants'].includes(
    preset?.selectedOptions?.[0]?.dataset.preset || preset?.value);
  const previous = fill.value;
  for (const option of fill.options || []) {
    const inactive = option.value !== 'background' &&
      (dedicated ? option.value !== 'restore_person' : option.value === 'restore_person');
    option.hidden = option.disabled = inactive;
  }
  if (dedicated) {
    if (!fill.dataset.dedicated && ['base_layer','reconstruct_body'].includes(previous))
      fill.dataset.preferredMode = previous;
    fill.dataset.dedicated = 'true';
    fill.disabled = false;
    if (!['background','restore_person'].includes(previous) && !fill.dataset.removalMode) fill.dataset.removalMode = 'restore_person';
    fill.value = fill.dataset.removalMode ||
      (previous === 'background' ? 'background' : 'restore_person');
    fill.dataset.removalMode = fill.value;
  } else if (fill.dataset.dedicated) {
    delete fill.dataset.dedicated;
    fill.disabled = !garment;
    fill.value = garment ? fill.dataset.preferredMode || 'background' : 'background';
  }
  window.ClothingPreview?.sync();
  if (previous !== fill.value) globalThis.AtelierApp?.showStudioResultInstructions?.();
}

function applyInpaintModelSettings(reset = false) {
  const model = (window.ATELIER_INPAINT_MODELS || []).find(item => item.id === globalThis.AtelierApp.$('inpaintModelSelect')?.value);
  syncRemovalFillMode();
  if (!model) return;
  window.RemovalReview?.refresh?.();
  const lama = model.id === 'big-lama';
  for (const id of ['inpaintSteps','inpaintGuidance','inpaintCount','inpaintStrength']) {
    const field = globalThis.AtelierApp.$(id);
    if (field) field.disabled = lama || (model.id === 'powerpaint-v2-1' && id === 'inpaintStrength');
  }
  const object = globalThis.AtelierApp.$('accessoryPreset');
  const kind = ['outfit','shirt','pants'].includes(object?.selectedOptions?.[0]?.dataset.preset||object?.value) ? 'garment' : 'object';
  const presets = window.ATELIER_PROMPTS?.runtimePresets?.inpaintQuality?.[kind] || {};
  const values = inpaintControlValues(model, globalThis.AtelierApp.$('inpaintQualityPreset')?.value || 'balanced', presets);
  if (lama) Object.assign(values, {count:1, strength:1, negative:false});
  globalThis.AtelierApp.$('inpaintGuidance').max = String(values.guidanceMax);
  globalThis.AtelierApp.$('inpaintSteps').max = '60';
  globalThis.AtelierApp.$('inpaintNegativePrompt').disabled = !values.negative;
  const saveNegative = globalThis.AtelierApp.$('saveInpaintNegativePrompt');
  if(saveNegative)saveNegative.disabled=!values.negative;
  const hint = globalThis.AtelierApp.$('inpaintNegativeHint');
  if (hint) hint.textContent = lama ? 'Big-LaMa chỉ dùng ảnh và vùng chọn.' : values.negative
    ? 'Nội dung này được ghép sau các điều cần tránh tự động trước khi bạn xác nhận.'
    : 'Model này không dùng negative prompt. Hãy mô tả rõ nền hoặc bề mặt cần phục hồi trong yêu cầu.';
  if (reset || inpaintConfiguredModel !== model.id) {
    for (const [field, value] of Object.entries({inpaintCount: values.count, inpaintSteps: values.steps,
      inpaintStrength: values.strength, inpaintGuidance: values.guidance, inpaintResolution: values.resolution})) {
      globalThis.AtelierApp.$(field).value = String(value);
    }
    inpaintConfiguredModel = model.id;
  }
  refreshInpaintSettingsSummary();
  if (!inpaintSettingsListeners) {
    for (const field of ['inpaintSteps','inpaintStrength','inpaintGuidance','inpaintResolution']) {
      globalThis.AtelierApp.$(field).addEventListener?.('input', refreshInpaintSettingsSummary);
    }
    inpaintSettingsListeners = true;
  }
}
