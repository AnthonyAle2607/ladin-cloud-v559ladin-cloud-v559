const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/app.js'),'utf8');
const css=readFileSync(join(__dirname,'../public/criollo-theme.css'),'utf8');
const boot='(async function start(){try{if(session?.token){await loadRemote();}mount()}catch(e){session=null;safeRemove(SESSION);mount();console.error(e)}})();';
assert.equal(source.split(boot).length,2);

function fixture(role='admin',size=1005) {
 const state={writes:0,csv:[],actions:[],rerenders:0};
 let nodes=new Map(),buttons=[],page={innerHTML:''};
 const fake=(attrs={})=>{const listeners={};return {dataset:{},value:'',checked:false,disabled:false,textContent:'',scrollTop:0,addEventListener(k,fn){listeners[k]=fn},emit(k,event={}){return listeners[k]?.({target:this,...event})},focus(){state.focused=this.id||this.dataset.clientPage},...attrs}};
 const readButtons=html=>[...html.matchAll(/<button\b[^>]*>/g)].map(([tag])=>{
  const attrs=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]])),dataset={};
  for(const [key,value] of Object.entries(attrs))if(key.startsWith('data-'))dataset[key.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=value;
  const span={textContent:''};
  return fake({tag,dataset,disabled:/\sdisabled\b/.test(tag),querySelector(s){return s==='span'?span:null}});
 });
 const host=fake({innerHTML:'',querySelectorAll(sel){return sel==='[data-action]'?readActionButtons():[]}});
 let actionButtons=[];
 function readActionButtons(){return actionButtons}
 let pagerButtons=[];
 const pager=fake({id:'clientPagination',querySelectorAll(sel){return sel==='[data-client-page]'?pagerButtons:[]},querySelector(sel){const k=sel.match(/data-client-page="([^"]+)"/)?.[1];return pagerButtons.find(b=>b.dataset.clientPage===k)}});
 let hostHTML='',pagerHTML='';
 Object.defineProperty(host,'innerHTML',{get(){return hostHTML},set(v){hostHTML=v;actionButtons=readButtons(v).filter(b=>b.dataset.action)}});
 Object.defineProperty(pager,'innerHTML',{get(){return pagerHTML},set(v){pagerHTML=v;pagerButtons=readButtons(v);const match=v.match(/<input id="clientPageJump"[^>]* value="([^"]+)"[^>]*>/);if(match)nodes.set('clientPageJump',fake({id:'clientPageJump',value:match[1],disabled:/\sdisabled\b/.test(match[0])}))}});
 const document={
  getElementById(id){return id==='page'?page:nodes.get(id)||null},
  querySelectorAll(sel){
   if(sel.includes('[data-cf]'))return buttons.filter(b=>b.dataset.cf);
   if(sel.includes('[data-lf]'))return [];
   if(sel.includes('[data-sort-type]'))return buttons.filter(b=>b.dataset.sortType);
   if(sel.includes('[data-export]'))return buttons.filter(b=>b.dataset.export);
   if(sel.includes('[data-action]'))return actionButtons;
   return [];
  }
 };
 const ctx=vm.createContext({localStorage:{getItem(){return null}},document,window:{},console,setTimeout,clearTimeout,setInterval,clearInterval,fetch(){state.writes++;throw Error('Unexpected request')}});
 vm.runInContext(source.replace(boot,''),ctx);
 vm.runInContext(`
 db={users:[{id:'u1',name:'Admin',role:'admin',active:true},{id:'u2',name:'Asesora A',role:'asesora',active:true},{id:'u3',name:'Asesora B',role:'asesora',active:true}],clients:Array.from({length:${size}},(_,i)=>({id:'cl'+(i+1),code:'CAT-'+String(i+1).padStart(4,'0'),name:'Cliente '+String(i+1).padStart(4,'0'),advisorId:i%2?'u3':'u2',status:['pending','process','done','inactive'][i%4],phone:'555'+String(i+1).padStart(4,'0'),email:'example'+i+'@invalid.test',company:'Empresa '+i,createdAt:new Date(Date.UTC(2023,0,i+1)).toISOString()})),labels:[],containers:[]};
 session={userId:'${role==='admin'?'u1':'u2'}',token:'fixture'};currentView='clients';
 `,ctx);
 ctx.downloadCsv=(name,rows)=>state.csv=rows;
 ctx.toast=()=>{};
 ctx.handleAction=(action,id)=>state.actions.push([action,id]);
 function run(code){return vm.runInContext(code,ctx)}
 function render(){
  state.rerenders++;
  // Reproduce the final renderView entry-point capture, followed by real Clients bindings.
  run('capturePageSearchValues()');
  page.innerHTML=run('clientsView()');
  const rendered=page.innerHTML;
  nodes=new Map([['clientsTableBody',host],['clientPagination',pager],['clientCountLabel',fake({textContent:rendered.match(/id="clientCountLabel">([^<]+)</)?.[1]||''})],['clientPageTable',fake()]]);
  const search=rendered.match(/id="clientPageSearch" value="([^"]*)"/)?.[1]||'';
  nodes.set('clientPageSearch',fake({id:'clientPageSearch',value:search}));
  nodes.set('clientPageSearchBtn',fake({id:'clientPageSearchBtn'}));
  if(rendered.includes('id="clientAdvisorFilter"'))nodes.set('clientAdvisorFilter',fake({id:'clientAdvisorFilter',value:run('window.clientPageAdvisorFilter||""')}));
  host.innerHTML=rendered.split('<div id="clientsTableBody">')[1].split('</section>')[0];
  pager.innerHTML=rendered.split('id="clientPagination" aria-label="Paginación de clientes">')[1].split('</nav>')[0];
  buttons=readButtons(rendered).filter(b=>!b.dataset.clientPage&&!b.dataset.action);
  run('bindClientPageTools();bindCaribeFilters();bindSortControls();bindExportButtons()');
  actionButtons.forEach(b=>b.onclick=()=>ctx.handleAction(b.dataset.action,b.dataset.id));
 }
 ctx.renderView=render;render();
 const ids=()=>actionButtons.filter(b=>b.dataset.action==='client-view').map(b=>b.dataset.id);
 return {state,run,render,page,host,pager,ids,input:()=>nodes.get('clientPageSearch'),jump:()=>nodes.get('clientPageJump'),searchBtn:()=>nodes.get('clientPageSearchBtn'),advisor:()=>nodes.get('clientAdvisorFilter'),count:()=>nodes.get('clientCountLabel').textContent,action:(a,id)=>actionButtons.find(b=>b.dataset.action===a&&b.dataset.id===id),button:(k,v)=>buttons.find(b=>b.dataset[k]===v),pageBtn:v=>pagerButtons.find(b=>b.dataset.clientPage===v)};
}
test('1005 records paginate in 10-row pages; direct jump and first/last cover every ID without repeats',()=>{
 const f=fixture();
 assert.equal(f.count(),'1005 de 1005 clientes');
 assert.equal(f.ids().length,10);assert.equal(f.ids()[0],'cl1005');
 assert.equal(f.pageBtn('prev').disabled,true);
 assert.match(f.pager.innerHTML,/Mostrando 1–10 de 1005 clientes/);
 const visited=new Set(f.ids());
 for(let page=2;page<=101;page++){
  f.pageBtn('next').onclick();
  for(const id of f.ids()){assert.ok(!visited.has(id));visited.add(id)}
 }
 assert.equal(visited.size,1005);
 assert.equal(f.pageBtn('next').disabled,true);
 assert.equal(f.ids().length,5);
 assert.match(f.pager.innerHTML,/Mostrando 1001–1005 de 1005 clientes/);
 f.pageBtn('first').onclick();
 f.jump().value='51';f.jump().emit('keydown',{key:'Enter',preventDefault(){}});
 assert.equal(f.ids()[0],'cl505');
 f.action('client-view','cl505').onclick();
 f.action('client-edit','cl505').onclick();
 f.action('client-delete','cl505').onclick();
 assert.deepEqual(f.state.actions,[['client-view','cl505'],['client-edit','cl505'],['client-delete','cl505']]);
 f.pageBtn('last').onclick();assert.equal(f.ids().length,5);
 f.button('export','clients').onclick();assert.equal(f.state.csv.length,1006);assert.equal(f.state.writes,0);
});
test('search, adviser, status and sort reset to page one; live changes preserve or clamp page',()=>{
 const f=fixture();
 f.pageBtn('last').onclick();
 f.input().value='CAT-0001';f.searchBtn().emit('click');
 assert.deepEqual(f.ids(),['cl1']);assert.equal(f.count(),'1 de 1005 clientes');
 const chip=f.button('cf','all');assert.equal(chip.querySelector('span').textContent,1);
 f.input().value='';f.input().emit('keydown',{key:'Enter',preventDefault(){}});
 assert.equal(f.ids()[0],'cl1005');
 f.pageBtn('last').onclick();
 f.advisor().value='u3';f.advisor().emit('change');assert.equal(f.ids()[0],'cl1004');
 assert.equal(f.count(),'502 de 1005 clientes');
 f.pageBtn('last').onclick();f.button('cf','process').onclick();
 assert.match(f.pager.innerHTML,/Mostrando 1–10 de 251 clientes/);assert.equal(f.ids()[0],'cl1002');
 f.pageBtn('last').onclick();f.button('sortOrder','asc').emit('click');assert.equal(f.ids()[0],'cl2');
 f.pageBtn('next').onclick();const pageTwo=f.ids();f.render();assert.deepEqual(f.ids(),pageTwo);
 f.run("db.clients=db.clients.filter(c=>Number(c.id.slice(2))<=10)");f.render();
 assert.match(f.pager.innerHTML,/Mostrando 1–3 de 3 clientes/);assert.equal(f.run('clientListPage'),1);
 f.input().value='<not found>';f.searchBtn().emit('click');assert.equal(f.count(),'0 de 10 clientes');assert.equal(f.ids().length,0);assert.equal(f.pageBtn('next').disabled,true);assert.match(f.host.innerHTML,/No hay clientes/);
});
test('adviser data is scoped, admin adviser select absent, export covers only own customers',()=>{
 const f=fixture('asesora');
 assert.equal(f.count(),'503 de 503 clientes');
 assert.equal(f.advisor(),undefined);
 f.pageBtn('last').onclick();assert.equal(f.ids().length,3);assert.ok(f.ids().every(id=>Number(id.slice(2))%2===1));
 f.input().value='CAT-0002';f.searchBtn().emit('click');assert.equal(f.ids().length,0);
 f.button('export','clients').onclick();assert.equal(f.state.csv.length,504);assert.equal(f.state.writes,0);
});
test('compact list and navigation have scoped bounded scrolling and responsive wrapping',()=>{
 assert.match(css,/\.cx-client-page \.cx-table \{ max-height: min\(60vh, 590px\); overflow: auto/);
 assert.match(css,/\.cx-client-pagination-controls \{ display: flex; flex-wrap: wrap/);
 assert.match(css,/\.cx-client-page \.cx-thead \{ position: sticky; top: 0/);
});
