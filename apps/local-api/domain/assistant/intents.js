'use strict';
const {clean,fold,find,has,strip}=require('./language');
const {kinds}=require('../../../../packages/prompting/assistant.json');
const MAX_STEPS=3;
const GARMENT='áo|quần|váy|chân váy|đầm|đồ|trang phục|bộ|giày|dép|túi|mũ|nón|kính|khăn|vest';
const BODY_PART='bàn tay|ngón tay|cánh tay|tay|bàn chân|ngón chân|chân|ngón';
const SKIN='mụn|tàn nhang|nốt ruồi|vết thâm|quầng thâm|sẹo|nếp nhăn|khuyết điểm';
const RESIDUE='vệt sót|vết sót|bóng sót|còn sót|sót lại|vệt xóa|(?:còn|dính) (?:\\p{L}+ )?vệt|(?:vệt|vết)(?: \\p{L}+){0,3} vừa xóa|(?:vừa|mới) xóa(?: \\p{L}+){0,3} (?:còn|lem|nhòe|bẩn|loang)|lem nhem|loang lổ';
const FILLER='(?:hãy|giúp|hộ|dùm|giùm|cho|mình|tôi|em|anh|chị|bạn|nhờ|ơi|lại|luôn|hết|tất cả|toàn bộ|các|những|mấy|vài|một|hai|ba|bốn|\\d+|tấm|bức|cái|chiếc)';
const TOOLS={
  outpaint:`mở rộng|nới|outpaint(?:ing)?|kéo (?:dài|rộng)|thêm (?:nền|khoảng trống|không gian)|tỉ lệ|tỷ lệ|\\d+ ?[:x×] ?\\d+|(?:khung|ảnh|hình|khổ)(?: hình| ảnh)? (?:dọc|ngang|vuông)|khung hình`,
  enhance:`làm nét|tăng nét|nét hơn|sắc nét|rõ nét|rõ hơn|làm rõ|(?:bị|hơi|quá) mờ|mờ quá|nhòe|vỡ (?:nét|hình|hạt)|(?:khử|giảm|lọc) (?:nhiễu|hạt|noise)|nhiễu hạt|phóng (?:to|lớn)|upscale|\\d ?x|gấp đôi|độ phân giải|làm mịn|mịn (?:da|màng|hơn)|da mịn|viền da|${SKIN}|${RESIDUE}`,
  makeup:'trang điểm|make ?up|son|tô môi|(?:đánh|phủ) (?:má|phấn)|má (?:hồng|đào)|phấn(?: mắt| má| phủ)?|kẻ (?:mắt|mày|lông mày|chân mày)|lông mày|chân mày|eyeliner|mascara|mắt khói|(?:chuốt|gắn|nối) mi',
  character:'cười|biểu cảm|liếc|ánh mắt|nhìn (?:sang|lên|xuống|về|thẳng|vào|qua|ra|trái|phải)|(?:quay|xoay|nghiêng|cúi) (?:đầu|mặt)|ngẩng(?: đầu| mặt| lên)?|ngước|buồn|vui(?: vẻ| hơn| tươi)?|nghiêm (?:túc|nghị)|ngạc nhiên|(?:tức )?giận(?: dữ)?',
  body:`tư thế|(?:đổi|chỉnh|sửa|thay)(?: \\p{L}+)? dáng|(?:dáng|kiểu) (?:đứng|ngồi)|(?:thành|sang) (?:đứng|ngồi|quỳ|nằm)|tạo dáng|cho(?: \\p{L}+){1,4} (?:đứng|ngồi|quỳ|nằm|nhảy|chạy|đi bộ)|(?:đứng|ngồi) (?:lên|xuống|dậy|thẳng)|khoanh tay|chống (?:hông|nạnh|tay)|(?:vẫy|giơ|bắt|nắm|khoác) tay|khoác vai|(?:\\p{L}+ )?nhau|(?:thừa|thiếu) ngón|(?:sửa|chỉnh|khôi phục)(?: \\p{L}+)? (?:${BODY_PART})|(?:${BODY_PART})(?: trái| phải)?(?: \\p{L}+)? (?:méo|hỏng|lỗi|thừa|thiếu|dị|biến dạng|gãy|sai)`,
  tryon:`mặc(?! định)|(?:thay|đổi)(?: \\p{L}+){0,2}? (?:${GARMENT})|thử đồ|phối đồ|đội|đeo|khoác(?! (?:vai|tay))`,
  inpaint:'xóa|gỡ|tẩy|loại bỏ|lược bỏ|bỏ|dọn|remove',
};
const LIBRARY_ITEM='(?:ảnh|hình|kết quả|album|thư viện|dữ liệu|lịch sử|phiên)';
const DELETE_LIBRARY=`(?:xóa|bỏ|dọn)(?: (?:hết|tất cả|toàn bộ|sạch|các|những|mấy|bớt|tấm|bức))* ${LIBRARY_ITEM}(?: (?:này|đó|kia|cũ|lỗi|hỏng|xấu|đã|bị|mẫu|trong thư viện|khỏi thư viện|ở thư viện)|(?= (?:đi|nhé|với))|$)|đặt lại dữ liệu`;
const BACKGROUND='(?:xóa|tách|đổi|thay|bỏ) (?:nền|phông|phông nền|hậu cảnh|background)';
const MANUAL='cắt cúp|cắt(?: bớt)? (?:ảnh|hình|khung|viền|cạnh|lấy)|crop|(?:xoay|lật) (?:ảnh|hình)|(?:thêm|chèn|viết) chữ|(?:tăng|giảm|chỉnh) (?:độ )?(?:sáng|tương phản|bão hòa)';
const SYSTEM='(?:đổi|sửa|thay|chỉnh) (?:cài đặt|prompt|lời nhắc|cấu hình)|(?:tải|cài|xóa|đổi) model|khởi động lại|tắt ứng dụng|đóng ứng dụng';
const JOB='tác vụ|lần chạy|lượt chạy|job|hàng đợi';
const JOB_TROUBLE='lỗi|fail(?:ed)?|hỏng|thất bại|dừng|treo|không (?:ra|chạy|xong|thành công|tạo được)|không(?: \\p{L}+){0,2} được';
const LIBRARY=`(?:tìm|kiếm|liệt kê|lọc|xem|mở)(?: ${FILLER})* (?:ảnh|hình|kết quả)(?! (?:rộng|to|lớn))`;
const CREATE=`(?:tạo|vẽ|sinh|dựng)(?: ${FILLER})* (?:ảnh|hình|tranh|poster)|tạo ảnh|ảnh mới|^(?:${FILLER} )*vẽ(?! (?:thêm|lại|lông|chân|mắt|viền|vào))`;
const VAGUE='(?:đẹp|ổn|xịn|hay|lung linh|bắt mắt|thu hút|ấn tượng|nghệ thuật|chuyên nghiệp|sang|long lanh|hoàn hảo)(?: \\p{L}+)? hơn|(?:cho )?(?:đẹp|lung linh|xịn|bắt mắt)|(?:chỉnh|sửa) (?:ảnh|hình)(?: này)?';
// What the user wants kept or avoided must not choose a tool.
const KEEP=/(?<!\p{L})(?:đừng|chớ|tránh|giữ|không (?:đổi|thay|cắt|xóa|sửa|trang điểm|động))(?!\p{L})[^,;.\n]*/gu;

