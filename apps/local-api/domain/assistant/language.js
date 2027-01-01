'use strict';
// Vietnamese matching for the creative assistant. Tone marks carry meaning
// ("son"/"sơn", "đứng"/"đừng"), so they are ignored only when the whole
// sentence was typed without any.
const TONED={á:'óa',à:'òa',ả:'ỏa',ã:'õa',ạ:'ọa',é:'óe',è:'òe',ẻ:'ỏe',ẽ:'õe',ẹ:'ọe'};
const Y={ý:'úy',ỳ:'ùy',ỷ:'ủy',ỹ:'ũy',ỵ:'ụy'};
const clean=text=>String(text).normalize('NFC').toLowerCase().replace(/\s+/g,' ').trim()
  .replace(/o([áàảãạéèẻẽẹ])(?!\p{L})/gu,(_,v)=>TONED[v]).replace(/(?<!q)u([ýỳỷỹỵ])(?!\p{L})/gu,(_,v)=>Y[v]);
const fold=text=>text.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/đ/g,'d');
const compiled=new Map();
function word(source,toned){
  const key=(toned?'1':'0')+source;
  if(!compiled.has(key))compiled.set(key,new RegExp(`(?<![\\p{L}\\p{N}])(?:${toned?source:fold(source)})(?![\\p{L}\\p{N}])`,'u'));
  return compiled.get(key);
}
// Expects text from clean(). Returns the match, or null.
const find=(text,source)=>word(source,fold(text)!==text).exec(text);
const has=(text,source)=>Boolean(find(text,source));
function strip(text,source){
  const pattern=word(source,fold(text)!==text);
  return text.replace(new RegExp(pattern.source,'gu'),' ').replace(/\s+/g,' ').trim();
}
module.exports={clean,fold,find,has,strip};
