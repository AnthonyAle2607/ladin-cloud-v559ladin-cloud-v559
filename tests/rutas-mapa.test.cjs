const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const source=readFileSync(join(__dirname,'../public/rutas.js'),'utf8');
const geo=readFileSync(join(__dirname,'../public/rutas-mapa-geo.js'),'utf8');
const esc=x=>String(x??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function fixture(role='admin'){
 const calls=[],state={html:'',modal:null,focused:'',closed:false},el=new Map();let tags=[];
 function element(attrs={}){
  const events={},o={dataset:{},value:'',checked:false,addEventListener(k,fn){events[k]=fn},emit(k,e={}){return events[k]?.({target:o,...e})},focus(){state.focused=o.dataset.rtState??o.id??''},getAttribute(k){return attrs[k]}};
  Object.assign(o,attrs);
  return o;
 }
 function parse(html){state.html=html;tags=[];el.clear();
  for(const [tag] of html.matchAll(/<(?:button|input|select|div|path|details)\b[^>]*>/g)){
   const attr=Object.fromEntries([...tag.matchAll(/([\w-]+)="([^"]*)"/g)].map(m=>[m[1],m[2]]));
   const o=element(attr);o.tag=tag;for(const [k,v] of Object.entries(attr))if(k.startsWith('data-'))o.dataset[k.slice(5).replace(/-([a-z])/g,(_,x)=>x.toUpperCase())]=v;
   if(tag.startsWith('<details'))o.open=/\sopen[ >]/.test(tag);if(attr.id)el.set(attr.id,o);tags.push(o);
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
  {id:7,numero:'007',cliente:'Cliente F',contenedor_id:12,contenedor:'C12',estado:'Lara',ciudad:'Barquisimeto',cbm_previsto:0},{id:8,numero:'008',cliente:'Cliente G',estado:'Vargas',ciudad:'Maiquetía',cbm_previsto:1.1234},{id:9,numero:'009',cliente:'Cliente H',estado:'Caracas',ciudad:'Caracas',cbm_previsto:0.25},{id:10,numero:'010',cliente:'Cliente I',estado:'',cbm_previsto:0.75}
 ];
 const route={id:99,nombre:'Ruta de prueba',bloque_cbm:5,envios:1,entregados:0,alertas:0};
 const detail={ruta:route,items:[{id:100,numero:'ASIGNADO',cliente:'Cliente asignado',contenedor_id:13,contenedor:'C13',area_destino:'Aragua',ciudad:'Maracay',cbm_previsto:4,estado:'pendiente',activo:true}],alertas:[],historial:[]};
 const context=vm.createContext({document,window:{shellHTML:()=>'',renderView:()=>{}},me:()=>({id:1,role}),currentView:'routes',session:{token:'fixture'},VENEZUELA_STATES:['Amazonas','Anzoátegui','Apure','Aragua','Barinas','Bolívar','Carabobo','Cojedes','Delta Amacuro','Distrito Capital','Falcón','Guárico','La Guaira','Lara','Mérida','Miranda','Monagas','Nueva Esparta','Portuguesa','Sucre','Táchira','Trujillo','Yaracuy','Zulia'],esc,api:async(path,opts)=>{calls.push({path,opts});if(opts?.method&&opts.method!=='GET')throw Error('unexpected write');return path.endsWith('/config')?{almacenes:[],plantillas:[],usuarios:[],almacenId:1}:path.endsWith('/candidatos')?candidates:path.endsWith('/99')?detail:[route]},openModal:(title,body,footer)=>{state.modal={title,body,footer};el.set('rtBlockClose',element({id:'rtBlockClose'}));el.set('closeModal',element({id:'closeModal'}))},closeModal:()=>{state.closed=true},setInterval:()=>0,toast:()=>{},console,downloadCsv:()=>{}});
 vm.runInContext(geo,context);vm.runInContext(source,context);
 context.window.renderView();
 const get=(k,v)=>tags.find(t=>t.dataset[k]===v);
 return {state,el,calls,geometry:context.window.CatayRutaGeo,ready:()=>new Promise(resolve=>setImmediate(resolve)),get,buttons:()=>tags.filter(t=>t.dataset.rtBlock),candidates};
}

function panel(f){return f.state.html.split('id="rtMapPanel"')[1]?.split('</details>')[0]||'';}
test('map uses exact existing planner metrics and filters state, container, city; no writes',async()=>{
 const f=fixture();await f.ready();
 assert.equal(f.geometry.regions.length,25);
 assert.equal(f.geometry.regions.filter(r=>r.filterable).length,24);
 assert.equal((panel(f).match(/data-rt-map-state=/g)||[]).length,24);
 assert.doesNotMatch(panel(f),/data-rt-map-state="Dependencias Federales"/);
 assert.match(panel(f),/CC BY 3.0 IGO/);
 assert.match(panel(f),/data-rt-map-count>10<\/dd>/);
 assert.doesNotMatch(panel(f),/ASIGNADO/);
 assert.match(panel(f),/1 sin CBM conocido/);
 assert.match(panel(f),/1 sin estado cartografiable/);
 const button=f.get('rtMapState','Aragua');button.onclick();
 assert.match(panel(f),/data-rt-map-count>5<\/dd>/);
 assert.match(panel(f),/data-rt-map-volume>6,9249 m³/);
 assert.match(panel(f),/data-rt-map-blocks>3<\/dd>/);
 assert.match(panel(f),/data-rt-map-state="Aragua" role="button" tabindex="0" aria-pressed="true"/);
 assert.match(f.state.html,/data-rt-state="Aragua" aria-pressed="true"/);
 assert.doesNotMatch(f.state.html,/data-rt-select="4"|data-rt-select="7"/);
 assert.equal(f.calls.length,4);
 f.el.get('rtContainer').value='11';f.el.get('rtCity').value='Maracay';
 let prevented=false;
 f.get('rtMapState','Aragua').onkeydown({key:'Enter',preventDefault(){prevented=true}});
 assert.ok(prevented);assert.match(panel(f),/data-rt-map-volume>6,8 m³/);assert.match(panel(f),/Confirmado: 1,6 m³/);assert.match(panel(f),/Previsto utilizado: 5,2 m³/);assert.match(panel(f),/data-rt-map-blocks>2<\/dd>/);
 assert.match(f.state.html,/data-rt-select="1"/);assert.doesNotMatch(f.state.html,/data-rt-select="5"/);
 f.get('rtSelect','1').checked=true;f.get('rtSelect','1').onchange();
 assert.match(panel(f),/solo tu selección manual/);assert.match(panel(f),/data-rt-map-count>3<\/dd>/);
 assert.match(f.state.html,/1 seleccionados/);
 const map=f.el.get('rtMapPanel');map.open=false;map.emit('toggle');
 f.get('rtState','Carabobo').onclick();
 assert.match(f.state.html,/id="rtMapPanel"\s*>/);assert.match(panel(f),/data-rt-map-count>0<\/dd>/);assert.match(f.state.html,/0 seleccionados/);
 f.el.get('rtContainer').value='12';f.el.get('rtCity').value='Barquisimeto';f.get('rtMapState','Lara').onclick();
 assert.match(panel(f),/data-rt-map-volume>0 m³/);assert.match(panel(f),/data-rt-map-count>1<\/dd>/);assert.doesNotMatch(panel(f),/sin CBM conocido<\/span>/);
 assert.ok(f.calls.every(c=>!c.opts||c.opts.method==='GET'));
});
test('canonical map alias and text state stay synchronized; missing state is retained under all',async()=>{
 const f=fixture();await f.ready();
 f.get('rtMapState','La Guaira').onclick();
 assert.match(f.state.html,/data-rt-state="La Guaira" aria-pressed="true"/);
 assert.match(f.state.html,/data-rt-select="8"/);
 assert.match(panel(f),/data-rt-map-volume>1,1234 m³/);
 f.get('rtState','Distrito Capital').onclick();
 assert.match(panel(f),/data-rt-map-state="Distrito Capital" role="button" tabindex="0" aria-pressed="true"/);
 assert.match(f.state.html,/data-rt-select="9"/);
 f.get('rtMapReset','').onclick();assert.match(f.state.html,/data-rt-client="mark:10"/);
 assert.match(panel(f),/1 sin estado cartografiable/);
});
test('warehouse is not given map or unassigned candidate data',async()=>{
 const f=fixture('almacen');await f.ready();assert.doesNotMatch(f.state.html,/rtMapPanel|data-rt-map-state|data-rt-state|data-rt-select/);assert.ok(f.calls.every(c=>!c.path.endsWith('/candidatos')));
});