function classify(text){
  const raw=clean(text),value=raw.replace(KEEP,' ').replace(/\s+/g,' ').trim();
  if((has(raw,JOB)&&has(raw,JOB_TROUBLE))||(has(raw,'vì sao|tại sao|sao')&&has(raw,JOB_TROUBLE)&&!has(raw,BODY_PART)))return {tool:'job_errors',at:0};
  if(has(value,DELETE_LIBRARY)||(has(value,TOOLS.inpaint)&&has(value,'thư viện|album')))return {tool:'unsupported',reason:'delete',at:0};
  if(has(value,SYSTEM))return {tool:'unsupported',reason:'system',at:0};
  if(has(value,LIBRARY))return {tool:'find_images',at:0};
  if(has(value,CREATE))return {tool:'chroma',at:0};
  if(has(value,BACKGROUND))return {tool:'unsupported',reason:'background',at:0};
  if(has(value,MANUAL))return {tool:'unsupported',reason:'manual',at:0};
  const skinFix=has(value,SKIN)||has(raw,RESIDUE);
  let best=null;
  for(const [tool,source] of Object.entries(TOOLS)){
    if(tool==='inpaint'&&skinFix)continue;
    const match=find(tool==='enhance'?raw.replace(/(?<!\p{L})giữ[^,;.\n]*/gu,' '):value,source);
    if(match&&(!best||match.index<best.at))best={tool,at:match.index};
  }
  if(best)return best;
  return has(value,VAGUE)?{tool:'choose',at:0}:null;
}

