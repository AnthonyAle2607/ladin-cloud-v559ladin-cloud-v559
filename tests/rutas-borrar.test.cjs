const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/rutas.js'),'utf8');
const backend=readFileSync(join(__dirname,'../rutas.js'),'utf8');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function apiFixture({items=[],actions=[],openAlert=false,missing=false}={}){
 const handlers=new Map(),module={exports:{}},queries=[],route={id:99,almacen_id:10,nombre:'Lara',envios:0,entregados:0,alertas:0},history=[...actions],audit=[];
 const ctx=vm.createContext({require:name=>name==='./areas'?{estadoValido:x=>x}:require(name),module,exports:module.exports,console,Buffer});
 vm.runInContext(backend,ctx);
 const app={use(){}};for(const m of ['get','post','put','delete'])app[m]=(p,...f)=>handlers.set(m+' '+p,f);
 const query=async(sql,params)=>{
  queries.push({sql,params});
  if(/SELECT \* FROM rutas WHERE id=/.test(sql))return {rows:missing?[]:[route]};
  if(/SELECT almacen_id FROM rutas_almacen_usuarios/.test(sql))return {rows:[{almacen_id:10}]};
  if(/SELECT id FROM rutas_historial WHERE .*accion='ruta_eliminada'/.test(sql))return {rows:history.includes('ruta_eliminada')?[{id:1}]:[]};
  if(/SELECT id FROM rutas_items WHERE .*activo=TRUE OR estado<>/.test(sql))return {rows:items.filter(i=>i.activo||i.estado!=='desasignada')};
  if(/SELECT id FROM rutas_historial WHERE .*accion=ANY/.test(sql))return {rows:history.filter(x=>['cargada','retirada','en_camino','entregada'].includes(x)).map(()=>({id:1}))};
  if(/SELECT a.id FROM rutas_alertas/.test(sql))return {rows:openAlert?[{id:7}]:[]};
  if(/INSERT INTO rutas_historial/.test(sql)){history.push(params[3]);audit.push(params);}
  if(/FROM rutas r LEFT JOIN/.test(sql)){assert.match(sql,/WHERE NOT EXISTS\(SELECT 1 FROM rutas_historial h WHERE h.ruta_id=r.id AND h.accion='ruta_eliminada'\)/);return {rows:history.includes('ruta_eliminada')?[]:[route]};}
  return {rows:[]};
 };
 const db={query,connect:async()=>({release(){},query})};
 module.exports.registrar(app,{auth:(_req,_res,next)=>next(),db});
 async function request(role,method='delete',path='/api/rutas/:id',body={motivo:'Prueba'}){
  const chain=handlers.get(method+' '+path);let status=200,json;const req={user:{rol:role,id:2},params:{id:99},body,query:{}},res={status(n){status=n;return this},json(v){json=v;return this}};
  async function next(i=0){if(chain[i])return chain[i](req,res,()=>next(i+1));}
  await next();return {status,json};
 }
 return {request,queries,audit,history,items};
}
test('empty route deletion is an audited tombstone; subsequent list excludes it and stale assignment/read/delete are rejected',async()=>{
 const f=apiFixture({actions:['ruta_creada','plan_actualizado']});
 assert.equal((await f.request('admin')).status,200);
 assert.deepEqual(Array.from(f.audit[0]),[2,99,null,'ruta_eliminada','Prueba']);
 assert.equal(f.history.length,3);assert.ok(f.queries[1].sql.includes('FOR UPDATE'));
 assert.ok(f.queries[2].sql.includes("accion='ruta_eliminada'"));
 assert.ok(f.queries.some(q=>q.sql==='COMMIT'));
 assert.equal((await f.request('admin','get','/api/rutas')).json.length,0);
 assert.equal((await f.request('almacen','get','/api/rutas')).json.length,0);
 assert.equal((await f.request('admin','get')).status,404);
 assert.equal((await f.request('operaciones','post','/api/rutas/:id/asignaciones',{etiquetaIds:[1]})).status,404);
 assert.equal((await f.request('admin')).status,404);assert.equal(f.audit.length,1);
 assert.ok(f.queries.every(q=>!/^\s*(DELETE|UPDATE)\s/i.test(q.sql)));
});
test('refuse any assigned/delivered/active item, movement history, unresolved alert, wrong role, or unknown route',async()=>{
 const scenarios=[
  [{items:[{estado:'pendiente',activo:true}]},'admin',409],
  [{items:[{estado:'entregada',activo:false}]},'operaciones',409],
  [{items:[{estado:'desasignada',activo:true}]},'admin',409],
  [{actions:['cargada']},'admin',409],
  [{openAlert:true},'admin',409],
  [{missing:true},'admin',404],
  [{},'almacen',403],[{},'asesora',403]
 ];
 for(const [options,role,code] of scenarios){const f=apiFixture(options);assert.equal((await f.request(role)).status,code);assert.equal(f.audit.length,0);}
});
test('previously unassigned item remains in history, no labels or receipts deleted',async()=>{
 const items=[{estado:'desasignada',activo:false,etiqueta_id:20}];
 const f=apiFixture({items,actions:['ruta_creada','asignada','desasignada']});
 assert.equal((await f.request('operaciones')).status,200);
 assert.deepEqual(f.items,items);assert.equal(f.audit.length,1);
 assert.ok(f.queries.every(q=>!/^\s*(DELETE|UPDATE)\s/i.test(q.sql)));
});
function uiFixture(role,items=[]){
 const calls=[],elements=new Map();let tags=[],html='',modal=null,deleted=false;
 const route={id:99,nombre:'Ruta de prueba',bloque_cbm:5,envios:items.length,entregados:0,alertas:0,almacen_id:10};
 function parse(str,append=false){
  if(!append){tags=[];elements.clear();}
  for(const [tag] of str.matchAll(/<(?:button|input|div|span|section|details|select)\b[^>]*>/g)){
   const attrs=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]])),events={};
   const o={dataset:{},value:attrs.value||'',addEventListener(k,fn){events[k]=fn},emit(k){return events[k]?.({target:o})},...attrs};
   for(const [k,v] of Object.entries(attrs))if(k.startsWith('data-'))o.dataset[k.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=v;
   if(attrs.id)elements.set(attrs.id,o);tags.push(o);
  }
 }
 const page={get innerHTML(){return html},set innerHTML(v){html=v;parse(v)}};
 const document={getElementById:id=>id==='page'?page:elements.get(id)||null,querySelectorAll(sel){
  const key=sel.match(/\[data-([\w-]+)\]/)?.[1];return key?tags.filter(t=>Object.hasOwn(t.dataset,key.replace(/-([a-z])/g,(_,x)=>x.toUpperCase()))):[];
 }};
 const api=async(path,opts)=>{calls.push({path,opts});if(opts?.method==='DELETE'){deleted=true;return {ok:true}}if(path.endsWith('/config'))return {almacenes:[{id:10,nombre:'Almacén'}],almacenId:10,plantillas:[],usuarios:[]};if(path.endsWith('/candidatos'))return [];if(path==='/api/rutas')return deleted?[]:[route];return {ruta:route,items,alertas:[],historial:[]};};
 const ctx=vm.createContext({document,window:{shellHTML:()=>'',renderView:()=>{}},me:()=>({id:1,role}),currentView:'routes',session:{token:'fixture'},VENEZUELA_STATES:['Lara'],esc,api,setInterval:()=>0,toast:()=>{},console,downloadCsv:()=>{},openModal:(title,body,footer)=>{modal={title,body,footer};parse(body+footer,true)},closeModal:()=>{modal=null}});
 const app=readFileSync(join(__dirname,'../public/app.js'),'utf8');for(const line of app.split('\n').filter(l=>/^function (field|selectField)\(/.test(l)))vm.runInContext(line,ctx);
 vm.runInContext(source,ctx);ctx.window.renderView();
 return {page,elements,calls,ready:()=>new Promise(r=>setImmediate(r)),modal:()=>modal};
}
test('manager must confirm before delete, cancellation writes nothing, then route disappears; no warehouse delete control',async()=>{
 const f=uiFixture('admin');await f.ready();
 f.elements.get('rtDeleteRoute').emit('click');assert.match(f.modal().body,/#99 · Ruta de prueba/);assert.match(f.modal().footer,/btn-danger/);
 assert.equal(f.calls.filter(c=>c.opts?.method==='DELETE').length,0);
 f.elements.get('modalCancel').onclick();assert.equal(f.modal(),null);
 f.elements.get('rtDeleteRoute').emit('click');await f.elements.get('rtSave').onclick();
 assert.equal(f.calls.filter(c=>c.opts?.method==='DELETE').length,1);assert.match(f.page.innerHTML,/Sin rutas programadas/);
 const w=uiFixture('almacen');await w.ready();assert.equal(w.elements.has('rtDeleteRoute'),false);
 const active=uiFixture('admin',[{id:9,estado:'pendiente',activo:true,numero:'SM-9',cliente:'Cliente'}]);await active.ready();
 assert.match(active.page.innerHTML,/id="rtDeleteRoute" disabled/);active.elements.get('rtDeleteRoute').emit('click');assert.equal(active.modal(),null);
});
