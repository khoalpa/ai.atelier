'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const window={addEventListener(){}};
vm.runInNewContext(fs.readFileSync('apps/web/features/removal-tools.js','utf8'),{window});
const {parse}=window.RemovalTools;
for(const [input,expected,side] of [
  ['Xóa chiếc túi xách màu đỏ bên trái','red handbag','left'],
  ['Xóa tất cả chai nước trên bàn','water bottle','all'],
  ['kính và dây đeo','glasses, strap','all'],
  ['power line, car','power line, car','all'],
  ['bàn tay bên phải','hand','right']
]){
  const result=parse(input);
  assert.equal(result.text,expected);
  assert.equal(result.side,side);
}
console.log('OK: Vietnamese removal queries and detector class passthrough.');
