const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/rutas.js'),'utf8');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function fixture(role='admin'){
 const calls=[],state={html:'',modal:null,focused:'',closed:false},el=new Map();let tags=[];
 function element(attrs={}){
  const events={},o={dataset:{},value:'',checked:false,addEventListener(k,fn){events[k]=fn},emit(k,e={}){return events[k]?.({target:o,...e})},focus(){state.focused=o.dataset.rtState??o.id??''},getAttribute(k){return attrs[k]}};
  Object.assign(o,attrs);
  return o;
 }
 function parse(html){state.html=html;tags=[];el.clear();
  for(const [tag] of html.matchAll(/<(?:button|input|select|div)\b[^>]*>/g)){
   const attr=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
   const o=element(attr);o.tag=tag;for(const [k,v] of Object.entries(attr))if(k.startsWith('data-'))o.dataset[k.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=v;
   if(attr.id)el.set(attr.id,o);tags.push(o);
  }
  // Real controls' values follow their selected option and input value.
  const container=el.get('rtContainer');if(container){const section=html.split('id="rtContainer"')[1].split('</select>')[0];container.value=section.match(/value="([^"]*)" selected/)?.[1]||'';}
 }
 const page={get innerHTML(){return state.html},set innerHTML(v){parse(v)}};
 const document={getElementById(id){if(id==='page')return page;return el.get(id)||null},querySelectorAll(sel){
   const key=sel.match(/\[data-([\w-]+)\]/)?.[1];return key?tags.filter(t=>Object.hasOwn(t.dataset,key.replace(/-([a-z])/g,(_,x)=>x.toUpperCase()))):[];
 }};
 const candidates=[
  {id:1,numero:'001',cliente:'Cliente A',contenedor_id:11,contenedor:'C11',estado:'Aragua',ciudad:'Maracay',cbm_previsto:3.2},
  {id:2,numero:'002',cliente:'Cliente A',contenedor_id:11,contenedor:'C11',estado:'Aragua',ciudad:'Maracay',cbm_previsto:9,cbm_confirmado:1.6},
  {id:3,numero:'003',cliente:'Cliente B',contenedor_id:11,contenedor:'C11',estado:'Aragua',ciudad:'Maracay',cbm_previsto:2},
  {id:4,numero:'004',cliente:'Cliente C',contenedor_id:11,contenedor:'C11',estado:'Lara',ciudad:'Barquisimeto',cbm_previsto:7},
  {id:5,numero:'005',cliente:'Cliente D',contenedor_id:12,contenedor:'C12',estado:'Aragua',ciudad:'Maracay',cbm_previsto:0.1249},
  {id:6,numero:'006',cliente:'Cliente E',estado:'Aragua',ciudad:'',cbm_previsto:null},
  {id:7,numero:'007',cliente:'Cliente F',contenedor_id:12,contenedor:'C12',estado:'Lara',ciudad:'Barquisimeto',cbm_previsto:0}
 ];
 const route={id:99,nombre:'Ruta de prueba',bloque_cbm:5,envios:1,entregados:0,alertas:0};
 const detail={ruta:route,items:[{id:100,numero:'ASIGNADO',cliente:'Cliente asignado',contenedor_id:13,contenedor:'C13',area_destino:'Aragua',ciudad:'Maracay',cbm_previsto:4,estado:'pendiente',activo:true}],alertas:[],historial:[]};
 const context=vm.createContext({document,window:{shellHTML:()=>'',renderView:()=>{}},me:()=>({id:1,role}),currentView:'routes',session:{token:'fixture'},VENEZUELA_STATES:['Aragua','Carabobo','Distrito Capital','Lara','Miranda'],esc,api:async(path,opts)=>{calls.push({path,opts});if(opts?.method&&opts.method!=='GET')throw Error('unexpected write');return path.endsWith('/config')?{almacenes:[],plantillas:[],usuarios:[],almacenId:1}:path.endsWith('/candidatos')?candidates:path.endsWith('/99')?detail:[route]},openModal:(title,body,footer)=>{state.modal={title,body,footer};el.set('rtBlockClose',element({id:'rtBlockClose'}));el.set('closeModal',element({id:'closeModal'}))},closeModal:()=>{state.closed=true},setInterval:()=>0,toast:()=>{},console,downloadCsv:()=>{}});
 vm.runInContext(source,context);
 context.window.renderView();
 const get=(k,v)=>tags.find(t=>t.dataset[k]===v);
 return {state,el,calls,ready:()=>new Promise(resolve=>setImmediate(resolve)),get,buttons:()=>tags.filter(t=>t.dataset.rtBlock),candidates};
}
test('state click filters immediately and block details preserve exact grouping, capacity and source',async()=>{
 const f=fixture();await f.ready();
 assert.match(f.state.html,/Bloques por destino/);
 assert.match(f.state.html,/4,8 m³/);
 assert.match(f.state.html,/0,1249 m³/);
 assert.match(f.state.html,/CBM pendiente:/);
 assert.match(f.state.html,/Excede capacidad/);
 assert.match(f.state.html,/0 m³/);
 assert.equal(f.buttons().length,6); // one assigned + five estimated known groups/blocks
 assert.equal(f.calls.length,4);
 const combined=f.get('rtBlock','2');assert.ok(combined);combined.onclick();
 assert.match(f.state.modal.body,/4,8 m³/);
 assert.match(f.state.modal.body,/001/);assert.match(f.state.modal.body,/002/);
 assert.match(f.state.modal.body,/1,6 m³/);assert.match(f.state.modal.body,/Confirmado/);assert.match(f.state.modal.body,/Previsto/);
 assert.doesNotMatch(f.state.modal.body,/003|004|ASIGNADO/);
 f.el.get('rtBlockClose').emit('click');assert.ok(f.state.closed);
 f.get('rtBlock','1').onclick();assert.match(f.state.modal.body,/ASIGNADO/);assert.doesNotMatch(f.state.modal.body,/001/);
 f.get('rtSelect','1').checked=true;f.get('rtSelect','1').onchange(); // no mutation of persisted rows
 const aragua=f.get('rtState','Aragua');aragua.onclick();
 assert.match(f.state.html,/data-rt-state="Aragua" aria-pressed="true"/);
 assert.doesNotMatch(f.state.html,/data-rt-select="4"|data-rt-select="7"/);
 assert.match(f.state.html,/0 seleccionados/);
 assert.equal(f.calls.length,4,'no API call on state tap');
 f.el.get('rtContainer').value='12';f.el.get('rtCity').value='Maracay';f.get('rtState','Aragua').onclick();
 assert.match(f.state.html,/data-rt-select="5"/);assert.doesNotMatch(f.state.html,/data-rt-select="1"|data-rt-select="6"/);
 f.get('rtBlock','2').onclick();assert.match(f.state.modal.body,/0,1249 m³/);assert.match(f.state.modal.body,/005/);
 assert.ok(f.calls.every(c=>!c.opts||c.opts.method==='GET'));
});
test('warehouse only sees assigned route block, and detail uses read-only existing scoped rows',async()=>{
 const f=fixture('almacen');await f.ready();
 assert.doesNotMatch(f.state.html,/data-rt-state|data-rt-select/);
 assert.equal(f.buttons().length,1);
 f.get('rtBlock','1').onclick();
 assert.match(f.state.modal.body,/ASIGNADO/);assert.doesNotMatch(f.state.modal.body,/001|002|003|004/);
 assert.equal(f.calls.some(c=>c.path.endsWith('/candidatos')),false);
});