// Sequence words always separate steps. A comma or "và" separates them only
// when the next words start a different tool: "xóa ghế và bàn" stays whole.
const pattern=source=>[new RegExp(source,'iu'),new RegExp(fold(source),'iu')];
const SEQUENCE=pattern('\\s*(?:[;\\n]+|[.!?]+(?=\\s|$)|,?\\s*(?<!\\p{L})(?<!vừa )(?:rồi sau đó|rồi|rùi|sau đó|xong thì|xong|tiếp theo|kế đó|cuối cùng)(?!\\p{L})(?:\\s+(?:thì|mới|hãy))?)\\s*');
const SOFT=pattern('\\s*(?:,(?:\\s*mà(?!\\p{L}))?|(?<!\\p{L})và(?!\\p{L}))\\s*');
const WEAR=`^(?:${FILLER} )*(?:cho|thay|đổi|mặc|đeo|đội|khoác|thêm)`;
const WHOLE=new Set(['chroma','find_images','job_errors','unsupported']);
function split(text){
  const parts=[];
  const typed=String(text).normalize('NFC'),plain=fold(typed)===typed?1:0;
  for(const sentence of typed.split(SEQUENCE[plain]).map(s=>s.trim()).filter(Boolean)){
    const found=classify(sentence),previous=parts.at(-1);
    // A sentence that only describes ("Ánh sáng ấm.") belongs to the one before.
    if(!found&&previous&&['chroma','tryon','makeup'].includes(previous.tool)){previous.text+='. '+sentence;continue;}
    if(found&&WHOLE.has(found.tool)){parts.push({text:sentence,...found});continue;}
    let open=null;
    for(const piece of sentence.split(SOFT[plain]).filter(Boolean)){
      const next=classify(piece),starts=next&&(next.tool!=='inpaint'||removalTarget(clean(piece)))&&(next.tool!=='tryon'||has(clean(piece),open?.tool==='inpaint'?'^(?:cho|thay|đổi|mặc)':WEAR));
      if(open&&(!starts||!open.tool||open.tool===next.tool||WHOLE.has(next.tool))){
        const at=sentence.indexOf(piece,open.end);
        open.end=at+piece.length;open.text=sentence.slice(open.start,open.end);
        const whole=classify(open.text);if(whole)Object.assign(open,whole);
      }else{
        const start=sentence.indexOf(piece,open?open.end:0);
        open={text:piece,start,end:start+piece.length,...(next||{})};parts.push(open);
      }
    }
  }
  return {parts:parts.slice(0,MAX_STEPS).map(({text,tool=null,reason})=>({text,tool,...(reason?{reason}:{})})),dropped:parts.slice(MAX_STEPS).map(p=>p.text)};
}

