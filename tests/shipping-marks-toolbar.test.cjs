const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/app.js'),'utf8');
const boot='(async function start(){try{if(session?.token){await loadRemote();}mount()}catch(e){session=null;safeRemove(SESSION);mount();console.error(e)}})();';
assert.equal(source.split(boot).length,2);

function fixture(role='admin', namedAccess=false) {
  const state={writes:0,csv:[],rerenders:0};
  const page={innerHTML:''}, host={innerHTML:'',querySelectorAll:()=>[]}, eyebrow={textContent:''};
  const input={value:'',addEventListener(k,fn){this[k]=fn}};
  const advisor={value:'',addEventListener(k,fn){this[k]=fn}};
  const group={checked:false,addEventListener(k,fn){this[k]=fn}};
  let buttons=[];
  const document={
    getElementById(id){return {page,labelSearchResults:host,cxEyebrow:eyebrow,labelPageSearch:input,labelAdvisorFilter:role==='admin'?advisor:null,labelGroupByAdvisor:role==='admin'?group:null}[id]||null},
    querySelectorAll(selector){
      for(const key of ['lf','label-advisor','sort-type','export'])if(selector.includes('[data-'+key+']'))return buttons.filter(b=>b.tag.includes('data-'+key+'='));
      return [];
    }
  };
  // Simula los atributos con nombre del navegador: window[id] puede devolver
  // el elemento montado cuando no hay una propiedad explícita.
  const browserWindow=namedAccess?new Proxy({}, {get(target,key){if(Object.hasOwn(target,key))return target[key];if(key==='labelAdvisorFilter'&&page.innerHTML.includes('id="labelAdvisorFilter"'))return advisor;if(key==='labelGroupByAdvisor'&&page.innerHTML.includes('id="labelGroupByAdvisor"'))return group;}}):{};
  const ctx=vm.createContext({localStorage:{getItem(){return null}},document,window:browserWindow,console,setTimeout,clearTimeout,setInterval,clearInterval,fetch(){state.writes++;throw Error('Unexpected request')}});
  vm.runInContext(source.replace(boot,''),ctx);
  vm.runInContext(`
    db={users:[{id:'u1',name:'Admin',role:'admin',active:true},{id:'u2',name:'Asesor A',role:'asesora',active:true},{id:'u3',name:'Asesor B',role:'asesora',active:false},{id:'u4',name:'Asesor sin etiquetas',role:'asesora',active:true}],clients:[{id:'cl1',name:'Cliente A',advisorId:'u2'},{id:'cl2',name:'Cliente B',advisorId:'u3'}],labels:[
      {id:'l1',number:'SM-P',clientId:'cl1',cbmChina:1,status:'transit',createdAt:'2026-12-01',boxesPacking:2},
      {id:'l2',number:'SM-S',parentLabelId:'l1',clientId:'cl1',cbmChina:2,status:'transit',createdAt:'2026-12-02',boxesPacking:2},
      {id:'l3',number:'SM-N',clientId:'cl1',advisorId:'u2',cbmChina:4,status:'prep',createdAt:'2026-12-03'},
      {id:'l4',number:'SM-B',clientId:'cl2',advisorId:'u3',cbmChina:5,status:'prep',createdAt:'2026-12-04'}],containers:[]};
    session={userId:'${role==='admin'?'u1':'u2'}',token:'fixture'};currentView='labels';
  `,ctx);
  ctx.downloadCsv=(name,rows)=>state.csv=rows;
  ctx.toast=()=>{};
  function run(code){return vm.runInContext(code,ctx)}
  function render(){
    state.rerenders++;
    page.innerHTML=run('labelsView()');
    host.innerHTML=page.innerHTML.split('<div id="labelSearchResults">')[1];
    buttons=[...page.innerHTML.matchAll(/<button\b[^>]*>/g)].map(([tag])=>{
      const dataset={};for(const [,key,value] of tag.matchAll(/data-([\w-]+)="([^"]*)"/g))dataset[key.replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=value;
      const span={textContent:''};
      return {tag,dataset,querySelector(s){return s==='span'?span:null},addEventListener(s,fn){this[s]=fn}}
    });
    run('bindLabelsPageTools();bindCaribeFilters();bindSortControls();bindExportButtons()');
  }
  ctx.renderView=render;
  render();
  return {state,run,render,page,host,eyebrow,input,advisor,group,button:(k,v)=>buttons.find(b=>b.dataset[k]===v)};
}
test('admin: exact counts, advisor and status controls, nested labels and export preserved',()=>{
  const f=fixture();
  assert.match(f.page.innerHTML,/4 shipping marks · 12,0 m³/);
  assert.match(f.page.innerHTML,/Asesor A<\/span><span class="cx-sm-count">3/);
  assert.match(f.page.innerHTML,/Asesor B \(inactivo\)<\/span><span class="cx-sm-count">1/);
  assert.match(f.page.innerHTML,/Asesor sin etiquetas<\/span><span class="cx-sm-count">0/);
  assert.equal((f.page.innerHTML.match(/id="labelAdvisorFilter"/g)||[]).length,1);
  assert.equal((f.page.innerHTML.match(/id="labelGroupByAdvisor"/g)||[]).length,1);
  assert.ok(f.page.innerHTML.indexOf('cx-sm-status')<f.page.innerHTML.indexOf('cx-sm-controls'));
  assert.ok(f.page.innerHTML.indexOf('cx-sm-controls')<f.page.innerHTML.indexOf('cx-sm-summary'));
  f.button('labelAdvisor','u2').onclick();
  assert.match(f.page.innerHTML,/3 shipping marks · 7,0 m³/);
  assert.match(f.page.innerHTML,/id="labelGroupByAdvisor" checked/);
  assert.match(f.page.innerHTML,/data-label-advisor="u2" aria-pressed="true"/);
  f.button('lf','transit').onclick();
  assert.match(f.page.innerHTML,/data-lf="transit" type="button" aria-pressed="true">En tránsito <span>2/);
  assert.match(f.page.innerHTML,/3 shipping marks · 7,0 m³/);
  assert.match(f.host.innerHTML,/SM-P/);
  assert.match(f.host.innerHTML,/SM-S/);
  assert.doesNotMatch(f.host.innerHTML,/SM-N|SM-B/);
  assert.equal((f.host.innerHTML.match(/<article class="cx-label">/g)||[]).length,1);
  f.button('export','labels').onclick();
  assert.deepEqual(Array.from(f.state.csv.slice(1),r=>r[0]),['SM-P','SM-S']);
  f.input.value='SM-S'; f.input.input();
  assert.equal(f.eyebrow.textContent,'1 shipping marks · 2,0 m³');
  assert.match(f.host.innerHTML,/SM-S/);
  assert.doesNotMatch(f.host.innerHTML,/SM-P|SM-N|SM-B/);
  f.button('export','labels').onclick();
  assert.deepEqual(Array.from(f.state.csv.slice(1),r=>r[0]),['SM-S']);
  f.group.change({target:{checked:false}});
  assert.equal(f.run('smGroupByAdvisor'),false);
  assert.match(f.page.innerHTML,/value="SM-S"/);
  f.advisor.change({target:{value:''}});
  assert.equal(f.run('smAdvisorFilter'),'');
  assert.equal(f.state.writes,0);
});
test('advisor: private scope remains, admin controls absent, sorting and search work',()=>{
  const f=fixture('asesora');
  assert.match(f.page.innerHTML,/3 shipping marks · 7,0 m³/);
  assert.doesNotMatch(f.page.innerHTML,/id="labelAdvisorFilter"|id="labelGroupByAdvisor"|cx-sm-summary|Asesor B|SM-B/);
  const recent=f.host.innerHTML.indexOf('SM-N'), older=f.host.innerHTML.indexOf('SM-P');
  assert.ok(recent<older);
  f.button('sortOrder','asc').click();
  assert.ok(f.host.innerHTML.indexOf('SM-P')<f.host.innerHTML.indexOf('SM-N'));
  f.input.value='SM-B';f.input.input();
  assert.match(f.host.innerHTML,/No hay shipping marks/);
  assert.equal(f.state.writes,0);
});
test('many advisers, long and escaped names remain reachable and unique',()=>{
  const f=fixture();
  f.run(`for(let i=10;i<30;i++)db.users.push({id:'u'+i,role:'asesora',active:true,name:'Asesor '+i+' '+ 'Nombre extraordinariamente largo '.repeat(5)});db.users.push({id:'u99',role:'asesora',active:true,name:'<Asesor & especial>'});`);
  f.render();
  assert.equal((f.page.innerHTML.match(/data-label-advisor=/g)||[]).length,24);
  assert.match(f.page.innerHTML,/&lt;Asesor &amp; especial&gt;/);
  assert.match(f.page.innerHTML,/data-label-advisor="u29"/);
  f.button('labelAdvisor','u29').onclick();
  assert.match(f.host.innerHTML,/No hay shipping marks/);
  assert.equal(f.state.writes,0);
});

