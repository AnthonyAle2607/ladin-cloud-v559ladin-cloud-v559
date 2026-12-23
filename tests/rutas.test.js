'use strict';
// Base efímera propia: nunca lee data.env ni requiere arrancar server.js / seed.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { Pool } = require('pg');
const express = require('express');
const path = require('node:path');
const rutas = require('../rutas');
let pool, server, base, container;
const fixture = `
 CREATE TABLE usuarios(id SERIAL PRIMARY KEY,nombre TEXT,rol TEXT,activo BOOLEAN DEFAULT TRUE);
 CREATE TABLE clientes(id SERIAL PRIMARY KEY,nombre TEXT,telefono TEXT);
 CREATE TABLE contenedores(id SERIAL PRIMARY KEY,numero TEXT,fecha_estimada DATE);
 CREATE TABLE etiquetas(id SERIAL PRIMARY KEY,numero TEXT,cliente_id INTEGER REFERENCES clientes(id),contenedor_id INTEGER REFERENCES contenedores(id),area_destino TEXT,tipo_mercancia TEXT,cbm_packing_list NUMERIC,tiene_subetiquetas BOOLEAN DEFAULT FALSE,etiqueta_padre_id INTEGER REFERENCES etiquetas(id));
 INSERT INTO usuarios(nombre,rol) VALUES('Admin','admin'),('Operaciones','operaciones'),('Almacén A','almacen'),('Almacén B','almacen'),('Asesora','asesora');
 INSERT INTO clientes(nombre,telefono) VALUES('Cliente de prueba','04140000000');
 INSERT INTO contenedores(numero,fecha_estimada) VALUES('DICIEMBRE','2026-12-10'),('ENERO','2027-01-10');
 INSERT INTO etiquetas(numero,cliente_id,contenedor_id,area_destino,cbm_packing_list) SELECT 'SM-'||n,1,CASE WHEN n=6 THEN 2 ELSE 1 END,'Miranda',2 FROM generate_series(1,8) n;
 UPDATE etiquetas SET tiene_subetiquetas=TRUE WHERE id=7;
 UPDATE etiquetas SET etiqueta_padre_id=7 WHERE id=8;
`;
async function request(url, user=1, method='GET', body) {
 const r = await fetch(base+'/api'+url,{method,headers:{'Content-Type':'application/json','x-test-user':String(user)},body:body===undefined?undefined:JSON.stringify(body)});
 return { status:r.status, data:await r.json() };
}
async function ok(url,user=1,method='GET',body) { const r=await request(url,user,method,body);assert.equal(r.status,200,JSON.stringify(r));return r.data; }
before(async()=>{
 container='catay-rutas-test-'+process.pid;
 execFileSync('docker',['run','--rm','-d','--name',container,'-e','POSTGRES_PASSWORD=rutas-test-local','-p','127.0.0.1::5432','postgres:16-alpine'],{stdio:'pipe'});
 const mapping=execFileSync('docker',['port',container,'5432/tcp'],{encoding:'utf8'}).trim();
 pool=new Pool({host:'127.0.0.1',port:Number(mapping.split(':').pop()),user:'postgres',password:'rutas-test-local',database:'postgres'});
 for(let i=0;i<40;i++){try{await pool.query('SELECT 1');break;}catch(e){if(i===39)throw e;await new Promise(r=>setTimeout(r,250));}}
 await pool.query(fixture);await rutas.ensureSchema(pool);await rutas.ensureSchema(pool);
 const app=express();app.use(express.json());
 const auth=async(req,res,next)=>{const user=(await pool.query('SELECT * FROM usuarios WHERE id=$1',[Number(req.headers['x-test-user']||1)])).rows[0];if(!user)return res.status(401).json({error:'No autorizado'});req.user=user;if(!rutas.accesoOperativo(user,req.method,req.originalUrl))return res.status(403).json({error:'No autorizado'});next();};
 rutas.registrar(app,{db:pool,auth});
 app.get('/api/bootstrap',auth,(req,res)=>res.json({users:[{id:'u'+req.user.id,name:req.user.nombre,role:req.user.rol}],clients:[],containers:[],labels:[],reminders:[],history:[],complaints:[],teamNotes:[]}));
 app.get('/api/private-test',auth,(req,res)=>res.json({ok:true}));
 app.use(express.static(path.join(__dirname,'../public')));
 server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise(r=>server.close(r));if(pool)await pool.end();if(container)execFileSync('docker',['rm','-f',container],{stdio:'pipe'});});
