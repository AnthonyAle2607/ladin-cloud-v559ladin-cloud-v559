const {readFileSync}=require('node:fs');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source = readFileSync(require('node:path').join(__dirname,'../public/app.js'),'utf8');
const boot='(async function start(){try{if(session?.token){await loadRemote();}mount()}catch(e){session=null;safeRemove(SESSION);mount();console.error(e)}})();';
assert.equal(source.split(boot).length,2);
const app=source.replace(boot,'');
function fixture(role) {
 const result={modal:null,actions:[],writes:0};
 const document={
  querySelectorAll(s){return s==='[data-action]'?result.actions:[]},
  getElementById(id){if(id==='modalCancel'||id==='ncFacturarContenedor')return {addEventListener(){}};return null;}
 };
 const context=vm.createContext({localStorage:{getItem(){return null}},document,window:{},console,setTimeout,clearTimeout,setInterval,clearInterval,fetch(){result.writes++;throw Error('Unexpected request')}});
 vm.runInContext(app,context);
 vm.runInContext(`
 db={users:[{id:'u1',role:'${role}'}],clients:[{id:'cl1',name:'Cliente A',advisorId:'u1'},{id:'cl2',name:'Cliente B',advisorId:'u1'}],labels:[{id:'l1',number:'SM-A',clientId:'cl1',containerId:'co1',cbmChina:22.53,status:'transit'},{id:'l2',number:'SM-B',clientId:'cl2',containerId:'co2',cbmChina:2,status:'prep'}],containers:[{id:'co1',number:'1',origin:'Enping',status:'transit',notes:''},{id:'co2',number:'2',origin:'Yiwu',status:'prep',notes:''},{id:'co3',number:'3',origin:'Yiwu',status:'prep',notes:''}]};
 session={userId:'u1',token:'fixture'};currentView='containers';
 `,context);
 context.openModal=(title,body,footer)=>result.modal={title,body,footer};
 context.containerModal=c=>result.edited=c.number;
 context.deleteContainer=id=>result.deleted=id;
 const html=vm.runInContext('containersView()',context);
 // Use the rendered controls, not manually invented actions. Actual bindView attaches callbacks.
 const tags=html.match(/<button\b[^>]*data-action="[^"]+"[^>]*>/g)||[];
 result.actions=tags.map(tag=>({tag,dataset:{action:tag.match(/data-action="([^"]+)"/)[1],id:tag.match(/data-id="([^"]+)"/)[1]}}));
 vm.runInContext('bindView()',context);
 return {result,html};
}
for(const role of ['admin','asesora'])test(role+' opens the matching existing container view via its graphic',()=>{
 const {result,html}=fixture(role);
 const tile=id=>result.actions.find(x=>x.dataset.id===id&&x.tag.includes('cx-box-open'));
 const regular=id=>result.actions.find(x=>x.dataset.id===id&&x.dataset.action==='container-view'&&!x.tag.includes('cx-box-open'));
 assert.equal(result.actions.filter(x=>x.tag.includes('cx-box-open')).length,3);
 for(const id of ['co1','co2','co3']){
  const t=tile(id);
  assert.match(t.tag,/^<button type="button"/);assert.match(t.tag,/aria-label="Ver detalle del contenedor [123]"/);
  assert.equal(t.dataset.action,'container-view');
  regular(id).onclick();const expected=result.modal;
  t.onclick();assert.deepEqual(result.modal,expected);
  assert.equal(result.modal.title,'Contenedor: '+id.slice(-1));
  assert.equal(result.modal.body.includes('SM-A'),id==='co1');assert.equal(result.modal.body.includes('SM-B'),id==='co2');
  assert.equal(result.modal.body.includes('Sin shipping marks.'),id==='co3');
  assert.equal(result.modal.footer.includes('Facturar contenedor'),role==='admin');
 }
 if(role==='admin'){
  result.actions.find(x=>x.dataset.action==='container-edit').onclick();assert.equal(result.edited,'1');
  result.actions.find(x=>x.dataset.action==='container-delete').onclick();assert.equal(result.deleted,'co1');
 } else assert.equal(result.actions.some(x=>['container-edit','container-delete'].includes(x.dataset.action)),false);
 assert.equal(result.writes,0);
});
