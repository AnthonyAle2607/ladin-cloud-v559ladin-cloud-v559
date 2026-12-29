const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/rutas.js'),'utf8');
const backend=readFileSync(join(__dirname,'../rutas.js'),'utf8');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function fixture(candidates,role='admin'){
 const calls=[],notices=[],state={html:'',focus:null},el=new Map();let tags=[];
 function element(attrs={}){
  const events={},o={dataset:{},value:'',checked:false,scrollTop:0,addEventListener(k,fn){events[k]=fn},emit(k,e={}){return events[k]?.({target:o,...e})},focus(){state.focus=o.id||o.dataset.rtClient||o.dataset.rtSelect},getAttribute(k){return attrs[k]}};
  Object.assign(o,attrs);return o;
 }
 function parse(html){state.html=html;tags=[];el.clear();
  for(const match of html.matchAll(/<(?:button|input|select|div|path|details|section)\b[^>]*>/g)){
   const tag=match[0], attr=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]])),o=element(attr);
   o.tag=tag;o.index=match.index;o.checked=/\schecked(?=[ >])/.test(tag);o.disabled=/\sdisabled(?=[ >])/.test(tag);
   for(const [k,v] of Object.entries(attr))if(k.startsWith('data-'))o.dataset[k.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=v;
   if(attr.id)el.set(attr.id,o);tags.push(o);
  }
  const container=el.get('rtContainer');if(container){const section=html.split('id="rtContainer"')[1].split('</select>')[0];container.value=section.match(/value="([^"]*)" selected/)?.[1]||'';}
 }
 const page={get innerHTML(){return state.html},set innerHTML(v){parse(v)}};
 function workspaceRange(){const start=state.html.indexOf('<div id="rtPickerWorkspace">')+'<div id="rtPickerWorkspace">'.length;let depth=1;const reg=/<\/?div\b[^>]*>/g;reg.lastIndex=start;let m;
  while((m=reg.exec(state.html))){depth+=m[0].startsWith('</')?-1:1;if(!depth)return [start,m.index];}
  throw Error('unclosed workspace');
 }
 const workspace={get innerHTML(){const [a,b]=workspaceRange();return state.html.slice(a,b)},set innerHTML(v){const[a,b]=workspaceRange(),old=tags.filter(t=>t.index<a||t.index>=b);parse(state.html.slice(0,a)+v+state.html.slice(b));const [na,nb]=workspaceRange();tags=tags.map(t=>{if(t.index>=na&&t.index<nb)return t;const previous=old.find(o=>o.tag===t.tag);if(previous){previous.index=t.index;if(previous.id)el.set(previous.id,previous);return previous;}return t;});}};
 const document={getElementById(id){if(id==='page')return page;if(id==='rtPickerWorkspace'&&el.has(id))return workspace;return el.get(id)||null},querySelectorAll(sel){
   const key=sel.match(/\[data-([\w-]+)\]/)?.[1];return key?tags.filter(t=>Object.hasOwn(t.dataset,key.replace(/-([a-z])/g,(_,x)=>x.toUpperCase()))):[];
 }};
 const route={id:99,nombre:'Ruta de prueba',bloque_cbm:5,envios:0,entregados:0,alertas:0};
 const context=vm.createContext({document,window:{shellHTML:()=>'',renderView:()=>{}},me:()=>({id:1,role}),currentView:'routes',session:{token:'fixture'},VENEZUELA_STATES:['Aragua','Carabobo','Distrito Capital','Lara','La Guaira','Miranda'],esc,api:async(path,opts)=>{calls.push({path,opts});if(opts?.method&&opts.method!=='GET')throw Error('unexpected write');return path.endsWith('/config')?{almacenes:[],plantillas:[],usuarios:[],almacenId:1}:path.endsWith('/candidatos')?candidates:path.endsWith('/99')?{ruta:route,items:[],alertas:[],historial:[]}:[route]},openModal:()=>{},closeModal:()=>{},setInterval:()=>0,toast:m=>notices.push(m),console,downloadCsv:()=>{}});
 vm.runInContext(source,context);context.window.renderView();
 const get=(k,v)=>tags.find(t=>t.dataset[k]===String(v));
 return {state,el,calls,notices,ready:()=>new Promise(resolve=>setImmediate(resolve)),get,buttons:(k)=>tags.filter(t=>Object.hasOwn(t.dataset,k)),search(q){const i=el.get('rtPickerSearch');i.value=q;i.emit('input')},page(type,n){const b=tags.find(t=>t.dataset.rtPickerPage===type&&t.dataset.page===String(n));assert.ok(b);b.onclick()},select(id){const b=get('rtSelect',id);assert.ok(b);b.checked=true;b.onchange()},workspace};
}
function label(id,cliente_id,cliente,extras={}) {return {id,cliente_id,cliente,numero:'SM-'+String(id),contenedor_id:11,contenedor:'C11',estado:'Aragua',ciudad:'Maracay',direccion:'Dirección de prueba',cbm_previsto:0.1,...extras}}
test('group by stable client ID, not display name, server candidate query exposes only ID in existing manager API',()=>{
 assert.match(backend,/c\.id AS cliente_id,c\.nombre AS cliente/);
 assert.match(backend,/app\.get\('\/api\/rutas\/candidatos', auth, manager/);
 assert.match(backend,/raw.length > 200/);
});
test('1000+ clients are paginated; choose marks from different clients without accidental grouping or writes',async()=>{
 const rows=[label(1,1,'Nombre igual'),label(2,1,'Nombre igual'),label(3,2,'Nombre igual'),...Array.from({length:1000},(_,i)=>label(i+4,i+3,'Cliente '+(i+3)))];
 const f=fixture(rows);await f.ready();
 assert.equal(f.buttons('rtClient').length,15);
 assert.equal(f.buttons('rtSelect').length,2);
 assert.match(f.workspace.innerHTML,/1–15 de 1002 clientes/);
 assert.equal(f.buttons('rtClient').filter(b=>b.dataset.rtClient==='client:1').length,1);
 f.select(1);
 assert.match(f.state.html,/1 seleccionados/);
 f.get('rtClient','client:2').onclick();
 assert.equal(f.buttons('rtSelect').length,1);assert.ok(f.get('rtSelect',3));assert.ok(!f.get('rtSelect',2));
 f.select(3);assert.match(f.state.html,/2 seleccionados/);
 f.page('client',2);assert.equal(f.buttons('rtClient').length,15);
 assert.match(f.workspace.innerHTML,/16–30 de 1002 clientes/);
 f.search('SM-1003');assert.equal(f.buttons('rtClient').length,1);assert.ok(f.get('rtSelect',1003));
 assert.match(f.workspace.innerHTML,/2 seleccionadas fuera de los filtros o búsqueda/);
 f.select(1003);assert.match(f.state.html,/3 seleccionados/);
 f.search('Nombre igual');assert.equal(f.buttons('rtClient').length,2);
 f.get('rtClient','client:1').onclick();assert.ok(f.get('rtSelect',1).checked);assert.ok(!f.get('rtSelect',2).checked);
 f.get('rtState','Lara').onclick();assert.match(f.state.html,/0 seleccionados/);assert.equal(f.buttons('rtClient').length,0);
 assert.ok(f.calls.every(c=>!c.opts||c.opts.method==='GET'));
});
test('large individual client paginates 20 rows; 200 cap blocks bulk selection without partial change',async()=>{
 const f=fixture(Array.from({length:250},(_,i)=>label(i+1,1,'Muchos envíos')));await f.ready();
 assert.equal(f.buttons('rtSelect').length,20);assert.match(f.workspace.innerHTML,/1–20 de 250 etiquetas/);
 const all=f.el.get('rtAll');all.checked=true;all.emit('change');
 assert.match(f.state.html,/0 seleccionados/);assert.match(f.notices.at(-1),/hasta 200/);
 f.select(1);f.page('mark',2);assert.equal(f.buttons('rtSelect').length,20);assert.ok(f.get('rtSelect',21));f.select(21);
 f.page('mark',1);assert.ok(f.get('rtSelect',1).checked);assert.match(f.state.html,/2 seleccionados/);
 assert.equal(f.calls.length,4);
});
test('10-day ETA suggestions only same state/different containers; blocks remain separate, missing ETA excluded',async()=>{
 const rows=[label(1,1,'A',{contenedor_id:11,contenedor:'C11',eta:'2027-01-01',cbm_previsto:1}),label(2,2,'B',{contenedor_id:11,contenedor:'C11',eta:'2027-01-01',cbm_previsto:2}),label(3,3,'C',{contenedor_id:12,contenedor:'C12',eta:'2027-01-11',cbm_previsto:3}),label(4,4,'D',{contenedor_id:13,contenedor:'C13',eta:'2027-01-12',cbm_previsto:4}),label(5,5,'E',{contenedor_id:14,contenedor:'C14',eta:null}),label(6,6,'F',{contenedor_id:15,contenedor:'C15',eta:'2027-01-06',estado:'Lara'})];
 const f=fixture(rows);await f.ready();
 const suggestion=f.state.html.split('id="rtArrivalPanel"')[1].split('</details>')[0];
 assert.match(suggestion,/1 sugerencia · máximo 10 días/);assert.match(suggestion,/Aragua/);assert.match(suggestion,/01\/01\/2027 – 11\/01\/2027/);
 assert.match(suggestion,/Cont\. C11 · ETA 01\/01\/2027 · 2 etiquetas/);assert.match(suggestion,/Cont\. C12 · ETA 11\/01\/2027 · 1 etiqueta/);
 assert.doesNotMatch(suggestion,/C13|C14|C15|Lara/);
 assert.match(f.state.html,/Contenedor C11/);assert.match(f.state.html,/Contenedor C12/);
 assert.ok(f.calls.every(c=>!c.opts||c.opts.method==='GET'));
});
test('warehouse never receives customer picker or candidate suggestions',async()=>{
 const f=fixture([label(1,1,'A')],'almacen');await f.ready();assert.doesNotMatch(f.state.html,/rtPickerWorkspace|rtArrivalPanel|data-rt-select/);assert.ok(f.calls.every(c=>!c.path.endsWith('/candidatos')));
});
test('candidate endpoint returns stable customer IDs to authorized manager roles only',async()=>{
 const handlers=new Map(),module={exports:{}},queries=[];
 const ctx=vm.createContext({require:name=>name==='./areas'?{estadoValido:x=>x}:require(name),module,exports:module.exports,console,Buffer});
 vm.runInContext(backend,ctx);
 const app={get:(path,...fns)=>handlers.set(path,fns),post(){},put(){},delete(){},use(){}};
 const rows=[{id:1,cliente_id:101,cliente:'Nombre igual'},{id:2,cliente_id:102,cliente:'Nombre igual'}];
 module.exports.registrar(app,{auth:(_req,_res,next)=>next(),db:{query:async(sql,params)=>{queries.push({sql,params});return {rows}}}});
 const chain=handlers.get('/api/rutas/candidatos');
 async function request(role){
  let status=200,body;
  const req={user:{rol:role},query:{}},res={status(n){status=n;return this},json(v){body=v;return this}};
  async function next(i=0){if(chain[i])return chain[i](req,res,()=>next(i+1));}
  await next();return {status,body};
 }
 assert.equal((await request('almacen')).status,403);
 assert.equal(queries.length,0);
 const admin=await request('admin');assert.equal(admin.status,200);assert.deepEqual(admin.body,rows);
 const op=await request('operaciones');assert.equal(op.status,200);
 assert.equal(queries.length,2);
 for(const q of queries){assert.match(q.sql,/SELECT e\.id/);assert.match(q.sql,/c\.id AS cliente_id/);assert.match(q.sql,/NOT EXISTS\(SELECT 1 FROM rutas_items/);}
});
