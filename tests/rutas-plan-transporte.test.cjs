const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/rutas.js'),'utf8');
const backend=readFileSync(join(__dirname,'../rutas.js'),'utf8');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function apiFixture({warehouse=10,initial={},started=false,movement=false,template=null}={}){
 const handlers=new Map(),module={exports:{}},queries=[];
 const ctx=vm.createContext({require:name=>name==='./areas'?{estadoValido:x=>x}:require(name),module,exports:module.exports,console,Buffer});
 vm.runInContext(backend,ctx);
 const app={get(){},post:(p,...f)=>handlers.set('POST '+p,f),put:(p,...f)=>handlers.set('PUT '+p,f),delete(){},use(){}};
 const route={id:99,almacen_id:10,bloque_cbm:'5.0000',tipo_camion:null,cantidad_camiones:null,salida:null,plazo:null,dias_ruta:null,...initial};
 const db={connect:async()=>({release(){},query:async(sql,params)=>{
  queries.push({sql,params});
  if(/SELECT \* FROM rutas WHERE id=/.test(sql))return {rows:[route]};
  if(/SELECT almacen_id FROM rutas_almacen_usuarios/.test(sql))return {rows:[{almacen_id:warehouse}]};
  if(/SELECT id FROM rutas_items WHERE ruta_id=\$1 AND estado NOT IN/.test(sql))return {rows:started?[{id:1}]:[]};
  if(/UNION ALL SELECT id FROM rutas_historial/.test(sql))return {rows:movement?[{id:1}]:[]};
  if(/SELECT \* FROM rutas_plantillas WHERE/.test(sql))return {rows:template?[template]:[]};
  if(/SELECT id FROM rutas_almacenes/.test(sql))return {rows:[{id:10}]};
  if(/INSERT INTO rutas\(/.test(sql))return {rows:[{id:99}]};
  if(/SELECT \* FROM rutas_items WHERE ruta_id=.*plazo_propio=FALSE/.test(sql))return {rows:[{id:7,plazo:null}]};
  return {rows:[]};
 }})};
 module.exports.registrar(app,{auth:(_req,_res,next)=>next(),db});
 async function request(role,body,kind='PUT'){
  const chain=handlers.get(kind+' /api/rutas'+(kind==='PUT'?'/:id/plan':''));
  let status=200,json;const req={user:{rol:role,id:2},params:{id:99},body},res={status(n){status=n;return this},json(v){json=v;return this}};
  async function next(i=0){if(chain[i])return chain[i](req,res,()=>next(i+1));}
  await next();return {status,json};
 }
 return {request,queries,update:()=>queries.find(q=>q.sql.startsWith('UPDATE rutas SET salida=')),insert:()=>queries.find(q=>q.sql.startsWith('INSERT INTO rutas('))};
}
const departure='2027-01-02T09:00:00-04:00';
const explicit='2027-01-05T18:00:00-04:00';
test('manager opens a draft without transportation data; warehouse cannot create routes',async()=>{
 const f=apiFixture();assert.equal((await f.request('admin',{nombre:'Ruta Andes',almacenId:10,bloqueCbm:'5'},'POST')).status,200);
 const params=f.insert().params;
 assert.equal(params[3],null);assert.equal(params[4],null);assert.equal(params[6],null);assert.equal(params[8],null);assert.equal(params[9],null);
 const w=apiFixture();assert.equal((await w.request('almacen',{nombre:'X'},'POST')).status,403);assert.equal(w.insert(),undefined);
});
test('assigned warehouse fills actual transport fields and specific deadline; cannot alter warehouse or block capacity',async()=>{
 const f=apiFixture();const r=await f.request('almacen',{salida:departure,diasRuta:'2',plazo:explicit,tipoCamion:'NPR',cantidadCamiones:'2',almacenId:999,bloqueCbm:'99'});
 assert.equal(r.status,200);
 const p=f.update().params;
 assert.deepEqual(Array.from(p),['2027-01-02T13:00:00.000Z',2,'2027-01-05T22:00:00.000Z',10,'5.0000','NPR',2,99]);
 assert.ok(f.queries.some(q=>q.sql.includes('plazo_propio=FALSE')));
 assert.ok(f.queries.some(q=>q.sql.includes('INSERT INTO rutas_historial')&&q.params[4].includes('camión: NPR')));
 assert.ok(f.queries.some(q=>q.sql==='COMMIT'));
});
test('authorization, started route and invalid vehicle/deadline validation',async()=>{
 const scenarios=[
  {options:{warehouse:11},body:{salida:departure,diasRuta:2,tipoCamion:'NPR',cantidadCamiones:1},status:403},
  {options:{started:true,movement:true},body:{salida:departure,diasRuta:2,tipoCamion:'NPR'},status:409},
  {options:{},body:{salida:departure,diasRuta:2,tipoCamion:'FALSO'},status:400},
  {options:{},body:{salida:departure,diasRuta:2,cantidadCamiones:0},status:400},
  {options:{},body:{salida:departure,diasRuta:2,plazo:'2027-01-01T10:00:00-04:00'},status:400}
 ];
 for(const s of scenarios){const f=apiFixture(s.options);assert.equal((await f.request('almacen',s.body)).status,s.status);assert.equal(f.update(),undefined);}
});
test('pre-load incident can complete initial plan; calculated deadline and manager override preserved',async()=>{
 const f=apiFixture({started:true,movement:false});assert.equal((await f.request('almacen',{salida:departure,diasRuta:2,plazo:null,tipoCamion:'750',cantidadCamiones:3})).status,200);
 assert.equal(f.update().params[2],'2027-01-04T13:00:00.000Z');
 const m=apiFixture();assert.equal((await m.request('operaciones',{salida:departure,diasRuta:1,bloqueCbm:'10',tipoCamion:'600',cantidadCamiones:1})).status,200);
 assert.equal(m.update().params[4],10);assert.equal(m.update().params[5],'600');
});
test('warehouse retains deadline when no new limit or days supplied; optional truck fields preserve existing values',async()=>{
 const f=apiFixture({initial:{plazo:'2027-01-08T10:00:00.000Z',tipo_camion:'600',cantidad_camiones:2}});
 assert.equal((await f.request('almacen',{salida:departure,diasRuta:'',plazo:null})).status,200);
 assert.equal(f.update().params[2],'2027-01-08T10:00:00.000Z');assert.equal(f.update().params[5],'600');assert.equal(f.update().params[6],2);
});
function uiFixture(role){
 const ctxState={html:'',modal:null,sends:[]},elements=new Map();let tags=[];
 function node(attrs={}){const events={},o={dataset:{},value:'',addEventListener(k,fn){events[k]=fn},emit(k){return events[k]?.({target:o})}};Object.assign(o,attrs);return o;}
 function parse(html){for(const [tag] of html.matchAll(/<(?:button|input|select|div|details|section)\b[^>]*>/g)){const attr=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]])),o=node(attr);for(const [k,v] of Object.entries(attr))if(k.startsWith('data-'))o.dataset[k.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=v;if(attr.id)elements.set(attr.id,o);tags.push(o);}}
 const page={get innerHTML(){return ctxState.html},set innerHTML(v){ctxState.html=v;elements.clear();tags=[];parse(v)}};
 const document={getElementById(id){return id==='page'?page:elements.get(id)||null},querySelectorAll(sel){const k=sel.match(/\[data-([\w-]+)\]/)?.[1];return k?tags.filter(t=>Object.hasOwn(t.dataset,k.replace(/-([a-z])/g,(_,x)=>x.toUpperCase()))):[];}};
 const route={id:99,nombre:'Ruta de prueba',bloque_cbm:5,envios:0,entregados:0,alertas:0,almacen_id:10,tipo_camion:null,cantidad_camiones:null};
 const ctx=vm.createContext({document,window:{shellHTML:()=>'',renderView:()=>{}},me:()=>({id:1,role}),currentView:'routes',session:{token:'fixture'},VENEZUELA_STATES:['Aragua','Lara'],esc,api:async(path,opts)=>{if(opts?.method){ctxState.sends.push({path,body:JSON.parse(opts.body)});return {id:99}}return path.endsWith('/config')?{almacenes:[{id:10,nombre:'Almacén A'}],plantillas:[],usuarios:[],almacenId:10}:path.endsWith('/candidatos')?[]:path.endsWith('/99')?{ruta:route,items:[],alertas:[],historial:[]}:[route]},openModal:(title,body,footer)=>{ctxState.modal={title,body,footer};parse(body+footer)},closeModal:()=>{},setInterval:()=>0,toast:()=>{},console,downloadCsv:()=>{}});
 const app=readFileSync(join(__dirname,'../public/app.js'),'utf8');for(const line of app.split('\n').filter(l=>/^function (field|selectField)\(/.test(l)))vm.runInContext(line,ctx);
 vm.runInContext(source,ctx);ctx.window.renderView();
 return {ctxState,elements,ready:()=>new Promise(resolve=>setImmediate(resolve)),set(id,value){elements.get(id).value=value}};
}
test('real creation form omits transport fields; warehouse completes its route with vehicle and explicit deadline',async()=>{
 const a=uiFixture('admin');await a.ready();a.elements.get('rtNew').emit('click');
 assert.match(a.ctxState.modal.body,/id="rtCapacity"/);assert.doesNotMatch(a.ctxState.modal.body,/id="rtDeparture"|id="rtDays"|id="rtDue"|id="rtTruck"/);
 a.set('rtName','Ruta Andes');a.set('rtWarehouseId','10');a.set('rtCapacity','5');await a.elements.get('rtSave').onclick();
 assert.deepEqual(a.ctxState.sends[0].body,{plantillaId:'',almacenId:'10',nombre:'Ruta Andes',bloqueCbm:'5'});
 const w=uiFixture('almacen');await w.ready();assert.equal(w.elements.has('rtNew'),false);w.elements.get('rtPlan').emit('click');
 assert.match(w.ctxState.modal.body,/id="rtPlanTruck"/);assert.match(w.ctxState.modal.body,/id="rtPlanDeadline"/);assert.doesNotMatch(w.ctxState.modal.body,/id="rtPlanCapacity"|id="rtPlanWarehouse"/);
 w.set('rtPlanDeparture','2027-01-02T09:00');w.set('rtPlanDays','2');w.set('rtPlanDeadline','2027-01-05T18:00');w.set('rtPlanTruck','NPR');w.set('rtPlanTruckCount','2');await w.elements.get('rtSave').onclick();
 assert.deepEqual(w.ctxState.sends[0].body,{salida:'2027-01-02T09:00:00-04:00',diasRuta:'2',plazo:'2027-01-05T18:00:00-04:00',tipoCamion:'NPR',cantidadCamiones:'2'});
});

test('template name never receives a second numeric suffix; custom name and unique route ID stay intact',async()=>{
 for(const [name,expected] of [['','Prueba 1'],['Ruta Caracas 750','Ruta Caracas 750'],['Ruta Caracas 7','Ruta Caracas 7']]){
  const f=apiFixture({template:{id:5,nombre:'Prueba 1'}});
  const result=await f.request('admin',{plantillaId:5,nombre:name},'POST');
  assert.equal(result.status,200);assert.equal(result.json.id,99);assert.equal(f.insert().params[0],expected);
  assert.ok(!f.queries.some(q=>/COUNT\(\*\).*WHERE plantilla_id/.test(q.sql)));
 }
});
