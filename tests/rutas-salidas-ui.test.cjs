const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/rutas.js'),'utf8');
const css=readFileSync(join(__dirname,'../public/rutas.css'),'utf8');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function fixture(role='almacen',extra=[]){
 const calls=[],elements=new Map();let tags=[],html='';
 const routes=[
  {id:1,nombre:'Prueba 1 1',plantilla_nombre:'Prueba 1'},
  {id:7,nombre:'Ruta Caracas 7',plantilla_nombre:'Ruta Caracas'},
  {id:8,nombre:'Ruta Caracas 750',plantilla_nombre:'Ruta Caracas'},
  {id:10,nombre:'Lara 1 2',plantilla_nombre:'Lara 1'},
  {id:11,nombre:'Nombre propio 3 3',plantilla_nombre:'Otra plantilla'},
  ...extra
 ].map(r=>({almacen:'Almacén Prueba',almacen_id:10,envios:0,entregados:0,alertas:0,bloque_cbm:5,salida:'2027-01-06T17:42:00Z',plazo:'2027-01-07T17:43:00Z',...r}));
 function parse(str,onlyRoutes=false){
  if(onlyRoutes)tags=tags.filter(o=>!o.dataset.rtRoute);
  else {tags=[];elements.clear();}
  for(const [tag] of str.matchAll(/<(?:button|input|div|span|section|details|select)\b[^>]*>/g)){
   const attrs=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]])),events={};
   const o={dataset:{},value:attrs.value||'',addEventListener(k,fn){events[k]=fn},emit(k){return events[k]?.({target:o})},focus(){},scrollTop:0,...attrs};
   for(const [k,v] of Object.entries(attrs))if(k.startsWith('data-'))o.dataset[k.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=v;
   if(attrs.id==='rtRouteList'){let inner='';Object.defineProperty(o,'innerHTML',{get(){return inner},set(v){inner=v;parse(v,true)}});}
   if(attrs.id)elements.set(attrs.id,o);tags.push(o);
  }
 }
 const page={get innerHTML(){return html},set innerHTML(v){html=v;parse(v)}};
 const document={getElementById:id=>id==='page'?page:elements.get(id)||null,querySelectorAll(sel){
  const key=sel.match(/\[data-([\w-]+)\]/)?.[1];return key?tags.filter(t=>Object.hasOwn(t.dataset,key.replace(/-([a-z])/g,(_,x)=>x.toUpperCase()))):[];
 }};
 const api=async(path,opts)=>{calls.push({path,opts});if(path.endsWith('/config'))return {almacenes:[{id:10,nombre:'Almacén Prueba'}],almacenId:10,plantillas:[],usuarios:[]};if(path.endsWith('/candidatos'))return [];if(path==='/api/rutas')return routes;const route=routes.find(r=>path.endsWith('/'+r.id));return {ruta:route,items:[],alertas:[],historial:[]};};
 const ctx=vm.createContext({document,window:{shellHTML:()=>'',renderView:()=>{}},me:()=>({id:1,role}),currentView:'routes',session:{token:'fixture'},VENEZUELA_STATES:['Lara','Aragua'],esc,api,setInterval:()=>0,toast:()=>{},console,downloadCsv:()=>{}});
 vm.runInContext(source,ctx);ctx.window.renderView();
 return {page,elements,calls,routes,ready:()=>new Promise(r=>setImmediate(r)),buttons:()=>document.querySelectorAll('[data-rt-route]'),search(q){const el=elements.get('rtRouteSearch');el.value=q;el.emit('input');return elements.get('rtRouteList').innerHTML;}};
}
test('real route renderer fixes legacy duplicated suffix only if it matches its template; shows unique ID and compact plan',async()=>{
 const f=fixture();await f.ready();
 assert.doesNotMatch(f.page.innerHTML,/>Prueba 1 1</);assert.match(f.page.innerHTML,/>Prueba 1</);
 assert.match(f.page.innerHTML,/Salida #1/);assert.match(f.page.innerHTML,/>Ruta Caracas 7</);assert.match(f.page.innerHTML,/>Ruta Caracas 750</);
 assert.match(f.page.innerHTML,/>Lara 1 2</);assert.match(f.page.innerHTML,/>Nombre propio 3 3</);
 assert.match(f.page.innerHTML,/Plan de transporte pendiente/);assert.match(f.page.innerHTML,/Capacidad de bloque/);
 assert.equal(f.routes[0].nombre,'Prueba 1 1');
 assert.doesNotMatch(f.page.innerHTML,/id="rtNew"|id="rtRouteDeadline"/);
});
test('search by name, original name, and exact #ID is local; selected route is loaded using exact ID',async()=>{
 const f=fixture('admin',Array.from({length:1000},(_,i)=>({id:100+i,nombre:'Ruta larga '+(100+i)})));
 await f.ready();const initial=f.calls.length;
 assert.equal(f.buttons().length,1005);assert.match(css,/\.rt-route-list\{[^}]*max-height:420px;overflow:auto/);
 assert.match(f.search('Prueba 1 1'),/>Prueba 1</);assert.equal(f.buttons().length,1);
 assert.match(f.search('#7'),/Ruta Caracas 7/);assert.equal(f.buttons().length,1);assert.equal(f.buttons()[0].dataset.rtRoute,'7');
 assert.equal(f.calls.length,initial);
 await f.buttons()[0].onclick();assert.match(f.page.innerHTML,/Salida #7/);assert.match(f.page.innerHTML,/value="#7"/);
 assert.ok(f.calls.some(c=>c.path==='/api/rutas/7'));assert.ok(f.calls.every(c=>!c.opts||c.opts.method==='GET'));
 assert.match(f.search('sin resultados exactos'),/No hay salidas/);assert.equal(f.buttons().length,0);
 assert.match(f.page.innerHTML,/Salida #7/);assert.equal(f.elements.get('rtRouteCount').textContent,'0 rutas');
});
