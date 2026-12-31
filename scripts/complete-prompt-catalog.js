'use strict';
const {updateCatalog}=require('../apps/local-api/domain/catalog/prompt-store');

const seeds=require('../packages/prompting/catalog-seeds.json');

function complete(c){
  const {contentSafety}=require('../packages/prompting/runtime-defaults.json');
  c.contentSafety={...contentSafety,...c.contentSafety};
  const exclusions=c.contentSafety.exclusions;
  const protect=value=>{
    const suffix=' '+exclusions+'.';
    if(value.endsWith(suffix))value=value.slice(0,-suffix.length);
    if(value.includes(exclusions))return value;
    return value.trimEnd().replace(/[.,]$/,'')+','+suffix;
  };
  const fill=(object,key,value)=>{if(!object[key]?.trim())object[key]=value;};
  fill(c.ui,'outpaintPrompt',protect(seeds.outpaintPrompt));
  fill(c.ui,'outpaintNegative',seeds.outpaintNegative);
  fill(c.ui,'tryonDescription',seeds.tryonDescription);
  fill(c.ui,'tryonDescriptionNegative',seeds.tryonDescriptionNegative);
  fill(c.featurePresets['newImage.framing'],'as-described','{prompt}');
  c.uiSamples??={};
  fill(c.uiSamples,'garmentDescription',seeds.garmentDescription);
  fill(c.uiSamples,'characterDescription',seeds.characterDescription);
  fill(c.uiSamples,'anatomyPrompt',seeds.anatomyPrompt);
  fill(c.uiSamples,'makeupDescription',seeds.makeupDescription);

  const restore=protect(seeds.reconstructBody);
  const mode=c.processingModes.reconstruct_body;
  const original=mode.prompt;
  mode.prompt=/naked|no clothes|genitals/i.test(original)?restore:protect(original);
  if(c.userDefaults?.processingModes?.reconstruct_body===original)c.userDefaults.processingModes.reconstruct_body=mode.prompt;
  c.defaults.processingModes.reconstruct_body.prompt=protect(c.defaults.processingModes.reconstruct_body.prompt);
  if(/genitals/i.test(c.defaults.presets.sleepwear??''))c.defaults.presets.sleepwear=protect(seeds.sleepwear);
  for(const key of ['outfitDescription','character.scene','anatomy.correction','idm.person'])c.templates[key]=protect(c.templates[key]);
  for(const key of ['quickIdea2','quickIdea3'])c.ui[key]=protect(c.ui[key]);
  for(const items of [c.library,c.defaults.library]){
    for(const item of items){
      if(['builtin-new-image','builtin-inpaint-body','builtin-inpaint-clothing'].includes(item.id))item.text=protect(item.text);
    }
  }
  for(const id of ['outfit','bra','underpants','inner_top','camisole','slip_dress']){
    const preset=c.presets[id];
    if(!preset?.prompt)continue;
    if(c.userDefaults?.presets?.[id]===preset.prompt)c.userDefaults.presets[id]=protect(preset.prompt);
    preset.prompt=protect(preset.prompt);
    c.defaults.presets[id]=protect(c.defaults.presets[id]);
  }
}
if(require.main===module)updateCatalog(complete);
module.exports=complete;
