'use strict';
const {test,before,after}=require('node:test');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const crypto=require('node:crypto');
const {Pool}=require('pg');
const express=require('express');
const path=require('node:path');
const fs=require('node:fs');
const fcl=require('../fcl'),billing=require('../facturacion'),routes=require('../rutas'),reasignacion=require('../reasignacion');
let pool,server,base,container;
const intId=v=>{const n=Number(String(v||'').replace(/^[a-z]+/i,''));return Number.isInteger(n)&&n>0?n:null;};
async function req(url,user=1,method='GET',body){const r=await fetch(base+'/api'+url,{method,headers:{'Content-Type':'application/json','x-test-user':String(user)},body:body===undefined?undefined:JSON.stringify(body)});return {status:r.status,data:await r.json()};}
async function ok(url,user=1,method='GET',body){const r=await req(url,user,method,body);assert(r.status>=200&&r.status<300,JSON.stringify(r));return r.data;}
before(async()=>{
 container='catay-fcl-test-'+process.pid;
 execFileSync('docker',['run','--rm','-d','--name',container,'-e','POSTGRES_PASSWORD=fcl-test-local','-p','127.0.0.1::5432','postgres:16-alpine'],{stdio:'pipe'});
 const port=Number(execFileSync('docker',['port',container,'5432/tcp'],{encoding:'utf8'}).trim().split(':').pop());
 pool=new Pool({host:'127.0.0.1',port,user:'postgres',password:'fcl-test-local',database:'postgres'});
 for(let i=0;i<40;i++){try{await pool.query('SELECT 1');break;}catch(e){if(i===39)throw e;await new Promise(r=>setTimeout(r,250));}}
 await pool.query(`CREATE TABLE usuarios(id SERIAL PRIMARY KEY,nombre TEXT,email TEXT,rol TEXT,activo BOOLEAN DEFAULT TRUE,codigo_asesora TEXT);
 CREATE TABLE clientes(id SERIAL PRIMARY KEY,nombre TEXT,apellido TEXT,codigo_cliente TEXT,telefono TEXT,asesora_id INTEGER REFERENCES usuarios(id),fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
 CREATE TABLE historial(id SERIAL PRIMARY KEY,usuario_id INTEGER,accion TEXT,tabla_afectada TEXT,registro_id INTEGER,descripcion TEXT);
 CREATE TABLE contenedores(id SERIAL PRIMARY KEY,numero TEXT,fecha_estimada DATE,fecha_llegada DATE);
 CREATE TABLE etiquetas(id SERIAL PRIMARY KEY,numero TEXT,cliente_id INTEGER REFERENCES clientes(id),asesora_id INTEGER REFERENCES usuarios(id),tipo_mercancia TEXT,costo_cliente_usd NUMERIC(12,2),etiqueta_padre_id INTEGER REFERENCES etiquetas(id),cajas_en_china INTEGER,cajas_packing_list INTEGER,cbm_real_china NUMERIC(12,3),cbm_packing_list NUMERIC(12,3),fecha_creacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP,fecha_actualizacion TIMESTAMP DEFAULT CURRENT_TIMESTAMP);
 INSERT INTO usuarios(nombre,rol,codigo_asesora) VALUES('Admin','admin',NULL),('Asesora Uno','asesora','ASE-001'),('Asesora Dos','asesora','ASE-002'),('Operaciones','operaciones',NULL),('Almacén','almacen',NULL);
 INSERT INTO clientes(nombre,apellido,codigo_cliente,telefono,asesora_id) VALUES('Cliente','Prueba','CCCN-G-0001','04140000000',2);
 INSERT INTO contenedores(numero,fecha_estimada) VALUES('FCL-TEST','2027-01-10');`);
 await billing.ensureSchema(pool);await fcl.ensureSchema(pool);await fcl.ensureSchema(pool);
 await pool.query("INSERT INTO comision_reglas(tipo,valor) VALUES('porcentaje_total',10)");
 const app=express();app.use(express.json());
 const auth=async(req,res,next)=>{req.user=(await pool.query('SELECT * FROM usuarios WHERE id=$1',[Number(req.headers['x-test-user']||1)])).rows[0];if(!req.user)return res.status(401).json({error:'No autorizado'});if(!routes.accesoOperativo(req.user,req.method,req.originalUrl))return res.status(403).json({error:'No autorizado'});next();};
 billing.registrar(app,{db:pool,auth,intId,logAction:async()=>{},JWT_SECRET:'test-local-not-a-production-key-1234'});fcl.registrar(app,{db:pool,auth}); reasignacion.registrar(app,{db:pool,auth,intId});
 app.get('/api/bootstrap',auth,async(req,res)=>res.json({users:(await pool.query('SELECT * FROM usuarios')).rows.map(u=>({id:'u'+u.id,name:u.nombre,role:u.rol,active:u.activo,advisorCode:u.codigo_asesora})),clients:[],containers:[],labels:[],reminders:[],history:[],complaints:[],teamNotes:[]}));
 app.use(express.static(path.join(__dirname,'../public')));server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));base='http://127.0.0.1:'+server.address().port;
});
after(async()=>{if(server)await new Promise(r=>server.close(r));if(pool)await pool.end();if(container)execFileSync('docker',['rm','-f',container],{stdio:'pipe'});});
const payload=tipo=>({clienteId:1,asesoraId:2,contenedorId:1,eta:'2027-01-10',destino:'Miranda · Los Teques',tipo,notas:'Operación de prueba'});
const invoice=(version=1)=>({version,solicitud:crypto.randomUUID(),fecha:'2026-12-04',precioCarga:'2500',precioNacionalizacion:'1200'});
let ops={},invoices={};
test('alta FCL y permisos sin comisión anticipada',async()=>{
 assert.equal((await req('/fcl',5)).status,403);assert.equal((await req('/fcl',2,'POST',payload('carga'))).status,403);
 assert.equal((await req('/fcl',1,'POST',{...payload('carga'),tipo:'otro'})).status,400);
 assert.equal((await req('/fcl',1,'POST',{...payload('carga'),eta:'2026-02-30'})).status,400);
 assert.equal((await req('/fcl',1,'POST',{...payload('carga'),asesoraId:4})).status,400);
 for(const type of Object.keys(fcl.TIPOS))ops[type]=await ok('/fcl',4,'POST',payload(type));
 assert.equal((await pool.query('SELECT * FROM comisiones')).rows.length,0);
 assert.equal((await ok('/fcl',3)).length,0);assert.equal((await req('/fcl/'+ops.carga.id,3)).status,403);
 assert.equal((await req('/fcl/'+ops.carga.id+'/facturar',4,'POST',invoice())).status,403);
});
test('comisiones exactas 50/100/150 al facturar, precio independiente y asesor histórico',async()=>{
 assert.deepEqual(fcl.TARIFAS,{carga:50,nacionalizacion:100,ambos:150});
 await pool.query('UPDATE clientes SET asesora_id=3 WHERE id=1');
 for(const [type,op] of Object.entries(ops)){
  const b=invoice();invoices[type]=await ok('/fcl/'+op.id+'/facturar',1,'POST',b);
  assert.equal(invoices[type].commission,fcl.TARIFAS[type]);
  const again=await ok('/fcl/'+op.id+'/facturar',1,'POST',b);assert.equal(again.id,invoices[type].id);assert(again.repeated);
  assert.equal((await req('/fcl/'+op.id+'/facturar',1,'POST',{...b,fecha:'2026-12-05'})).status,409);
  assert.equal((await req('/fcl/'+op.id+'/facturar',1,'POST',invoice())).status,409);
  const c=(await pool.query('SELECT * FROM comisiones WHERE factura_id=$1',[invoices[type].id])).rows[0];assert.equal(Number(c.monto),fcl.TARIFAS[type]);assert.equal(c.asesora_id,2);
  const detail=await ok('/facturas/'+invoices[type].id);assert.equal(detail.shipping,'FCL');assert.equal(detail.items.length,type==='ambos'?2:1);assert.equal(detail.total,type==='ambos'?3700:type==='carga'?2500:1200);
 }
 assert.equal((await pool.query('SELECT * FROM facturas')).rows.length,3);
 const op=(await ok('/fcl/'+ops.carga.id)).operacion;
 assert.equal((await req('/fcl/'+op.id,1,'PUT',{...payload('ambos'),version:op.version})).status,409);
});
test('facturación simultánea no duplica factura ni comisión',async()=>{
 const op=await ok('/fcl',1,'POST',payload('ambos'));
 const b=invoice(),rs=await Promise.all([req('/fcl/'+op.id+'/facturar',1,'POST',b),req('/fcl/'+op.id+'/facturar',1,'POST',b)]);
 assert(rs.every(r=>r.status===200));assert.equal(rs[0].data.id,rs[1].data.id);
 assert.equal((await pool.query('SELECT * FROM fcl_emisiones WHERE operacion_id=$1',[op.id])).rows.length,1);
 const op2=await ok('/fcl',1,'POST',payload('carga'));
 const two=await Promise.all([req('/fcl/'+op2.id+'/facturar',1,'POST',invoice()),req('/fcl/'+op2.id+'/facturar',1,'POST',invoice())]);assert.deepEqual(two.map(r=>r.status).sort(),[200,409]);
});
test('precios inválidos y fallo tardío revierten factura, líneas y comisión',async()=>{
 const op=await ok('/fcl',1,'POST',payload('ambos'));
 assert.equal((await req('/fcl/'+op.id+'/facturar',1,'POST',{...invoice(),precioCarga:'-1'})).status,400);
 assert.equal((await req('/fcl/'+op.id+'/facturar',1,'POST',{...invoice(),precioCarga:'100.001'})).status,400);
 const count=async()=>Number((await pool.query('SELECT COUNT(*) AS n FROM facturas')).rows[0].n);
 const beforeCount=await count();
 await pool.query(`ALTER TABLE fcl_emisiones ADD CONSTRAINT test_rollback CHECK (operacion_id <> ${op.id})`);
 const original=console.error;console.error=()=>{};
 try{assert.equal((await req('/fcl/'+op.id+'/facturar',1,'POST',invoice())).status,500);}finally{console.error=original;await pool.query('ALTER TABLE fcl_emisiones DROP CONSTRAINT test_rollback');}
 assert.equal(await count(),beforeCount);
 assert.equal((await pool.query('SELECT factura_id FROM fcl_emisiones WHERE operacion_id=$1',[op.id])).rows.length,0);
 assert.equal((await ok('/fcl/'+op.id)).operacion.version,1);
 const emitted=await ok('/fcl/'+op.id+'/facturar',1,'POST',{...invoice(),commission:99999});assert.equal(emitted.commission,150);
});
test('reportes desglosados, recálculo excluye FCL y conserva comisión general',async()=>{
 const generic=await ok('/facturas',1,'POST',{clientId:'c1',date:'2026-12-04',items:[{description:'Servicio general',cbm:1,seaRate:200}]});
 assert.equal(generic.commission,null);
 assert.equal((await pool.query('SELECT id FROM comisiones WHERE factura_id=$1',[generic.id])).rows.length,0);
 // Una comisión general histórica se sigue pudiendo recalcular.
 await pool.query("INSERT INTO comisiones(factura_id,asesora_id,cliente_id,base,regla,tasa,monto) VALUES($1,2,1,200,'porcentaje_total',10,20)",[generic.id]);
 const before=(await pool.query("SELECT id,monto,regla FROM comisiones WHERE regla LIKE 'fcl_%' ORDER BY id")).rows;
 await pool.query('UPDATE comision_reglas SET valor=20');
 const recalculated=await ok('/comisiones/recalcular',1,'POST');assert.equal(recalculated.recalculated,1);
 assert.deepEqual((await pool.query("SELECT id,monto,regla FROM comisiones WHERE regla LIKE 'fcl_%' ORDER BY id")).rows,before);
 assert.equal(Number((await pool.query('SELECT monto FROM comisiones WHERE factura_id=$1',[generic.id])).rows[0].monto),40);
 const report=await ok('/comisiones');assert(report.byType.some(t=>t.type==='fcl_carga'&&t.generated>0));assert(report.byType.some(t=>t.type==='fcl_nacionalizacion'&&t.generated>0));
 assert.equal(report.byType.reduce((n,t)=>n+t.generated,0),report.totals.generated);
 const combined=report.items.find(c=>c.invoiceId===invoices.ambos.id);assert.deepEqual(combined.components.map(p=>p.amount),[50,100]);
 const own=await ok('/comisiones?asesora=u3',2);assert(own.items.every(c=>c.advisorId==='u2'));
});
test('anulación y reemisión conservan historial y comisiones pagadas',async()=>{
 const c=(await pool.query('SELECT id FROM comisiones WHERE factura_id=$1',[invoices.carga.id])).rows[0];
 await ok('/comisiones/pagar',1,'POST',{ids:[c.id],date:'2026-12-04'});
 assert.equal((await req('/facturas/'+invoices.carga.id+'/anular',1,'POST')).status,409);
 await ok('/facturas/'+invoices.nacionalizacion.id+'/anular',1,'POST');
 assert.equal((await pool.query('SELECT estado FROM comisiones WHERE factura_id=$1',[invoices.nacionalizacion.id])).rows[0].estado,'anulada');
 assert.equal((await ok('/comisiones/pagar',1,'POST',{ids:[(await pool.query('SELECT id FROM comisiones WHERE factura_id=$1',[invoices.nacionalizacion.id])).rows[0].id]})).paid,0);
 const d=await ok('/fcl/'+ops.nacionalizacion.id);assert.equal(d.operacion.factura_id,null);
 const newInvoice=await ok('/fcl/'+ops.nacionalizacion.id+'/facturar',1,'POST',invoice(d.operacion.version));assert.notEqual(newInvoice.id,invoices.nacionalizacion.id);
 assert.equal((await ok('/fcl/'+ops.nacionalizacion.id)).facturas.length,2);
 const pdf=await fetch(base+'/api/comisiones/recibo?asesora=u2&desde=2026-12-01&hasta=2026-12-31');assert.equal(pdf.status,200);assert((await pdf.text()).startsWith('%PDF'));
});
test('carrera entre anulación y pago nunca paga comisión de factura anulada',async()=>{
 const op=await ok('/fcl',1,'POST',payload('carga')),f=await ok('/fcl/'+op.id+'/facturar',1,'POST',invoice());
 const c=(await pool.query('SELECT id FROM comisiones WHERE factura_id=$1',[f.id])).rows[0];
 await Promise.all([req('/facturas/'+f.id+'/anular',1,'POST'),req('/comisiones/pagar',1,'POST',{ids:[c.id]})]);
 const row=(await pool.query('SELECT f.estado AS factura,c.estado AS comision FROM facturas f JOIN comisiones c ON c.factura_id=f.id WHERE f.id=$1',[f.id])).rows[0];
 assert(row.factura==='anulada'?row.comision==='anulada':row.comision==='pagada');
});
test('LCL se genera al recibir, usa tarifa de respaldo y se paga sin factura', async () => {
 const before=(await ok('/comisiones')).totals;
 const {rows:[a,b,packing,fallback]}=await pool.query(`INSERT INTO etiquetas(numero,cliente_id,asesora_id,costo_cliente_usd,fecha_creacion,fecha_actualizacion,cbm_packing_list,cbm_real_china,tarifa_lcl_usd_cbm)
 VALUES('LCL-1',1,2,9999,'2026-12-04','2026-12-04',9,2,500),('LCL-2',1,3,NULL,'2026-12-04','2026-12-04',5,2,600),
 ('LCL-SIN-RECIBIR',1,2,900,'2026-12-04','2026-12-04',9,NULL,500),('LCL-SIN-TARIFA',1,2,500,'2026-12-04','2026-12-04',5,2,NULL) RETURNING id`);
 const mine=async()=> (await ok('/comisiones')).items.filter(c=>[a,b,packing,fallback].some(e=>c.labelId==='l'+e.id));
 let rows=await mine();assert.equal(rows.length,3);assert(rows.every(c=>c.invoiceId===''&&c.source==='almacen'));
 assert.equal((await ok('/comisiones')).totals.pending,before.pending+32);
 assert.equal(rows.find(c=>c.labelId==='l'+fallback.id).amount,18);
 assert.equal(rows.find(c=>c.labelId==='l'+a.id).amount,2);
 assert.equal((await ok('/comisiones?mes=2026-11')).items.some(c=>c.labelId==='l'+a.id),false);
 assert.equal((await ok('/comisiones?mes=2026-12')).items.some(c=>c.labelId==='l'+a.id),true);
 assert.equal((await ok('/comisiones?asesora=u2',3)).items.some(c=>c.labelId==='l'+a.id),false);
 assert.equal((await req('/facturas',1,'POST',{clientId:'c1',items:[{labelId:'l'+packing.id,description:'Sin recibir'}]})).status,409);
 await pool.query('UPDATE etiquetas SET etiqueta_padre_id=$1,cajas_packing_list=3 WHERE id=$2',[a.id,b.id]);
 await pool.query('UPDATE etiquetas SET cbm_real_china=3 WHERE id=$1',[a.id]);
 rows=await mine();assert.equal(rows.length,3);assert.equal(rows.find(c=>c.labelId==='l'+a.id).amount,3);
 await pool.query('UPDATE etiquetas SET cbm_real_china=2 WHERE id=$1',[a.id]);
 const issuedBefore=await mine();
 const c=issuedBefore.find(c=>c.labelId==='l'+b.id);
 assert.equal((await req('/comisiones/pagar',3,'POST',{ids:[c.id]})).status,403);
 assert.equal((await ok('/comisiones/pagar',1,'POST',{ids:[c.id]})).paid,1);
 assert.equal((await ok('/comisiones/pagar',1,'POST',{ids:[c.id]})).paid,0);
 await assert.rejects(pool.query('UPDATE etiquetas SET cbm_real_china=4 WHERE id=$1',[b.id]),/comisión pagada/);
 const items=[{description:'Primer flete',labelId:'l'+a.id,cbm:2,seaRate:500,extra:100},{description:'Segundo flete',labelId:'l'+b.id,cbm:2,seaRate:600}];
 assert.equal((await req('/facturas',1,'POST',{clientId:'c1',items:[items[0],items[0]]})).status,400);
 assert.equal((await req('/facturas',1,'POST',{clientId:'c1',items:[{...items[0],cbm:9}]})).status,409);
 const f=await ok('/facturas',1,'POST',{clientId:'c1',date:'2026-12-05',items});
 assert.equal(f.total,2300);assert.equal(f.commission,null);
 const afterIssue=await mine();assert.equal(afterIssue.length,3);assert.deepEqual(afterIssue.map(c=>[c.id,c.amount]),issuedBefore.map(c=>[c.id,c.amount]));
 await ok('/facturas/'+f.id+'/anular',1,'POST');
 assert.deepEqual(await mine(),afterIssue);
 await ok('/facturas',1,'POST',{clientId:'c1',items});assert.deepEqual(await mine(),afterIssue);
 const pdf=await fetch(base+'/api/comisiones/recibo?asesora=u3');assert.equal(pdf.status,200);assert((await pdf.text()).startsWith('%PDF'));
 await pool.query('UPDATE etiquetas SET cbm_real_china=0 WHERE id=$1',[fallback.id]);
 assert.equal((await mine()).find(c=>c.labelId==='l'+fallback.id).status,'anulada');
 await pool.query('UPDATE etiquetas SET cbm_real_china=2 WHERE id=$1',[fallback.id]);
 assert.equal((await mine()).find(c=>c.labelId==='l'+fallback.id).id,issuedBefore.find(c=>c.labelId==='l'+fallback.id).id);
 // La migración se puede repetir sin duplicar ni cambiar comisiones pagadas.
 await billing.ensureSchema(pool);assert.deepEqual(await mine(),afterIssue);
 // El registro tardío de recepción crea la comisión una sola vez y usa su fecha, no la factura.
 await pool.query("UPDATE etiquetas SET cbm_real_china=.1,fecha_actualizacion='2027-01-02' WHERE id=$1",[packing.id]);
 let received=(await mine()).find(c=>c.labelId==='l'+packing.id);assert.equal(received.amount,0.1);assert.equal(received.invoiceDate,'2027-01-02');
 assert((await ok('/comisiones?mes=2027-01')).items.some(c=>c.id===received.id));
 await Promise.all([pool.query('UPDATE etiquetas SET cbm_real_china=.2 WHERE id=$1',[packing.id]),pool.query('UPDATE etiquetas SET cbm_real_china=.2 WHERE id=$1',[packing.id])]);
 assert.equal((await mine()).filter(c=>c.labelId==='l'+packing.id).length,1);
 assert.equal((await mine()).find(c=>c.labelId==='l'+packing.id).amount,0.2);
 await pool.query('DELETE FROM etiquetas WHERE id=$1',[packing.id]);
 const archived=(await ok('/comisiones')).items.find(c=>c.id===received.id);assert.equal(archived.status,'anulada');assert.equal(archived.labelNumber,'LCL-SIN-RECIBIR');

});

