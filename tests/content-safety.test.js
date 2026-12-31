const assert=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),vm=require('node:vm');
const {createStore}=require('../apps/local-api/repositories/json-config-store');
const defaults=require('../packages/prompting/runtime-defaults.json');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'atelier-safety-'));
async function run(){
  const file=path.join(root,'prompts.json'),store=createStore(root,file);
  const catalog=structuredClone(require('../workspace/prompts.json'));
  catalog.contentSafety={...defaults.contentSafety};
  const old=catalog.contentSafety.exclusions;
  catalog.templates['idm.person']='Person wearing {description}, '+old+'.';
  catalog.templates['character.scene']='{subjects}{actions}. {details} Custom ending.';
  catalog.library.push({...catalog.library[0],id:'user-example',builtin:false,isDefault:false,text:'Private, '+old+'.'});
  fs.writeFileSync(file,JSON.stringify(catalog));
  const window={ATELIER_PROMPTS:catalog,ATELIER_RUNTIME_PROMPTS:defaults,addEventListener(){}};
  const group={value:'',add(){}},choice={add(option){this.value??=option.value;},replaceChildren(){delete this.value;}};
  const save={},cancel={},input={value:''},textarea={focus(){}},status={};
  const panel={style:{},querySelectorAll:q=>q==='select'?[group,choice]:[save,cancel],
    querySelector:q=>({'input':input,'textarea':textarea,'[role=status]':status}[q]||{})};
  const document={getElementById:()=>null,createElement:tag=>tag==='details'?panel:{}};
  async function fetch(url,options){
    assert.equal(url,'/api/json-config/prompts');
    const body=options.body&&JSON.parse(options.body);
    const result=body?store.save('prompts',body.data,body.revision):store.read('prompts');
    return {ok:true,json:async()=>({ok:true,...result})};
  }
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../apps/web/features/prompt-catalog.js'),'utf8'),
    {window,document,fetch,Option:class{constructor(label,value){this.value=value;}}});
  const children=[];
  window.AtelierPromptCatalog.renderFields({appendChild:child=>children.push(child)});
  children[0].onclick();
  assert.equal(group.value,'Prompt an toàn nội dung');
  assert.equal(textarea.value,old);
  textarea.value='no explicit content';
  await save.onclick();
  const result=store.read('prompts').data;
  assert.equal(result.contentSafety.exclusions,textarea.value,status.textContent);
  assert.equal(result.templates['idm.person'],'Person wearing {description}, no explicit content.');
  assert.equal(result.templates['character.scene'],'{subjects}{actions}. {details} Custom ending.');
  assert.equal(result.library.at(-1).text,'Private, '+old+'.');
  assert.deepEqual(result,catalog);
  assert.equal(store.read('prompts').backups.length,1);
  result.contentSafety.bodyNegative=' ';
  assert.throws(()=>store.validate('prompts',result));
  console.log('OK: content safety group, synchronized save, backup, custom endings and personal prompts.');
}
run().finally(()=>fs.rmSync(root,{recursive:true,force:true})).catch(error=>{console.error(error);process.exitCode=1;});