let r1,r2,item1,item2;
test('configuración, roles y salidas repetidas',async()=>{
 assert.equal((await request('/rutas',5)).status,403);
 assert.equal((await request('/private-test',2)).status,403);
 const a=await ok('/rutas/almacenes',1,'POST',{nombre:'Almacén Caracas'}),b=await ok('/rutas/almacenes',1,'POST',{nombre:'Almacén Valencia'});
 await ok('/rutas/usuarios/3/almacen',1,'PUT',{almacenId:a.id});await ok('/rutas/usuarios/4/almacen',1,'PUT',{almacenId:b.id});
 assert.equal((await request('/rutas/plantillas',3,'POST',{nombre:'Prohibida',estados:['Miranda']})).status,403);
 const p=await ok('/rutas/plantillas',2,'POST',{nombre:'Miranda',estados:['Miranda']});
 const payload={plantillaId:p.id,almacenId:a.id,salida:'2026-12-01T08:00:00-04:00',plazo:'2026-12-02T18:00:00-04:00'};
 r1=await ok('/rutas',2,'POST',payload);r2=await ok('/rutas',2,'POST',payload);
 assert.equal(r1.nombre,'Miranda 1');assert.equal(r2.nombre,'Miranda 2');
 assert.equal((await request('/rutas/'+r1.id,4)).status,403);assert.equal((await ok('/rutas',4)).length,0);
 assert.equal((await ok('/rutas/config',3)).usuarios.length,0);
});
test('ruta sin campos obligatorios y plantilla borrable sin afectar histórico',async()=>{
 const p=await ok('/rutas/plantillas',2,'POST',{nombre:'Borrable',estados:['Miranda']});
 await ok('/rutas/plantillas/'+p.id,2,'DELETE',{});
 const used=(await ok('/rutas/config',2)).plantillas.find(x=>x.nombre==='Miranda');
 assert.equal((await request('/rutas/plantillas/'+used.id,2,'DELETE',{})).status,409);
 const route=await ok('/rutas',2,'POST',{nombre:'Andes',bloqueCbm:10,tipoCamion:'NPR',cantidadCamiones:2});
 assert.equal(route.salida,null);assert.equal(route.plazo,null);assert.equal(route.plantilla_id,null);
 assert.equal(Number(route.bloque_cbm),10);assert.equal(route.cantidad_camiones,2);
 const a=(await ok('/rutas/config',2)).almacenes[0];
 await ok('/rutas/'+route.id+'/plan',2,'PUT',{almacenId:a.id,salida:'2027-01-01T08:00:00-04:00',diasRuta:2});
 const d=await ok('/rutas/'+route.id,2);assert.equal(new Date(d.ruta.plazo).toISOString(),'2027-01-03T12:00:00.000Z');
 await ok('/rutas/'+r2.id+'/plan',2,'PUT',{almacenId:a.id,salida:'2026-12-01T08:00:00-04:00',diasRuta:'',bloqueCbm:10,tipoCamion:'750',cantidadCamiones:2});
 const legacy=await ok('/rutas/'+r2.id,2);assert.equal(new Date(legacy.ruta.plazo).toISOString(),'2026-12-02T22:00:00.000Z');assert.equal(Number(legacy.ruta.bloque_cbm),10);assert.equal(legacy.ruta.tipo_camion,'750');
});
test('ETA año/mes, familias y destino independiente',async()=>{
 const dec=await ok('/rutas/candidatos?eta=2026-12',2),jan=await ok('/rutas/candidatos?eta=2027-01',2);
 assert(!dec.some(c=>c.id===7||c.id===6));assert(dec.some(c=>c.id===8));assert.deepEqual(jan.map(c=>c.id),[6]);
 assert.equal((await request('/rutas/candidatos?eta=2026-99',2)).status,400);
 assert.equal((await request('/rutas/'+r1.id+'/asignaciones',2,'POST',{etiquetaIds:[1]})).status,400);
 for(let n=1;n<=8;n++)await ok('/rutas/destinos/'+n,2,'PUT',{estado:'Miranda',ciudad:'Los Teques',direccion:'Dirección '+n});
 assert.equal((await request('/rutas/'+r1.id+'/asignaciones',2,'POST',{etiquetaIds:[7]})).status,400);
});
test('asignación atómica y exclusión concurrente',async()=>{
 await ok('/rutas/'+r1.id+'/asignaciones',2,'POST',{etiquetaIds:[1,2]});
 assert.equal((await request('/rutas/'+r2.id+'/asignaciones',2,'POST',{etiquetaIds:[3,1]})).status,409);
 assert.equal((await pool.query('SELECT id FROM rutas_items WHERE etiqueta_id=3')).rows.length,0);
 const result=await Promise.all([request('/rutas/'+r1.id+'/asignaciones',2,'POST',{etiquetaIds:[3]}),request('/rutas/'+r2.id+'/asignaciones',2,'POST',{etiquetaIds:[3]})]);
 assert.deepEqual(result.map(r=>r.status).sort(),[200,409]);
 assert.equal((await request('/rutas/destinos/1',2,'PUT',{estado:'Miranda',ciudad:'Otra',direccion:'Cambio'})).status,409);
 await assert.rejects(pool.query("UPDATE etiquetas SET area_destino='Carabobo' WHERE id=1"), /Rutas:/);
 await assert.rejects(pool.query("INSERT INTO etiquetas(numero,cliente_id,etiqueta_padre_id) VALUES('ILEGAL',1,1)"), /Rutas:/);
 const d=await ok('/rutas/'+r1.id,3);item1=d.items.find(i=>i.etiqueta_id===1);item2=d.items.find(i=>i.etiqueta_id===2);
});
test('recepción obligatoria, alcance de almacén, versión y entrega',async()=>{
 assert.equal((await request('/rutas/items/'+item1.id+'/recepcion',4,'POST',{cbm:2})).status,403);
 assert.equal((await request('/rutas/items/'+item1.id+'/estado',3,'PUT',{estado:'cargada',version:1})).status,409);
 assert.equal((await request('/rutas/items/'+item1.id+'/recepcion',3,'POST',{cbm:''})).status,400);
 await ok('/rutas/items/'+item1.id+'/recepcion',3,'POST',{cbm:0});
 await ok('/rutas/items/'+item1.id+'/estado',3,'PUT',{estado:'cargada',version:1});
 assert.equal((await request('/rutas/items/'+item1.id+'/estado',3,'PUT',{estado:'retirada',version:1})).status,409);
 await ok('/rutas/items/'+item1.id+'/estado',3,'PUT',{estado:'en_camino',version:2});
 await ok('/rutas/items/'+item1.id+'/estado',3,'PUT',{estado:'entregada',version:3});
 const d=await ok('/rutas/'+r1.id,3);assert(!d.items.find(i=>i.id===item1.id).activo);
 assert(d.historial.some(h=>h.accion==='entregada'&&h.usuario==='Almacén A'));
 assert.equal((await request('/rutas/'+r2.id+'/asignaciones',2,'POST',{etiquetaIds:[1]})).status,409);
});
test('alarmas manuales y de vencimiento, cron autenticado e idempotencia',async()=>{
 assert.equal((await request('/rutas/items/'+item2.id+'/estado',3,'PUT',{estado:'no_llego',version:1})).status,400);
 await ok('/rutas/items/'+item2.id+'/estado',3,'PUT',{estado:'no_llego',nota:'No estaba en el camión',version:1});
 await rutas.revisarVencimientos(pool);await rutas.revisarVencimientos(pool);
 const d=await ok('/rutas/'+r1.id,2),alerts=d.alertas.filter(a=>a.item_id===item2.id&&!a.resuelta_en);
 assert.equal(alerts.filter(a=>a.tipo==='no_llego').length,1);assert.equal(alerts.filter(a=>a.tipo==='vencimiento').length,1);
 assert.equal((await request('/rutas/alertas/'+alerts[0].id+'/resolver',3,'PUT',{motivo:'No autorizado'})).status,403);
 await ok('/rutas/alertas/'+alerts[0].id+'/resolver',2,'PUT',{motivo:'Operaciones verifica el envío'});
 await rutas.revisarVencimientos(pool);assert.equal((await pool.query('SELECT id FROM rutas_alertas WHERE item_id=$1',[item2.id])).rows.length,2);
 assert.equal((await request('/cron/rutas')).status,401);process.env.CRON_SECRET='prueba-cron-local';
 assert.equal((await fetch(base+'/api/cron/rutas',{headers:{Authorization:'Bearer prueba-cron-local'}})).status,200);
 delete process.env.CRON_SECRET;
});
test('plazo individual, herencia y conservación de incidencias',async()=>{
 await ok('/rutas/items/'+item2.id+'/plazo',2,'PUT',{plazo:'2027-01-12T12:00:00-04:00',motivo:'Entrega acordada'});
 await ok('/rutas/'+r1.id+'/plazo',2,'PUT',{plazo:'2027-01-10T12:00:00-04:00',motivo:'Nueva salida'});
 let d=await ok('/rutas/'+r1.id,2);assert.equal(new Date(d.items.find(i=>i.id===item2.id).plazo).toISOString(),'2027-01-12T16:00:00.000Z');
 await ok('/rutas/items/'+item2.id+'/plazo',2,'PUT',{plazo:null,motivo:'Heredar ruta'});
 d=await ok('/rutas/'+r1.id,2);assert.equal(new Date(d.items.find(i=>i.id===item2.id).plazo).toISOString(),'2027-01-10T16:00:00.000Z');
 assert.equal((await request('/rutas/items/'+item2.id,2,'DELETE',{motivo:'Ya tiene incidencia'})).status,409);
 await ok('/rutas/items/'+item2.id+'/recepcion',3,'POST',{cbm:1.5});
 d=await ok('/rutas/'+r1.id,3);
 await ok('/rutas/items/'+item2.id+'/estado',3,'PUT',{estado:'cargada',version:d.items.find(i=>i.id===item2.id).version});
});
test('desasignación libera el envío sin borrar el historial',async()=>{
 const row=(await pool.query('SELECT * FROM rutas_items WHERE etiqueta_id=3')).rows[0];
 await ok('/rutas/items/'+row.id,2,'DELETE',{motivo:'Cambio de camión'});
 assert((await ok('/rutas/candidatos',2)).some(c=>c.id===3));
 await ok('/rutas/'+r2.id+'/asignaciones',2,'POST',{etiquetaIds:[3]});
 const history=(await pool.query('SELECT * FROM rutas_items WHERE etiqueta_id=3 ORDER BY id')).rows;
 assert.equal(history.length,2);assert.equal(history[0].estado,'desasignada');assert.equal(history[1].activo,true);
});
test('recepción e incidencias sin plan, movimiento solo después de completar fechas',async()=>{
 const a=(await ok('/rutas/config',2)).almacenes.find(x=>x.nombre==='Almacén Caracas');
 const label=(await pool.query("INSERT INTO etiquetas(numero,cliente_id,contenedor_id,area_destino,cbm_packing_list) VALUES('QA-PLAN',1,1,'Miranda',1.9) RETURNING id")).rows[0];
 await ok('/rutas/destinos/'+label.id,2,'PUT',{estado:'Miranda',ciudad:'Los Teques',direccion:'Prueba'});
 const r=await ok('/rutas',2,'POST',{nombre:'QA sin plan',almacenId:a.id});
 await ok('/rutas/'+r.id+'/asignaciones',2,'POST',{etiquetaIds:[label.id]});
 let d=await ok('/rutas/'+r.id,3), item=d.items[0];
 await ok('/rutas/items/'+item.id+'/recepcion',3,'POST',{cbm:1.9});
 const carga=await request('/rutas/items/'+item.id+'/estado',3,'PUT',{estado:'cargada',version:item.version});
 assert.equal(carga.status,409);assert.match(carga.data.error,/Completa la salida y el plazo/);
 await ok('/rutas/items/'+item.id+'/estado',3,'PUT',{estado:'novedad',nota:'Incidencia antes de carga',version:item.version});
 await ok('/rutas/'+r.id+'/plan',3,'PUT',{salida:'2027-01-03T08:00:00-04:00',diasRuta:2});
 d=await ok('/rutas/'+r.id,3);item=d.items[0];assert.equal(new Date(item.plazo).toISOString(),'2027-01-05T12:00:00.000Z');
 await ok('/rutas/items/'+item.id+'/estado',3,'PUT',{estado:'cargada',version:item.version});
 assert.equal((await request('/rutas/'+r.id+'/plan',3,'PUT',{salida:'2027-01-04T08:00:00-04:00',diasRuta:2})).status,409);
});
test('pantalla real con API PostgreSQL: planificación, móvil y almacén restringido',async()=>{
 const {chromium}=require('playwright');const browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'msedge',headless:true});
 try{
  const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',async route=>{const u=new URL(route.request().url());if(u.pathname.startsWith('/api/rutas')||u.pathname==='/api/bootstrap')return route.continue();return route.fulfill({json:[]});});
  await page.goto(base);await page.evaluate(async()=>{session={userId:'u1',token:'test'};await loadRemote();mount();currentView='routes';renderView();});
  await page.waitForSelector('#rtRoot');assert.equal(await page.getByRole('heading',{name:'Rutas de entrega',exact:true}).count(),1);
  await page.locator('#rtConfig').click();await page.locator('#rtTemplate').click();await page.locator('#rtTemplateName').fill('Carabobo');await page.locator('input[name=rtZone][value=Carabobo]').check();await page.locator('#rtSave').click();await page.waitForSelector('#modal.show',{state:'hidden'});
  assert((await ok('/rutas/config')).plantillas.some(p=>p.nombre==='Carabobo'));
  await page.locator('#rtNew').click();await page.locator('#rtName').fill('Miranda navegador');await page.locator('#rtDeparture').fill('2027-01-10T08:00');await page.locator('#rtDue').fill('2027-01-10T18:00');
  await page.locator('#rtTemplateId').selectOption({label:'Miranda'});await page.locator('#rtWarehouseId').selectOption({label:'Almacén Caracas'});await page.locator('#rtSave').click();await page.waitForSelector('#modal.show',{state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('.rt-route[aria-pressed=true] strong')?.textContent==='Miranda navegador');
  await page.locator('[data-rt-select="4"]').check();await page.locator('#rtAssign').click();await page.waitForSelector('.rt-item [data-rt-receive]');
  await page.locator('.rt-item [data-rt-receive]').click();await page.locator('#rtCbm').fill('1.25');await page.locator('#rtSave').click();await page.waitForFunction(()=>document.querySelector('.rt-item')?.textContent.includes('1,25 m³'));
  for(const [value,label] of [['cargada','Cargada'],['en_camino','En camino'],['entregada','Entregada']]){
   await page.locator('.rt-item [data-rt-status]').click();await page.locator('#rtStatus').selectOption(value);await page.locator('#rtSave').click();
   await page.waitForFunction(label=>document.querySelector('.rt-item .rt-pill')?.textContent===label,label);
  }
  assert.equal(await page.locator('.rt-item [data-rt-status]').count(),0);
  const shotDir=path.join(__dirname,'../scratch/rutas');require('node:fs').mkdirSync(shotDir,{recursive:true});
  await page.evaluate(()=>{window.scrollTo(0,0);document.querySelector('.toast')?.classList.remove('show')});
  await page.screenshot({path:path.join(shotDir,'panel-escritorio.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.evaluate(()=>window.scrollTo(0,0));
  await page.screenshot({path:path.join(shotDir,'panel-movil.png'),fullPage:true});
  await page.setExtraHTTPHeaders({'x-test-user':'4'});await page.evaluate(async()=>{session={userId:'u4',token:'test'};await loadRemote();mount();renderView();});await page.waitForSelector('#rtRoot');
  assert.equal(await page.locator('#rtNew').count(),0);assert.equal(await page.locator('#rtAssign').count(),0);assert.equal(await page.locator('.rt-route').count(),0);
  assert.equal(await page.locator('.nav [data-view]').count(),1);assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});
