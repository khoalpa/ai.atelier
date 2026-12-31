'use strict';
// Load the confirmation dialog on a small DOM, with a stub for the plan endpoint.
const vm=require('node:vm');
class Element extends EventTarget{
  constructor(tag=''){super();this.tagName=tag;this.children=[];this.attributes={};this.dataset={};this.className='';this.value='';this.text='';this.hidden=false;this.disabled=false;this.validation='';this.returnValue='';}
  append(...items){this.children.push(...items);}
  replaceChildren(...items){this.text='';this.children=[...items];}
  setAttribute(name,value){this.attributes[name]=String(value);}
  get textContent(){return this.text+this.children.map(child=>typeof child==='string'?child:child.textContent).join(' ');}
  set textContent(value){this.children=[];this.text=String(value);}
  setCustomValidity(value){this.validation=value;} reportValidity(){} focus(){this.focused=true;}
  showModal(){this.open=true;}
  close(){if(this.open===false)return;this.open=false;this.dispatchEvent(new Event('close'));}
  all(match){return this.children.flatMap(child=>child instanceof Element?[...(match(child)?[child]:[]),...child.all(match)]:[]);}
  click(){this.dispatchEvent(new Event('click'));}
}
const step=(id,changes={})=>({id,label:id,condition:'',locked:false,model:'Model thử',prompt:'default '+id,editPrompt:'default '+id,safetyText:'',negativePrompt:'',supportsNegative:true,
  encoders:[{name:'T5',kind:'t5',prompt:'default '+id,tokens:9,limit:77,negativeTokens:0}],tokenError:'',truncates:false,...changes});
/** steps(request) returns the plan. Confirmed text in a request is echoed back like the service does. */
function setup({steps=()=>[step('main')],status=200,app}={}){
  const elements=new Map(),get=id=>{if(!elements.has(id))elements.set(id,new Element());return elements.get(id);},plans=[];
  const state={status,delay:null};
  const plan=async(url,options)=>{
    const body=JSON.parse(options.body);plans.push(body);
    if(state.delay)await state.delay;
    if(state.status!==200)return {ok:false,status:state.status,json:async()=>({ok:false,error:'Lỗi dịch vụ'})};
    const confirmed=body.request.confirmedPrompts?.steps||{};
    const result=steps(body.request).map(item=>{
      const text=confirmed[item.id];if(!text)return item;
      const tokens=text.prompt.split(/\s+/).length;
      return {...item,...text,encoders:item.encoders.map(encoder=>({...encoder,prompt:text.prompt,tokens}))};
    });
    return {ok:true,status:200,json:async()=>({ok:true,version:1,steps:result})};
  };
  const window={},document={getElementById:get,createElement:tag=>new Element(tag)};
  const context=vm.createContext({window,document,Event,Promise,setTimeout,clearTimeout,fetch:plan,...(app?{AtelierApp:app}:{})});
  vm.runInContext(require('./source').read('app/public/prompt-confirmation.js','utf8'),context);
  const areas=()=>get('generationPromptSteps').all(item=>item.tagName==='textarea');
  return {window,get,plans,plan,state,dialog:get('generationPromptDialog'),review:window.PromptConfirmation.review,
    cards:()=>get('generationPromptSteps').children,areas,
    prompt:(index=0)=>areas().find(item=>item.id===`generationPrompt-${index}`),
    negative:(index=0)=>areas().find(item=>item.id===`generationNegativePrompt-${index}`),
    type(area,text){area.value=text;area.dispatchEvent(new Event('input'));},
    async submit(){get('generationPromptForm').dispatchEvent(new Event('submit',{cancelable:true}));await settle();}};
}
const settle=()=>new Promise(resolve=>setTimeout(resolve,5));
const plain=value=>JSON.parse(JSON.stringify(value));
module.exports={Element,setup,step,settle,plain};