const first=(text,pairs)=>pairs.map(([value,source])=>({value,at:find(text,source)?.index??-1})).filter(x=>x.at>=0).sort((a,b)=>a.at-b.at)[0]?.value;
const side=text=>has(text,'(?:bên|phía|tay) (?:tay )?trái')?'left':has(text,'(?:bên|phía|tay) (?:tay )?phải')?'right':'all';
function ratio(text){
  const match=/(\d+) ?[:x×] ?(\d+)/u.exec(text);
  if(match){const a=Number(match[1]),b=Number(match[2]);return a>0&&b>0&&a<=32&&b<=32&&a/b<=3&&b/a<=3?`${a}:${b}`:'';}
  return has(text,'vuông')?'1:1':has(text,'dọc|story|stories|tiktok|reels?|shorts?')?'9:16':has(text,'ngang|youtube|banner|ảnh bìa')?'16:9':'';
}
// The object to remove, in the user's words, without the command and the side.
function removalTarget(text){
  let target=text.slice((find(text,TOOLS.inpaint)?.index??0)).replace(/^\S+( bỏ)? ?/u,'');
  target=target.replace(/(,| và) (?:xóa|gỡ|tẩy|bỏ|dọn) /gu,'$1 ');
  target=strip(target,'bên (?:tay )?(?:trái|phải)|phía (?:trái|phải)|(?:ra )?khỏi (?:ảnh|hình)|trong (?:ảnh|hình)');
  target=target.replace(new RegExp(`^(?:${FILLER} )+`,'u'),'').replace(/(?: (?:đi|nhé|nha|với|nào|ạ|luôn|giúp|hộ|dùm|mình|tôi|em|cho))+$/u,'').replace(/[.!?,]+$/,'').trim();
  return /^(?:nốt|nó|đi|luôn|với)(?: |$)/u.test(target)?'':target.slice(0,120);
}
// What Studio looks for after a removal. The image model often paints a similar
// object in the gap (a motorboat for a sailboat), so the general name goes along.
function leftovers(search){
  const names=search.toLowerCase().split(/\s*(?:,|\band\b)\s*/).filter(Boolean),found=new Set(names);
  for(const name of names){
    const noun=name.split(' ').at(-1),singular=noun.replace(/(?<=[^s])s$/,'');
    for(const [kind,members] of Object.entries(kinds))if([noun,singular].some(word=>word===kind||members.split(' ').includes(word)))found.add(kind);
  }
  return [...found].join(', ').slice(0,160);
}
const BUILD={
  inpaint(text,english){
    const search=english.replace(/^(?:please )?(?:remove|erase|delete)\s+/i,'').replace(/\s+(?:on|at|to) the (?:left|right)(?: side)?$/i,'').replace(/^(?:the|a|an|some)\s+/i,'').slice(0,60).trim();
    return {target:removalTarget(text),search,check:leftovers(search),side:side(text)};
  },
  outpaint(text,english){
    const shape=ratio(text);
    const direction=shape?'':has(text,'bốn phía|4 phía|các phía|xung quanh|đều')?'even':has(text,'phải')?'right':has(text,'trái')?'left':has(text,'trên|lên')?'top':has(text,'dưới|xuống')?'bottom':'even';
    return {ratio:shape,direction,prompt:english.slice(0,600)};
  },
  chroma(text,english){
    const count=/(?<!\p{N})(\d)(?= (?:tấm|bức|ảnh|hình|phương án|kiểu))/u.exec(text)?.[1]||first(text,[[2,'hai (?:tấm|bức|ảnh|hình)'],[3,'ba (?:tấm|bức|ảnh|hình)'],[4,'bốn (?:tấm|bức|ảnh|hình)']]);
    return {prompt:english.slice(0,1200),aspect:ratio(text),count:count?(Number(count)<=2?Number(count):4):null};
  },
  tryon(text,english){
    const category=first(text,[['overall','áo dài|áo tắm|váy|đầm|bộ|đồ|trang phục|đồng phục'],['upper_body','áo(?! (?:dài|tắm)(?!\\p{L}))'],['lower_body','quần|chân váy'],['glasses','kính'],['hat','mũ|nón'],['jewelry','trang sức|dây chuyền|vòng|nhẫn|bông tai|khuyên tai|đồng hồ'],['bag','túi|ba ?lô'],['shoes','giày|dép|guốc|bốt']])||'overall';
    return {category,prompt:english.slice(0,600)};
  },
  enhance(text){
    const method=has(text,RESIDUE)?'removal-residue':has(text,'phóng (?:to|lớn)|upscale|\\d ?x|gấp đôi|độ phân giải')?'ai2x':has(text,'sẹo')?'skin-ai':has(text,SKIN)?'skin-heal':has(text,'viền da')?'skin-edge':has(text,'mịn')?'skin-smooth':'light';
    const level=has(text,'nhẹ|một chút|chút|ít|vừa phải')?'light':has(text,'mạnh|nhiều|tối đa|thật (?:nét|rõ)|hết cỡ')?'strong':'balanced';
    return {method,level};
  },
  makeup:(text,english,original)=>({description:original}),
  character:(text,english,original)=>({description:original}),
  body(text,english,original){
    const pair=first(text,[['handshake','bắt tay'],['look_each_other','nhìn nhau'],['handover','trao|đưa cho nhau|tặng']]);
    if(pair||has(text,'nhau|khoác vai|hai người|nhóm'))return {change:'interaction',pose:pair||''};
    const broken=has(text,`(?:sửa|chỉnh|khôi phục|méo|hỏng|lỗi|thừa|thiếu|dị|biến dạng|gãy|sai)`);
    const kind=broken&&first(text,[['hand','bàn tay|ngón tay|ngón'],['foot','bàn chân|ngón chân'],['arm','cánh tay|tay(?! (?:trái|phải))'],['leg','chân(?<!bàn chân)(?<!ngón chân)']]);
    if(!kind)return {change:'pose',description:original};
    const where=has(text,'trái')?'left':has(text,'phải')?'right':'';
    return {change:'anatomy',part:where?`${where}_${kind}`:'',kind,intent:has(text,'thiếu|mất|khôi phục')?'restore':'repair'};
  },
  find_images(text){
    const filter=first(text,[['pending-review','(?:chưa|chờ) duyệt'],['approved','(?:đã|được) duyệt'],['favorite','(?:yêu )?thích|đánh dấu sao'],['needs-work','cần sửa|sửa lại'],['rejected','(?:bị|đã) loại|từ chối'],['recent','gần đây|mới nhất|vừa rồi|hôm nay'],['reference','tham chiếu'],['result','kết quả']])||'all';
    const query=strip(strip(text.replace(/[?!.,]/g,' '),`(?:chưa|chờ|đã|được) duyệt|(?:yêu )?thích|cần sửa(?: lại)?|sửa lại|(?:bị|đã) loại|từ chối|gần đây|mới nhất|vừa rồi|hôm nay|tham chiếu|kết quả|trong thư viện|ở thư viện`),`tìm|kiếm|liệt kê|lọc|xem|mở|ảnh|hình|nào|có|đâu|ở|với|đi|nhé|ạ|${FILLER}`);
    return {filter,query:query.slice(0,80)};
  },
  job_errors:()=>({}),
};
// Tools whose form takes an English description written by the model.
function needsEnglish(tool,text){
  if(['tryon','chroma','inpaint'].includes(tool))return true;
  return tool==='outpaint'&&has(clean(text),'(?:có|vẽ|với|là|nối tiếp|kéo dài) (?!(?:một|ít|chút|khung|ảnh|hình|khoảng)(?!\\p{L}))\\p{L}+(?: \\p{L}+)*');
}
// The words the model should translate, without the command, count and frame.
function subject(tool,text){
  // Where the object stands would only invite the model to guess a place.
  if(tool==='inpaint')return removalTarget(clean(text)).replace(/(?: đang)?(?: đứng| ngồi| nằm)? (?:ở|trên|dưới|trong|phía|cạnh|gần|đằng|sau|trước) .*$/u,'')||text;
  if(tool!=='chroma')return text;
  const value=strip(strip(clean(text),`(?:tạo|vẽ|sinh|dựng)(?: ${FILLER})*(?: (?:ảnh|hình|tranh|poster))?(?: mới)?`),'(?:khung|ảnh|hình|khổ)(?: hình| ảnh)? (?:dọc|ngang|vuông)|(?:tỉ|tỷ) lệ|\\d+ ?[:x×] ?\\d+').replace(/^[\s,.:;-]+|[\s,.:;-]+$/g,'');
  return value||text;
}
function build(tool,text,english=''){
  return {tool,text,args:BUILD[tool](clean(text),english,text)};
}
module.exports={MAX_STEPS,TOOL_NAMES:Object.keys(BUILD),classify,split,build,needsEnglish,subject};