test('UI real: crear, facturar ambos, reportar y vista móvil',async()=>{
 const {chromium}=require('playwright'),browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'msedge',headless:true});
 try{const page=await browser.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/api/**',route=>{const u=new URL(route.request().url());if(['/api/fcl','/api/comisiones','/api/facturas','/api/bootstrap'].some(p=>u.pathname.startsWith(p)))return route.continue();return route.fulfill({json:[]});});
  await page.goto(base);await page.evaluate(async()=>{session={userId:'u1',token:'test'};await loadRemote();mount();currentView='fcl';renderView();});await page.waitForSelector('#fclRoot');
  await page.locator('#fclNew').click();await page.locator('#fcClient').selectOption('1');await page.locator('#fcAdvisor').selectOption('2');await page.locator('#fcContainer').selectOption('1');await page.locator('#fcDestination').fill('Caracas · Oficina');await page.locator('#fcType').selectOption('ambos');
  assert((await page.locator('#fcFee').innerText()).includes('$150.00'));await page.locator('#fclSave').click();await page.waitForSelector('#modal.show',{state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('#fclRoot tbody tr')?.textContent.includes('Caracas · Oficina'));
  await page.locator('[data-fcl-view]').first().click();await page.locator('#fcBill').click();await page.locator('#fcCargoPrice').fill('3000');await page.locator('#fcNatPrice').fill('500');await page.locator('#fclSave').click();await page.waitForSelector('#modal.show',{state:'hidden'});
  await page.waitForFunction(()=>document.querySelector('#fclRoot tbody tr .rt-pill')?.textContent==='Facturada');
  const dir=path.join(__dirname,'../scratch/fcl');fs.mkdirSync(dir,{recursive:true});await page.evaluate(()=>window.scrollTo(0,0));await page.screenshot({path:path.join(dir,'panel-escritorio.png'),fullPage:true});
  await page.setViewportSize({width:390,height:844});assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));await page.screenshot({path:path.join(dir,'panel-movil.png'),fullPage:true});
  await page.evaluate(()=>{currentView='commissions';renderView();});await page.waitForSelector('#comExport');assert((await page.locator('#page').innerText()).includes('FCL · agenciamiento'));
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#comExport').click()]);
  const csv=fs.readFileSync(await download.path(),'utf8');assert(csv.includes('FCL · carga'));assert(csv.includes('FCL · agenciamiento'));
  await page.setExtraHTTPHeaders({'x-test-user':'4'});await page.evaluate(async()=>{session={userId:'u4',token:'test'};await loadRemote();mount();currentView='fcl';renderView();});await page.waitForSelector('#fclRoot');await page.locator('[data-fcl-view]').first().click();assert.equal(await page.locator('#fcBill').count(),0);
  assert.deepEqual(errors,[]);
 }finally{await browser.close();}
});

test('reasignar cartera mueve etiquetas y LCL pendiente, conserva lo pagado y permite reparar un traslado anterior', async () => {
 const {rows:[a,b]}=await pool.query("INSERT INTO clientes(nombre,asesora_id) VALUES('Cartera A',2),('Cartera B',2) RETURNING id");
 const {rows:[itemPend,itemPaid,itemEstim,itemPacking,otro]}=await pool.query(`INSERT INTO etiquetas(numero,cliente_id,asesora_id,cbm_packing_list,cbm_real_china,tarifa_lcl_usd_cbm)
   VALUES('TR-PEND',$1,2,9,.5,600),('TR-PAGADA',$1,2,8,.25,600),('TR-EST',$1,2,7,.1,600),
   ('TR-PL',$1,2,10,NULL,600),('TR-OTRA',$2,2,3,NULL,600) RETURNING id`,[a.id,b.id]);
 await pool.query('UPDATE etiquetas SET etiqueta_padre_id=$1 WHERE id=$2',[itemPend.id,itemEstim.id]);
 const issue = item => ok('/facturas',1,'POST',{clientId:'c'+a.id,items:[{labelId:'l'+item.id,description:'Prueba de cartera'}]});
 const pendiente=await issue(itemPend),pagada=await issue(itemPaid);
 const paid=(await ok('/comisiones')).items.find(x=>x.labelId==='l'+itemPaid.id);
 await ok('/comisiones/pagar',1,'POST',{ids:[paid.id]});
 const q='/admin/reassign-clients';
 const data={sourceAdvisorId:'u2',targetAdvisorIds:['u3'],clientIds:['c'+a.id]};
 assert.equal((await req(q,2,'POST',data)).status,403);
 assert.equal((await req(q,1,'POST',{...data,clientIds:[]})).status,400);
 assert.equal((await req(q,1,'POST',{...data,clientIds:['c'+a.id,'c999999']})).status,409);
 assert.equal((await pool.query('SELECT asesora_id FROM clientes WHERE id=$1',[a.id])).rows[0].asesora_id,2);
 assert.equal((await req(q,1,'POST',{...data,targetAdvisorIds:['u2']})).status,400);

 // Forzar un fallo al registrar la bitácora prueba que no quedan transferencias financieras a medias.
 await pool.query("ALTER TABLE historial ADD CONSTRAINT test_historial CHECK (FALSE) NOT VALID");
 try {
   assert.equal((await req(q,1,'POST',data)).status,500);
   assert.equal((await pool.query('SELECT asesora_id FROM clientes WHERE id=$1',[a.id])).rows[0].asesora_id,2);
   assert.equal((await pool.query('SELECT asesora_id FROM etiquetas WHERE id=$1',[itemEstim.id])).rows[0].asesora_id,2);
   const orig=(await ok('/comisiones')).items.find(x=>x.labelId==='l'+itemPend.id);
   assert.equal(orig.advisorId,'u2');
 } finally { await pool.query('ALTER TABLE historial DROP CONSTRAINT test_historial'); }

 assert.deepEqual(await ok(q,1,'POST',data),{ok:true,moved:1,synced:0,labels:4,commissions:2,distribution:{3:1}});
 const labels=(await pool.query('SELECT id,asesora_id,etiqueta_padre_id FROM etiquetas WHERE id=ANY($1::int[]) ORDER BY id',
   [[itemPend.id,itemPaid.id,itemEstim.id,itemPacking.id,otro.id]])).rows;
 assert.deepEqual(labels.map(e=>e.asesora_id),[3,3,3,3,2]);
 assert.equal(labels[2].etiqueta_padre_id,itemPend.id);
 const all=(await ok('/comisiones')).items;
 assert.deepEqual(all.filter(c=>c.labelId==='l'+itemPend.id).map(c=>[c.advisorId,c.status,c.base,c.amount]),[['u3','pendiente',60,3]]);
 assert.deepEqual(all.filter(c=>c.labelId==='l'+itemPaid.id).map(c=>[c.advisorId,c.status,c.amount]),[['u2','pagada',1.5]]);
 assert.equal((await ok('/facturas/'+pendiente.id)).advisorId,'u2');
 assert.equal((await ok('/comisiones',2)).items.some(c=>c.labelId==='l'+itemPend.id),false);
 assert.equal((await ok('/comisiones',3)).items.some(c=>c.labelId==='l'+itemPend.id),true);
 assert.deepEqual((await ok('/facturas/pendientes/c'+a.id)).map(e=>e.number),['TR-EST']);
 const estim=(await ok('/comisiones/estimadas?asesora=u3')).byAdvisor.find(e=>e.advisorId==='u3');
 assert(estim?.estimated>=0.6); // .1 CBM real en China × (600 − 480) USD/CBM × 5%, no los 7 CBM del Packing List.
 assert.equal((await req(q,1,'POST',data)).status,409);

 // Simula el caso existente: el cliente ya pertenece a la nueva asesora, pero quedó una etiqueta antigua.
 await pool.query('UPDATE etiquetas SET asesora_id=2 WHERE id=$1',[itemEstim.id]);
 await pool.query('UPDATE comisiones SET asesora_id=2 WHERE etiqueta_id=$1',[itemPend.id]);
 const sync={sourceAdvisorId:'u3',syncExisting:true,clientIds:['c'+a.id],targetAdvisorIds:[]};
 assert.deepEqual(await ok(q,1,'POST',sync),{ok:true,moved:0,synced:1,labels:1,commissions:2,distribution:{3:1}});
 assert.deepEqual(await ok(q,1,'POST',sync),{ok:true,moved:0,synced:1,labels:0,commissions:0,distribution:{3:1}});
 assert.equal((await pool.query('SELECT COUNT(*)::int AS n FROM historial WHERE registro_id=$1',[a.id])).rows[0].n,2);
});


test('margen LCL: ejemplos del audio, migración de pendientes e historial pagado', async()=>{
 const rates=[600,630,660,730,480,null,460,580];
 const expected=[6,7.5,9,12.5,0,9,0,5];
 const ids=[];
 for(let n=0;n<rates.length;n++){
  const e=(await pool.query('INSERT INTO etiquetas(numero,cliente_id,asesora_id,cbm_real_china,tarifa_lcl_usd_cbm) VALUES($1,1,2,1,$2) RETURNING id',['MARGEN-'+n,rates[n]])).rows[0];ids.push(e.id);
 }
 let rows=(await pool.query('SELECT * FROM comisiones WHERE etiqueta_id=ANY($1::int[]) ORDER BY etiqueta_id',[ids])).rows;
 assert.deepEqual(rows.map(r=>Number(r.monto)),expected);
 assert(rows.every(r=>Number(r.costo_base_cbm)===480));
 // Simula un pago histórico calculado sobre el flete y una pendiente bajo esa regla anterior.
 await pool.query("UPDATE comisiones SET base=630,monto=31.5,costo_base_cbm=NULL,estado='pagada',fecha_pago='2026-12-10' WHERE etiqueta_id=$1",[ids[1]]);
 await pool.query('UPDATE comisiones SET base=600,monto=30,costo_base_cbm=NULL WHERE etiqueta_id=$1',[ids[0]]);
 const paidBefore=(await pool.query("SELECT * FROM comisiones WHERE estado='pagada' OR regla LIKE 'fcl_%' ORDER BY id")).rows;
 const originalId=rows[0].id;
 const migration=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261211000000_comisiones_margen_lcl.sql'),'utf8');
 await pool.query(migration);await pool.query(migration);
 assert.deepEqual((await pool.query("SELECT * FROM comisiones WHERE estado='pagada' OR regla LIKE 'fcl_%' ORDER BY id")).rows,paidBefore);
 rows=(await pool.query('SELECT * FROM comisiones WHERE etiqueta_id=ANY($1::int[]) ORDER BY etiqueta_id',[ids])).rows;
 assert.equal(rows[0].id,originalId);assert.equal(Number(rows[0].monto),6);assert.equal(Number(rows[0].base),120);
 assert.equal(rows.length,8);
 const report=await ok('/comisiones');
 assert.match(report.items.find(c=>c.labelId==='l'+ids[0]).ruleLabel,/margen/);
 assert.match(report.items.find(c=>c.labelId==='l'+ids[1]).ruleLabel,/histórica/);
});

test('corrección FCL migra pendientes y preserva pagos, LCL y reintentos históricos',async()=>{
 const pending=await ok('/fcl',1,'POST',payload('nacionalizacion'));
 const pf=await ok('/fcl/'+pending.id+'/facturar',1,'POST',invoice());
 const paid=await ok('/fcl',1,'POST',payload('carga')),body=invoice();
 const hf=await ok('/fcl/'+paid.id+'/facturar',1,'POST',body);
 await pool.query('UPDATE fcl_emisiones SET comision_nacionalizacion=50 WHERE factura_id=$1',[pf.id]);
 await pool.query('UPDATE comisiones SET tasa=50,monto=50 WHERE factura_id=$1',[pf.id]);
 await pool.query('UPDATE fcl_emisiones SET comision_carga=100 WHERE factura_id=$1',[hf.id]);
 await pool.query('UPDATE comisiones SET tasa=100,monto=100 WHERE factura_id=$1',[hf.id]);
 const cid=(await pool.query('SELECT id FROM comisiones WHERE factura_id=$1',[hf.id])).rows[0].id;
 await ok('/comisiones/pagar',1,'POST',{ids:[cid]});
 const untouched="SELECT * FROM comisiones WHERE estado<>'pendiente' OR regla NOT LIKE 'fcl_%' ORDER BY id";
 const before=(await pool.query(untouched)).rows;
 const migration=fs.readFileSync(path.join(__dirname,'../supabase/migrations/20261211010000_comisiones_fcl_corregidas.sql'),'utf8');
 await pool.query(migration);await pool.query(migration);
 assert.deepEqual((await pool.query(untouched)).rows,before);
 const report=await ok('/comisiones');
 assert.equal(report.items.find(c=>c.invoiceId===pf.id).amount,100);
 assert.deepEqual(report.items.find(c=>c.invoiceId===pf.id).components.map(c=>c.amount),[100]);
 assert.deepEqual(report.items.find(c=>c.invoiceId===hf.id).components.map(c=>c.amount),[100]);
 assert.equal((await ok('/fcl/'+paid.id+'/facturar',1,'POST',body)).commission,100);
 assert.equal((await ok('/fcl/'+paid.id)).operacion.comision,100);
});
