'use strict';
const fs = require('fs');
const path = require('path');
const TIPOS = { carga: 'Solo carga', nacionalizacion: 'Agenciamiento', ambos: 'Carga y agenciamiento' };
const TARIFAS = { carga: 50, nacionalizacion: 100, ambos: 150 };
const isFcl = rule => ['fcl_carga','fcl_nacionalizacion','fcl_ambos'].includes(rule);
function componentes(rule, snapshot = {}) {
 if (!isFcl(rule)) return [];
 const out = [];
 if (rule !== 'fcl_nacionalizacion') out.push({ type:'fcl_carga', label:'FCL · carga', amount:Number(snapshot.comision_carga ?? 50) });
 if (rule !== 'fcl_carga') out.push({ type:'fcl_nacionalizacion', label:'FCL · agenciamiento', amount:Number(snapshot.comision_nacionalizacion ?? 100) });
 return out;
}
const fail = (message, status=400) => { throw Object.assign(new Error(message), {status}); };
const id = v => { const n=Number(String(v??'').replace(/^[a-z]+/i,''));if(!Number.isSafeInteger(n)||n<1)fail('Identificador no válido');return n; };
const text = (v,max,label) => { const s=String(v??'').trim();if(!s||s.length>max)fail(`${label}: indica entre 1 y ${max} caracteres`);return s; };
function day(v) { const s=String(v||'');if(!/^\d{4}-\d{2}-\d{2}$/.test(s)||!Number.isFinite(Date.parse(s))||new Date(s).toISOString().slice(0,10)!==s)fail('Fecha no válida');return s; }
function money(v) { if(v==null||String(v).trim()===''||!/^\d+(?:[.,]\d{1,2})?$/.test(String(v)))fail('Indica el precio al cliente con un máximo de dos decimales');const n=Number(String(v).replace(',','.'));if(!Number.isFinite(n)||n<=0||n>10000000)fail('El precio debe ser mayor que cero y no superar $10.000.000');return n; }
async function tx(db,fn) { const q=await db.connect();try{await q.query('BEGIN');const r=await fn(q);await q.query('COMMIT');return r;}catch(e){await q.query('ROLLBACK');throw e;}finally{q.release();} }
async function ensureSchema(db) { if(db.isPostgres&&!db.isPostgres())return;await db.query(fs.readFileSync(path.join(__dirname,'supabase/migrations/20261204010000_fcl.sql'),'utf8'));await db.query(fs.readFileSync(path.join(__dirname,'supabase/migrations/20261211010000_comisiones_fcl_corregidas.sql'),'utf8')); }
const BASE=`SELECT (SELECT e.comision_carga+e.comision_nacionalizacion FROM fcl_emisiones e WHERE e.operacion_id=o.id AND e.vigente=TRUE) AS comision_emitida,o.*,c.nombre AS cliente,c.apellido,c.codigo_cliente,u.nombre AS asesor,co.numero AS contenedor,
 (SELECT e.factura_id FROM fcl_emisiones e WHERE e.operacion_id=o.id AND e.vigente=TRUE) AS factura_id
 FROM fcl_operaciones o JOIN clientes c ON c.id=o.cliente_id JOIN usuarios u ON u.id=o.asesora_id JOIN contenedores co ON co.id=o.contenedor_id`;