test('browser named form controls never replace filter state on unrelated status or sort click',()=>{
 const f=fixture('admin',true);
 assert.match(f.page.innerHTML,/4 shipping marks · 12,0 m³/);
 f.button('lf','prep').onclick();
 assert.match(f.page.innerHTML,/4 shipping marks · 12,0 m³/);
 assert.match(f.page.innerHTML,/data-lf="prep" type="button" aria-pressed="true">Preparando <span>2/);
 assert.match(f.host.innerHTML,/SM-N/);assert.match(f.host.innerHTML,/SM-B/);
 assert.doesNotMatch(f.page.innerHTML,/id="labelGroupByAdvisor" checked/);
 f.button('sortOrder','asc').click();assert.match(f.host.innerHTML,/SM-N/);
 f.group.change({target:{checked:true}});assert.match(f.page.innerHTML,/4 shipping marks/);
 f.button('labelAdvisor','u4').onclick();assert.match(f.page.innerHTML,/0 shipping marks/);
 f.advisor.change({target:{value:''}});assert.match(f.page.innerHTML,/4 shipping marks/);
 f.button('lf','all').onclick();assert.match(f.host.innerHTML,/SM-P/);
 assert.equal(f.state.writes,0);
});

test('removed advisor cannot silently filter all marks when select falls back to all advisors',()=>{
 const f=fixture('admin',true);
 f.button('labelAdvisor','u4').onclick();assert.match(f.page.innerHTML,/0 shipping marks/);
 f.run("db.users=db.users.filter(u=>u.id!=='u4')");f.render();
 assert.match(f.page.innerHTML,/4 shipping marks · 12,0 m³/);
 assert.equal(f.run('smAdvisorFilter'),'');
});
