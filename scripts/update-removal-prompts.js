const {updateCatalog}=require('../apps/local-api/domain/catalog/prompt-store');

const targets={
  outfit:'outfit, including all selected garments, collars, sleeves, waistbands and hems',
  shirt:'shirt, including its collar, sleeves, cuffs, placket and hem',
  pants:'pants, including the waistband, fly, pockets and both leg openings',
  glasses:'eyewear, including frames, lenses, temples, nose pads and lens reflections',
  hat:'hat, including its crown, brim, band and chin strap',
  jewelry:'jewelry, including chains, pendants, clasps, settings and dangling pieces',
  bag:'bag, including handles, straps, buckles and attached hardware',
  shoes:'footwear, including laces, straps, soles and heels',
  outer_top:'outer top, including its sleeves, closures and hem, leaving visible inner layers intact',
  inner_top:'inner top, including its neckline, straps and edges, leaving the outer garment intact',
  bra:'bra, including its cups, straps, band and fasteners',
  jacket:'jacket, including lapels, sleeves, zipper and cuffs',
  blazer:'blazer, including lapels, shoulder panels, buttons and sleeves',
  button_up_shirt:'button-up shirt, including collar, button placket, cuffs and shirttails',
  tshirt:'T-shirt, including the neckband, sleeves, printed design and hem',
  polo:'polo shirt, including the ribbed collar, short placket and sleeve bands',
  sweater:'sweater, including knitted sleeves, ribbed cuffs and hem',
  hoodie:'hoodie, including the hood, drawstrings, front pocket and cuffs',
  vest:'vest, including armhole trim, front panels and fasteners',
  tank_top:'tank top, including shoulder bands, armhole binding and hem',
  camisole:'camisole, including thin straps, neckline trim and hem',
  crop_top:'crop top, including its neckline, sleeves and cropped hem',
  trousers:'trousers, including the waistband, pleats, creases and cuffs',
  formal_pants:'dress pants, including belt loops, pressed creases and tailored hems',
  jeans:'jeans, including denim seams, rivets, belt loops and cuffs',
  shorts:'shorts, including the waistband, pockets and leg hems',
  capri:'capri pants, including their waistband and cropped cuffs',
  wide_pants:'wide-leg pants, including the waistband, draped folds and wide hems',
  leggings:'leggings, including the stretch waistband, panel seams and ankle bands',
  joggers:'joggers, including drawcords, side pockets and gathered cuffs',
  cargo_pants:'cargo pants, including flap pockets, utility straps and ankle tabs',
  sweatpants:'sweatpants, including the elastic waist, drawstring and soft cuffs',
  underpants:'underpants, including the waistband, elastic trim and seams',
  skirt:'skirt, including the waistband, fabric panels and hem',
  mini_skirt:'miniskirt, including its waistband and short hem',
  midi_skirt:'midi skirt, including the waistband, folds and mid-calf hem',
  maxi_skirt:'maxi skirt, including long draped panels and the ankle-length hem',
  a_line_skirt:'A-line skirt, including the fitted waist, flared panels and hem',
  pleated_skirt:'pleated skirt, including the waistband, pleats and folded hem',
  pencil_skirt:'pencil skirt, including darts, fitted panels and vent',
  skort:'skort, including the skirt overlay and attached shorts',
  dress:'dress, including the bodice, sleeves, waist seams and skirt',
  mini_dress:'mini dress, including the bodice, straps and short skirt',
  maxi_dress:'maxi dress, including the bodice, flowing skirt and full-length hem',
  evening_gown:'evening gown, including embellishments, draping and train',
  slip_dress:'slip dress, including narrow straps, neckline trim and skirt',
  accessory:'accessory, including its clips, ties, fasteners and attached parts',
  custom:'object, including its edges and attached parts',
  mannequin:'mannequin, including its visible joints, support pole and stand, preserving the displayed garments'
};

const modes={
  background:['Phục hồi nền','Extend the surrounding scene through the cleared area. Align contours and perspective lines, preserve depth and occlusion, and match neighboring texture scale, focus, grain and shadow softness.'],
  base_layer:['Tiếp tục bề mặt / lớp nền','Continue the visible underlying material across the gap. Follow its curvature and align grain, patterns, seams and folds with the adjoining edges. Match local color, texture and shading.'],
  reconstruct_body:['Tái tạo vùng người','Restore the obscured part of the person using adjacent visible features as reference. Follow existing anatomical contours and proportions. Continue clothing where present and match visible skin or hair in tone, texture and shading.']
};

const preserved=[];
updateCatalog(c=>{
  function replace(current,defaults,key,prompt,id){
    if(current.prompt===defaults[key]) current.prompt=prompt;
    else if(current.prompt!==prompt) preserved.push(id);
    defaults[key]=prompt;
  }
  for(const [id,target] of Object.entries(targets)){
    replace(c.presets[id],c.defaults.presets,id,
      'Remove the selected '+target+'. Clear only its shadows and reflections within the mask.',id);
  }
  for(const [id,[label,prompt]] of Object.entries(modes)){
    const current=c.processingModes[id], defaults=c.defaults.processingModes[id];
    if(current.label===defaults.label) current.label=label;
    defaults.label=label;
    replace(current,defaults,'prompt',prompt,id);
  }
});
console.log('Preserved overrides:',preserved);