const out = o => ({...o,eta:o.eta instanceof Date?o.eta.toISOString().slice(0,10):String(o.eta).slice(0,10),cliente:[o.cliente,o.apellido].filter(Boolean).join(' '),comision:Number(o.comision_emitida ?? TARIFAS[o.tipo]),tipoNombre:TIPOS[o.tipo]});
async function history(q,user,operation,action,detail) {await q.query('INSERT INTO fcl_historial(usuario_id,operacion_id,accion,detalle) VALUES($1,$2,$3,$4)',[user,operation,action,detail]);}
function registrar(app,{db,auth}) {
 const roles=(list)=>(req,res,next)=>list.includes(req.user.rol)?next():res.status(403).json({error:'No tienes permiso para esta operación FCL'});
 const read=roles(['admin','operaciones','asesora']),write=roles(['admin','operaciones']),admin=roles(['admin']);
 const wrap=fn=>async(req,res)=>{try{res.json(await fn(req));}catch(e){if(!e.status)console.error('FCL:',e);res.status(e.status||(e.code==='23505'?409:500)).json({error:e.status?e.message:e.code==='23505'?'La operación ya se facturó o esta solicitud ya se utilizó. Actualiza la pantalla.':'No se pudo completar la operación FCL'});}};
 app.use('/api/fcl',(req,res,next)=>db.isPostgres&&!db.isPostgres()?res.status(503).json({error:'El módulo FCL requiere PostgreSQL'}):next());
 async function operation(q,user,oid,lock=false) {
  const r=(await q.query(`SELECT * FROM fcl_operaciones WHERE id=$1${lock?' FOR UPDATE':''}`,[id(oid)])).rows[0];
  if(!r)fail('Operación FCL no encontrada',404);if(user.rol==='asesora'&&r.asesora_id!==user.id)fail('No tienes acceso a esta operación',403);return r;
 }
 async function validate(q,b) {
  const client=id(b.clienteId),advisor=id(b.asesoraId),container=id(b.contenedorId),eta=day(b.eta),dest=text(b.destino,250,'Destino');
  if(!Object.hasOwn(TIPOS,b.tipo))fail('Selecciona carga, agenciamiento o ambos');
  if(!(await q.query('SELECT id FROM clientes WHERE id=$1',[client])).rows.length)fail('Cliente no válido');
  const a=(await q.query("SELECT codigo_asesora FROM usuarios WHERE id=$1 AND rol='asesora' AND activo=TRUE",[advisor])).rows[0];
  if(!a?.codigo_asesora)fail('Selecciona un asesor activo con código asignado');
  if(!(await q.query('SELECT id FROM contenedores WHERE id=$1',[container])).rows.length)fail('Contenedor no válido');
  const notes=String(b.notas||'').trim();if(notes.length>2000)fail('Las notas admiten hasta 2000 caracteres');
  return [client,advisor,a.codigo_asesora,container,eta,dest,b.tipo,notes];
 }
 app.get('/api/fcl/catalogos',auth,write,wrap(async()=>({
  clientes:(await db.query('SELECT id,nombre,apellido,codigo_cliente,asesora_id FROM clientes ORDER BY nombre')).rows,
  asesores:(await db.query("SELECT id,nombre,codigo_asesora FROM usuarios WHERE rol='asesora' AND activo=TRUE ORDER BY nombre")).rows,
  contenedores:(await db.query("SELECT id,numero,TO_CHAR(fecha_estimada,'YYYY-MM-DD') AS eta FROM contenedores ORDER BY id DESC")).rows,
  tipos:TIPOS,comisiones:TARIFAS
 })));
 app.get('/api/fcl',auth,read,wrap(async req=>{
  const params=[],filters=[];if(req.user.rol==='asesora'){params.push(req.user.id);filters.push(`o.asesora_id=$${params.length}`);}
  return (await db.query(`${BASE}${filters.length?' WHERE '+filters.join(' AND '):''} ORDER BY o.id DESC`,params)).rows.map(out);
 }));
 app.post('/api/fcl',auth,write,wrap(req=>tx(db,async q=>{
  const data=await validate(q,req.body||{});
  const r=(await q.query('INSERT INTO fcl_operaciones(cliente_id,asesora_id,codigo_asesora,contenedor_id,eta,destino,tipo,notas,creado_por) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id',[...data,req.user.id])).rows[0];
  await history(q,req.user.id,r.id,'creada',JSON.stringify(req.body));return r;
 })));
 app.get('/api/fcl/:id',auth,read,wrap(async req=>{
  const o=await operation(db,req.user,req.params.id);
  const row=(await db.query(BASE+' WHERE o.id=$1',[o.id])).rows[0];
  const invoices=(await db.query('SELECT e.*,f.codigo,f.estado,f.total FROM fcl_emisiones e JOIN facturas f ON f.id=e.factura_id WHERE e.operacion_id=$1 ORDER BY e.creado_en DESC',[o.id])).rows;
  const logs=(await db.query('SELECT h.*,u.nombre AS usuario FROM fcl_historial h JOIN usuarios u ON u.id=h.usuario_id WHERE h.operacion_id=$1 ORDER BY h.id DESC',[o.id])).rows;
  return {operacion:out(row),facturas:invoices,historial:logs};
 }));
 app.put('/api/fcl/:id',auth,write,wrap(req=>tx(db,async q=>{
  const o=await operation(q,req.user,req.params.id,true);
  if(Number(req.body.version)!==o.version)fail('La operación cambió; actualiza la pantalla',409);
  if((await q.query('SELECT factura_id FROM fcl_emisiones WHERE operacion_id=$1 AND vigente=TRUE',[o.id])).rows.length)fail('La operación ya tiene una factura emitida; sus datos se conservan',409);
  const data=await validate(q,req.body);
  await q.query('UPDATE fcl_operaciones SET cliente_id=$1,asesora_id=$2,codigo_asesora=$3,contenedor_id=$4,eta=$5,destino=$6,tipo=$7,notas=$8,version=version+1,actualizado_en=CURRENT_TIMESTAMP WHERE id=$9',[...data,o.id]);
  await history(q,req.user.id,o.id,'actualizada',JSON.stringify(req.body));return {ok:true};
 })));
 app.post('/api/fcl/:id/facturar',auth,admin,wrap(req=>tx(db,async q=>{
  const o=await operation(q,req.user,req.params.id,true),b=req.body||{};
  if(!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(b.solicitud||'')))fail('Identificador de solicitud no válido');
  const previous=(await q.query("SELECT e.operacion_id,e.vigente,e.datos,e.comision_carga,e.comision_nacionalizacion,f.id,f.codigo,f.total,TO_CHAR(f.fecha_factura,'YYYY-MM-DD') AS fecha FROM fcl_emisiones e JOIN facturas f ON f.id=e.factura_id WHERE e.solicitud=$1",[b.solicitud])).rows[0];
  if(previous){
   if(previous.operacion_id!==o.id||!previous.vigente)fail('Esta solicitud ya se utilizó; abre de nuevo el formulario de factura',409);
   const d=previous.datos;
   if(day(b.fecha)!==previous.fecha||(d.tipo!=='nacionalizacion'&&money(b.precioCarga)!==d.precioCarga)||(d.tipo!=='carga'&&money(b.precioNacionalizacion)!==d.precioNacionalizacion))fail('La solicitud ya se emitió con otros importes o fecha; consulta la factura existente',409);
   return {id:String(previous.id),codigo:previous.codigo,total:Number(previous.total),commission:Number(previous.comision_carga)+Number(previous.comision_nacionalizacion),repeated:true};
  }
  if(Number(b.version)!==o.version)fail('La operación cambió; revisa sus datos antes de facturar',409);
  if((await q.query('SELECT factura_id FROM fcl_emisiones WHERE operacion_id=$1 AND vigente=TRUE',[o.id])).rows.length)fail('Esta operación FCL ya tiene una factura emitida',409);
  const date=day(b.fecha),cargo=o.tipo!=='nacionalizacion'?money(b.precioCarga):0,nat=o.tipo!=='carga'?money(b.precioNacionalizacion):0;
  const total=Math.round((cargo+nat)*100)/100,commission=TARIFAS[o.tipo];
  const snapshot=out((await q.query(BASE+' WHERE o.id=$1',[o.id])).rows[0]);
  const f=(await q.query(`INSERT INTO facturas(cliente_id,asesora_id,fecha_factura,fecha_estimada_llegada,direccion,metodo_envio,otros_servicios,observaciones,total,creado_por)
   VALUES($1,$2,$3,$4,$5,'FCL',$6,$7,$8,$9) RETURNING id`,[o.cliente_id,o.asesora_id,date,o.eta,o.destino,TIPOS[o.tipo],`Operación FCL-${o.id} · Contenedor ${snapshot.contenedor}${o.notas?' · '+o.notas:''}`,total,req.user.id])).rows[0];
  const codigo=`F-${date.slice(0,4)}-${String(f.id).padStart(6,'0')}`;
  await q.query('UPDATE facturas SET codigo=$1 WHERE id=$2',[codigo,f.id]);
  for(const [name,amount] of [['Carga',cargo],['Agenciamiento',nat]])if(amount>0)await q.query(`INSERT INTO factura_items(factura_id,descripcion,cbm,tarifa_maritima,monto_acordado,monto) VALUES($1,$2,0,0,$3,$3)`,[f.id,`${name} FCL · ${snapshot.contenedor}`,amount]);
  await q.query('INSERT INTO comisiones(factura_id,asesora_id,cliente_id,base,regla,tasa,monto) VALUES($1,$2,$3,1,$4,$5,$5)',[f.id,o.asesora_id,o.cliente_id,'fcl_'+o.tipo,commission]);
  await q.query('INSERT INTO fcl_emisiones(factura_id,operacion_id,solicitud,datos,comision_carga,comision_nacionalizacion) VALUES($1,$2,$3,$4,$5,$6)',[f.id,o.id,b.solicitud,JSON.stringify({...snapshot,precioCarga:cargo,precioNacionalizacion:nat}),o.tipo==='nacionalizacion'?0:50,o.tipo==='carga'?0:100]);
  await q.query('UPDATE fcl_operaciones SET version=version+1,actualizado_en=CURRENT_TIMESTAMP WHERE id=$1',[o.id]);
  await history(q,req.user.id,o.id,'facturada',`${codigo} · precio $${total.toFixed(2)} · comisión $${commission.toFixed(2)}`);
  return {id:String(f.id),codigo,total,commission};
 })));
}
module.exports={ensureSchema,registrar,TIPOS,TARIFAS,isFcl,componentes};
