const {updateCatalog}=require('../apps/local-api/domain/catalog/prompt-store');
const common='object remnants, duplicate objects, ghost outlines, hard mask edges, color mismatch, patchy blur';
updateCatalog(c=>{
  const builtin=list=>list.find(item=>item.id==='builtin-inpaint-negative');
  const original=builtin(c.defaults.library), current=builtin(c.library);
  if(c.ui.inpaintNegativePrompt===original.text)c.ui.inpaintNegativePrompt=common;
  if(current?.text===original.text)current.text=common;
  original.text=common;
});
