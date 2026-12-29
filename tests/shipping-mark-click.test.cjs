const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/app.js'),'utf8');
const boot='(async function start(){try{if(session?.token){await loadRemote();}mount()}catch(e){session=null;safeRemove(SESSION);mount();console.error(e)}})();';
assert.equal(source.split(boot).length,2);
function actions(html) {
  return [...html.matchAll(/<button\b[^>]*data-action="[^"]+"[^>]*>/g)].map(([tag])=>({tag,dataset:{action:tag.match(/data-action="([^"]+)"/)[1],id:tag.match(/data-id="([^"]+)"/)[1]}}));
}
for(const role of ['admin','asesora'])test(role+' opens exactly the same label detail by pressing media or existing Abrir',()=>{
  let found=[],calls=0,modal;
  const host={innerHTML:'',querySelectorAll(){found=actions(this.innerHTML);return found}};
  const document={querySelectorAll(s){return s==='[data-action]'?found:[]},getElementById(id){if(id==='labelSearchResults')return host;if(['modalCancel','modalAddSub'].includes(id))return {addEventListener(){}};return null}};
  const ctx=vm.createContext({localStorage:{getItem(){return null}},document,window:{},console,setTimeout,clearTimeout,setInterval,clearInterval,fetch(){calls++;throw Error('Unexpected request')}});
  vm.runInContext(source.replace(boot,''),ctx);
  vm.runInContext(`
     db={users:[{id:'u1',name:'Usuario',role:'${role}',active:true},{id:'u2',role:'asesora',active:true}],clients:[{id:'cl1',name:'Cliente A',advisorId:'u1'},{id:'cl2',name:'Cliente B',advisorId:'u2'}],labels:[{id:'l1',number:'SM-A',clientId:'cl1',status:'prep',cbmChina:1,boxesPacking:2,seaRateLcl:630},{id:'l2',number:'SM-SUB',parentLabelId:'l1',clientId:'cl1',status:'prep',cbmChina:0.5},{id:'l3',number:'SM-B',clientId:'cl1',status:'transit',cbmChina:2},{id:'l4',number:'SM-PRIVATE',clientId:'cl2',status:'prep',cbmChina:2}],containers:[]};
     session={userId:'u1',token:'fixture'};currentView='labels';
  `,ctx);
  ctx.openModal=(title,body,footer)=>modal={title,body,footer};
  const html=vm.runInContext('labelsView()',ctx);
  found=actions(html);
  vm.runInContext('bindView()',ctx);
  assert.equal(found.filter(b=>b.tag.includes('cx-label-media-open')).length,role==='admin'?3:2);
  assert.equal(found.some(b=>b.dataset.id==='l4'),role==='admin');
  for(const [id,number] of [['l1','SM-A'],['l3','SM-B']]){
     const media=found.find(b=>b.dataset.id===id&&b.tag.includes('cx-label-media-open'));
     const open=found.find(b=>b.dataset.id===id&&b.dataset.action==='label-view'&&!b.tag.includes('cx-label-media-open'));
     assert.match(media.tag,/^<button type="button"/);
     assert.match(media.tag,new RegExp('aria-label="Abrir shipping mark '+number+'"'));
     open.onclick();const expected=modal;
     media.onclick();assert.deepEqual(modal,expected);
     assert.equal(modal.title,'Shipping mark: '+number);
     assert.equal(modal.body.includes('Flete USD/m³'),role==='admin');
     assert.equal(modal.body.includes('SM-SUB'),id==='l1');
     assert.ok(found.some(b=>b.dataset.id===id&&b.dataset.action==='label-edit'));
     assert.ok(found.some(b=>b.dataset.id===id&&b.dataset.action==='label-delete'));
  }
  vm.runInContext("updateLabelRows('SM-SUB')",ctx);
  const media=found.find(b=>b.dataset.id==='l2'&&b.tag.includes('cx-label-media-open'));
  assert.ok(media);media.onclick();assert.equal(modal.title,'Shipping mark: SM-SUB');
  assert.match(modal.body,/Shipping mark secundario/);
  assert.equal(calls,0);
});
