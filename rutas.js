'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { estadoValido } = require('./areas');
const ROLES = ['admin', 'operaciones', 'almacen'];
const MANAGERS = ['admin', 'operaciones'];
const ESTADOS = ['pendiente', 'cargada', 'retirada', 'en_camino', 'no_llego', 'extraviada', 'novedad', 'entregada'];
const MOVIMIENTO = ['cargada', 'retirada', 'en_camino', 'entregada'];
const TRANSICIONES = {
 pendiente: ['cargada', 'no_llego', 'extraviada', 'novedad'],
 cargada: ['retirada', 'en_camino', 'no_llego', 'extraviada', 'novedad'],
 retirada: ['en_camino', 'entregada', 'no_llego', 'extraviada', 'novedad'],
 en_camino: ['entregada', 'no_llego', 'extraviada', 'novedad'],
 no_llego: ['cargada', 'en_camino', 'entregada', 'extraviada', 'novedad'],
 extraviada: ['cargada', 'en_camino', 'entregada', 'novedad'],
 novedad: ['cargada', 'retirada', 'en_camino', 'entregada', 'no_llego', 'extraviada'], entregada: []
};
function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function id(value) { const n = Number(String(value ?? '').replace(/^[a-z]+/i, '')); if (!Number.isSafeInteger(n) || n < 1) fail('Identificador no válido'); return n; }
function texto(value, max, name) { const s = String(value ?? '').trim(); if (!s || s.length > max) fail(`${name}: indica entre 1 y ${max} caracteres`); return s; }
function fecha(value) {
 if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(String(value)) || !Number.isFinite(Date.parse(value))) fail('Fecha no válida: incluye la zona horaria');
 return new Date(value).toISOString();
}
async function tx(db, fn) { const c = await db.connect(); try { await c.query('BEGIN'); const result = await fn(c); await c.query('COMMIT'); return result; } catch (e) { await c.query('ROLLBACK'); throw e; } finally { c.release(); } }
async function audit(c, user, route, item, action, detail) { await c.query('INSERT INTO rutas_historial(usuario_id,ruta_id,item_id,accion,detalle) VALUES($1,$2,$3,$4,$5)', [user || null, route || null, item || null, action, detail]); }
async function ensureSchema(db) { if (db.isPostgres && !db.isPostgres()) return; for (const migration of ['20261204000000_rutas.sql','20261223090000_rutas_planificacion.sql']) await db.query(fs.readFileSync(path.join(__dirname, 'supabase/migrations', migration), 'utf8')); }
async function revisarVencimientos(db) {
 const r = await db.query(`WITH vencidos AS (
 SELECT id,plazo FROM rutas_items WHERE activo=TRUE AND plazo<CURRENT_TIMESTAMP FOR UPDATE SKIP LOCKED
 ) INSERT INTO rutas_alertas(item_id,tipo,clave)
 SELECT id,'vencimiento',plazo::text FROM vencidos
 ON CONFLICT(item_id,tipo,clave) DO NOTHING RETURNING id`);
 return r.rows.length;
}
function accesoOperativo(user, method, url) {
 if (!['operaciones', 'almacen'].includes(user.rol)) return true;
 const p = url.split('?')[0];
 if(user.rol==='operaciones'&&(p==='/api/fcl'||p.startsWith('/api/fcl/')))return true;
 return p === '/api/bootstrap' && method === 'GET' || p === '/api/rutas' || p.startsWith('/api/rutas/');
}
function registrar(app, { db, auth }) {
 const wrap = fn => async (req, res) => { try { res.json(await fn(req)); } catch (e) { if (!e.status) console.error('Rutas:', e); res.status(e.status || (e.code === '23505' ? 409 : 500)).json({ error: e.status ? e.message : e.code === '23505' ? 'El registro ya existe o el shipping mark ya está asignado. Actualiza la pantalla.' : 'No se pudo completar la operación de rutas' }); } };
 const permitido = roles => (req, res, next) => roles.includes(req.user.rol) ? next() : res.status(403).json({ error: 'No tienes permiso para esta operación' });
 app.use('/api/rutas', (req,res,next) => db.isPostgres && !db.isPostgres() ? res.status(503).json({error:'El módulo de rutas requiere PostgreSQL'}) : next());
 const manager = permitido(MANAGERS), operativo = permitido(ROLES);
 const wh = async (q, user) => (await q.query('SELECT almacen_id FROM rutas_almacen_usuarios WHERE usuario_id=$1', [user.id])).rows[0]?.almacen_id;
 async function ruta(q, user, routeId, lock = false) {
  const r = (await q.query(`SELECT * FROM rutas WHERE id=$1${lock ? ' FOR UPDATE' : ''}`, [id(routeId)])).rows[0];
  if (!r) fail('Ruta no encontrada', 404);
  if (user.rol === 'almacen' && (!r.almacen_id || Number(await wh(q, user)) !== Number(r.almacen_id))) fail('Esta ruta pertenece a otro almacén', 403);
  // Leer el marcador después de adquirir el bloqueo: una asignación que esperó
  // a que termine el borrado no puede usar una instantánea anterior al borrado.
  if ((await q.query("SELECT id FROM rutas_historial WHERE ruta_id=$1 AND accion='ruta_eliminada' LIMIT 1", [r.id])).rows.length) fail('Ruta eliminada', 404);
  return r;
 }
 async function item(q, user, itemId) {
  const probe = (await q.query('SELECT ruta_id FROM rutas_items WHERE id=$1', [id(itemId)])).rows[0];
  if (!probe) fail('Envío no encontrado', 404);
  const route = await ruta(q, user, probe.ruta_id, true);
  const row = (await q.query('SELECT * FROM rutas_items WHERE id=$1 FOR UPDATE', [id(itemId)])).rows[0];
  return { row, route };
 }
 async function resolver(q, user, itemId, reason, onlyOverdue = false) { await q.query(`UPDATE rutas_alertas SET resuelta_en=CURRENT_TIMESTAMP,resuelta_por=$1,resolucion=$2 WHERE item_id=$3 AND resuelta_en IS NULL${onlyOverdue ? " AND tipo='vencimiento'" : ''}`, [user.id, reason, itemId]); }
 app.get('/api/rutas/config', auth, operativo, wrap(async req => {
  const warehouseId = await wh(db, req.user);
  return {
   almacenes: (await db.query(`SELECT * FROM rutas_almacenes${req.user.rol === 'almacen' ? ' WHERE id=$1' : ''} ORDER BY nombre`, req.user.rol === 'almacen' ? [warehouseId || 0] : [])).rows,
   plantillas: req.user.rol === 'almacen' ? [] : (await db.query('SELECT * FROM rutas_plantillas ORDER BY nombre')).rows.map(r => ({ ...r, estados: JSON.parse(r.estados) })),
   usuarios: req.user.rol === 'admin' ? (await db.query("SELECT u.id,u.nombre,u.rol,u.activo,a.almacen_id FROM usuarios u LEFT JOIN rutas_almacen_usuarios a ON a.usuario_id=u.id WHERE u.rol='almacen' ORDER BY u.nombre")).rows : [],
   estados: ESTADOS, almacenId: warehouseId || null
  };
 }));
 app.post('/api/rutas/almacenes', auth, permitido(['admin']), wrap(req => tx(db, async q => {
  const r = (await q.query('INSERT INTO rutas_almacenes(nombre) VALUES($1) RETURNING *', [texto(req.body.nombre, 120, 'Nombre')])).rows[0];
  await audit(q, req.user.id, null, null, 'almacen_creado', r.nombre); return r;
 })));
 app.put('/api/rutas/usuarios/:id/almacen', auth, permitido(['admin']), wrap(req => tx(db, async q => {
  const uid = id(req.params.id), wid = id(req.body.almacenId);
  if (!(await q.query("SELECT id FROM usuarios WHERE id=$1 AND rol='almacen' AND activo=TRUE", [uid])).rows.length) fail('Selecciona un usuario de almacén activo');
  if (!(await q.query('SELECT id FROM rutas_almacenes WHERE id=$1', [wid])).rows.length) fail('Almacén no válido');
  await q.query('INSERT INTO rutas_almacen_usuarios(usuario_id,almacen_id) VALUES($1,$2) ON CONFLICT(usuario_id) DO UPDATE SET almacen_id=EXCLUDED.almacen_id', [uid, wid]);
  await audit(q, req.user.id, null, null, 'usuario_almacen', `Usuario ${uid}, almacén ${wid}`); return { ok: true };
 })));
 app.post('/api/rutas/plantillas', auth, manager, wrap(req => tx(db, async q => {
  const states = [...new Set((Array.isArray(req.body.estados) ? req.body.estados : []).map(estadoValido))];
  if (!states.length || states.includes(null)) fail('Selecciona estados válidos para la plantilla');
  const r = (await q.query('INSERT INTO rutas_plantillas(nombre,estados,creado_por) VALUES($1,$2,$3) RETURNING *', [texto(req.body.nombre, 120, 'Nombre'), JSON.stringify(states), req.user.id])).rows[0];
  await audit(q, req.user.id, null, null, 'plantilla_creada', r.nombre); return r;
 })));
 app.delete('/api/rutas/plantillas/:id', auth, manager, wrap(req => tx(db, async q => {
  const pid=id(req.params.id), p=(await q.query('SELECT id,nombre FROM rutas_plantillas WHERE id=$1 FOR UPDATE',[pid])).rows[0];
  if (!p) fail('Plantilla no encontrada',404);
  if ((await q.query('SELECT id FROM rutas WHERE plantilla_id=$1 LIMIT 1',[pid])).rows.length) fail('La plantilla tiene rutas asociadas; se conserva su historial',409);
  await q.query('DELETE FROM rutas_plantillas WHERE id=$1',[pid]);
  await audit(q,req.user.id,null,null,'plantilla_borrada',p.nombre); return {ok:true};
 })));
 app.get('/api/rutas/candidatos', auth, manager, wrap(async req => {
  const month = String(req.query.eta || ''); if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) fail('El filtro ETA debe incluir año y mes');
  const rows = (await db.query(`SELECT e.id,e.numero,e.area_destino AS estado,e.tipo_mercancia,
   c.id AS cliente_id,c.nombre AS cliente,co.id AS contenedor_id,co.numero AS contenedor,co.fecha_estimada AS eta,d.ciudad,d.direccion,
   e.cbm_packing_list AS cbm_previsto,rx.cbm AS cbm_confirmado,rx.almacen_id AS recibido_almacen
   FROM etiquetas e JOIN clientes c ON c.id=e.cliente_id LEFT JOIN contenedores co ON co.id=e.contenedor_id
   LEFT JOIN rutas_destinos d ON d.etiqueta_id=e.id LEFT JOIN rutas_recepciones rx ON rx.etiqueta_id=e.id
   WHERE COALESCE(e.tiene_subetiquetas,FALSE)=FALSE AND NOT EXISTS(SELECT 1 FROM etiquetas sub WHERE sub.etiqueta_padre_id=e.id)
   AND NOT EXISTS(SELECT 1 FROM rutas_items ri WHERE ri.etiqueta_id=e.id AND (ri.activo=TRUE OR ri.estado='entregada'))
   ${month ? "AND TO_CHAR(co.fecha_estimada,'YYYY-MM')=$1" : ''} ORDER BY co.fecha_estimada,e.area_destino,d.ciudad,e.numero`, month ? [month] : [])).rows;
  return rows;
 }));
 app.put('/api/rutas/destinos/:id', auth, manager, wrap(req => tx(db, async q => {
  const eid = id(req.params.id), state = estadoValido(req.body.estado);
  if (!state) fail('Estado de destino no válido');
  const city = texto(req.body.ciudad, 120, 'Ciudad'), address = texto(req.body.direccion, 500, 'Dirección');
  if (!(await q.query('SELECT id FROM etiquetas WHERE id=$1 FOR UPDATE', [eid])).rows.length) fail('Shipping mark no encontrado', 404);
  if ((await q.query("SELECT id FROM rutas_items WHERE etiqueta_id=$1 AND (activo=TRUE OR estado='entregada')", [eid])).rows.length) fail('Desasigna el envío pendiente antes de cambiar su destino', 409);
  await q.query('UPDATE etiquetas SET area_destino=$1 WHERE id=$2', [state, eid]);
  await q.query('INSERT INTO rutas_destinos(etiqueta_id,ciudad,direccion) VALUES($1,$2,$3) ON CONFLICT(etiqueta_id) DO UPDATE SET ciudad=EXCLUDED.ciudad,direccion=EXCLUDED.direccion', [eid, city, address]);
  await audit(q, req.user.id, null, null, 'destino_actualizado', `Shipping mark ${eid}: ${state}, ${city}, ${address}`); return { ok: true };
 })));
 app.post('/api/rutas', auth, manager, wrap(req => tx(db, async q => {
  const b = req.body, departure = b.salida ? fecha(b.salida) : null;
  const days = b.diasRuta == null || b.diasRuta === '' ? null : Number(b.diasRuta);
  if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) fail('Indica entre 1 y 365 días de ruta');
  const deadline = b.plazo ? fecha(b.plazo) : departure && days ? new Date(Date.parse(departure)+days*86400000).toISOString() : null;
  if (departure && deadline && deadline < departure) fail('El plazo debe ser posterior a la salida');
  const template = b.plantillaId ? (await q.query('SELECT * FROM rutas_plantillas WHERE id=$1 FOR UPDATE', [id(b.plantillaId)])).rows[0] : null;
  if (b.plantillaId && !template) fail('Plantilla no válida');
  const warehouses=(await q.query('SELECT id FROM rutas_almacenes ORDER BY id')).rows;
  const warehouseId=b.almacenId ? id(b.almacenId) : warehouses.length===1 ? warehouses[0].id : null;
  if (warehouseId && !warehouses.some(w=>Number(w.id)===Number(warehouseId))) fail('Almacén no válido');
  // Identificamos cada salida por su ID; el nombre de la zona no necesita un contador.
  const name = b.nombre ? texto(b.nombre,150,'Nombre') : template ? template.nombre : 'Ruta de entrega';
  const limit=b.bloqueCbm==null||b.bloqueCbm===''?5:Number(b.bloqueCbm);
  if(!Number.isFinite(limit)||limit<0.0001||limit>1000000||Math.abs(Math.round(limit*10000)-limit*10000)>1e-6)fail('Capacidad de bloque no válida');
  const truck=b.tipoCamion||null, trucks=b.cantidadCamiones==null||b.cantidadCamiones===''?null:Number(b.cantidadCamiones);
  if(truck&&!['NPR','750','600'].includes(truck))fail('Tipo de camión no válido');
  if(trucks!==null&&(!Number.isInteger(trucks)||trucks<1||trucks>1000))fail('Cantidad de camiones no válida');
  const r = (await q.query('INSERT INTO rutas(nombre,plantilla_id,almacen_id,salida,plazo,creado_por,dias_ruta,bloque_cbm,tipo_camion,cantidad_camiones) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *', [name,template?.id||null,warehouseId,departure,deadline,req.user.id,days,limit,truck,trucks])).rows[0];
  await audit(q, req.user.id, r.id, null, 'ruta_creada', name); return r;
 })));
 app.get('/api/rutas', auth, operativo, wrap(async req => {
  await revisarVencimientos(db);
  const wid = req.user.rol === 'almacen' ? await wh(db, req.user) : null;
  return (await db.query(`SELECT r.*,a.nombre AS almacen,p.estados,p.nombre AS plantilla_nombre,
   (SELECT COUNT(*) FROM rutas_items i WHERE i.ruta_id=r.id AND i.estado<>'desasignada') AS envios,
   (SELECT COUNT(*) FROM rutas_items i WHERE i.ruta_id=r.id AND i.estado='entregada') AS entregados,
   (SELECT COUNT(*) FROM rutas_alertas al JOIN rutas_items i ON i.id=al.item_id WHERE i.ruta_id=r.id AND al.resuelta_en IS NULL) AS alertas
   FROM rutas r LEFT JOIN rutas_almacenes a ON a.id=r.almacen_id LEFT JOIN rutas_plantillas p ON p.id=r.plantilla_id
   WHERE NOT EXISTS(SELECT 1 FROM rutas_historial h WHERE h.ruta_id=r.id AND h.accion='ruta_eliminada')
   ${req.user.rol === 'almacen' ? 'AND r.almacen_id=$1' : ''} ORDER BY r.salida DESC,r.id DESC`, req.user.rol === 'almacen' ? [wid || 0] : [])).rows.map(r => ({ ...r, estados: r.estados ? JSON.parse(r.estados) : [], completada: Number(r.envios) > 0 && Number(r.envios) === Number(r.entregados) }));
 }));
 app.get('/api/rutas/:id', auth, operativo, wrap(async req => {
  const r = await ruta(db, req.user, req.params.id); await revisarVencimientos(db);
  const items = (await db.query(`SELECT i.*,e.numero,e.area_destino,c.nombre AS cliente,c.telefono,d.ciudad,d.direccion,
   rx.cbm AS cbm_confirmado,rx.almacen_id AS recibido_almacen,rx.recibido_en,e.cbm_packing_list AS cbm_previsto,co.id AS contenedor_id,co.numero AS contenedor
   FROM rutas_items i JOIN etiquetas e ON e.id=i.etiqueta_id JOIN clientes c ON c.id=e.cliente_id
   LEFT JOIN rutas_destinos d ON d.etiqueta_id=e.id LEFT JOIN rutas_recepciones rx ON rx.etiqueta_id=e.id LEFT JOIN contenedores co ON co.id=e.contenedor_id
   WHERE i.ruta_id=$1 ORDER BY i.id`, [r.id])).rows;
  const alerts = (await db.query('SELECT a.*,e.numero FROM rutas_alertas a JOIN rutas_items i ON i.id=a.item_id JOIN etiquetas e ON e.id=i.etiqueta_id WHERE i.ruta_id=$1 ORDER BY a.creado_en DESC', [r.id])).rows;
  const history = (await db.query('SELECT h.*,u.nombre AS usuario FROM rutas_historial h LEFT JOIN usuarios u ON u.id=h.usuario_id WHERE h.ruta_id=$1 ORDER BY h.id DESC', [r.id])).rows;
  return { ruta: r, items, alertas: alerts, historial: history };
 }));
 // Baja lógica por evento de auditoría: sin modificar registros ni FKs históricos.
 // El bloqueo de la ruta también serializa esta operación con plan, asignaciones y movimientos.
 app.delete('/api/rutas/:id', auth, manager, wrap(req => tx(db, async q => {
  const r = await ruta(q, req.user, req.params.id, true);
  if ((await q.query("SELECT id FROM rutas_items WHERE ruta_id=$1 AND (activo=TRUE OR estado<>'desasignada') LIMIT 1", [r.id])).rows.length)
   fail('La ruta tiene envíos asignados o entregados. Desasigna primero los pendientes; las rutas ejecutadas se conservan.', 409);
  if ((await q.query("SELECT id FROM rutas_historial WHERE ruta_id=$1 AND accion=ANY($2::text[]) LIMIT 1", [r.id,MOVIMIENTO])).rows.length)
   fail('La ruta tiene historial de movimientos y no se puede borrar.', 409);
  if ((await q.query('SELECT a.id FROM rutas_alertas a JOIN rutas_items i ON i.id=a.item_id WHERE i.ruta_id=$1 AND a.resuelta_en IS NULL LIMIT 1', [r.id])).rows.length)
   fail('Resuelve las alertas de la ruta antes de borrarla.', 409);
  const reason=texto(req.body?.motivo||'Borrado desde el panel',1000,'Motivo');
  await audit(q,req.user.id,r.id,null,'ruta_eliminada',reason);
  return {ok:true};
 })));
 app.post('/api/rutas/:id/asignaciones', auth, manager, wrap(req => tx(db, async q => {
  const r = await ruta(q, req.user, req.params.id, true);
  const raw = req.body.etiquetaIds; if (!Array.isArray(raw) || !raw.length || raw.length > 200) fail('Selecciona entre 1 y 200 shipping marks');
  const ids = [...new Set(raw.map(id))].sort((a,b) => a-b);
  const states = r.plantilla_id ? JSON.parse((await q.query('SELECT estados FROM rutas_plantillas WHERE id=$1', [r.plantilla_id])).rows[0].estados) : null;
  if ((await q.query("SELECT id FROM rutas_items WHERE ruta_id=$1 AND estado NOT IN ('pendiente','desasignada') LIMIT 1", [r.id])).rows.length) fail('La ruta ya inició su ejecución; crea otra salida', 409);
  for (const eid of ids) {
   const e = (await q.query('SELECT * FROM etiquetas WHERE id=$1 FOR UPDATE', [eid])).rows[0];
   if (!e) fail('Shipping mark no encontrado');
   if (e.tiene_subetiquetas || (await q.query('SELECT id FROM etiquetas WHERE etiqueta_padre_id=$1 LIMIT 1', [eid])).rows.length) fail('Asigna los shipping marks secundarios, no el principal agregado');
   const d = (await q.query('SELECT * FROM rutas_destinos WHERE etiqueta_id=$1', [eid])).rows[0];
   if (!e.area_destino || (states && !states.includes(e.area_destino)) || !d?.ciudad || !d?.direccion) fail(`Completa el destino de ${e.numero} y verifica que pertenezca a la zona de la ruta`);
   if ((await q.query("SELECT id FROM rutas_items WHERE etiqueta_id=$1 AND (activo=TRUE OR estado='entregada')", [eid])).rows.length) fail(`El shipping mark ${e.numero} ya está asignado o entregado`, 409);
   const receipt = (await q.query('SELECT almacen_id FROM rutas_recepciones WHERE etiqueta_id=$1', [eid])).rows[0];
   if (receipt && Number(receipt.almacen_id) !== Number(r.almacen_id)) fail(`El shipping mark ${e.numero} está recibido en otro almacén; selecciona una ruta de ese almacén`, 409);
   const i = (await q.query('INSERT INTO rutas_items(ruta_id,etiqueta_id,plazo) VALUES($1,$2,$3) RETURNING id', [r.id, eid, r.plazo])).rows[0];
   await audit(q, req.user.id, r.id, i.id, 'asignada', `Shipping mark ${e.numero}`);
  }
  return { ok: true, asignados: ids.length };
 })));
 app.delete('/api/rutas/items/:id', auth, manager, wrap(req => tx(db, async q => {
  const { row: i, route: r } = await item(q, req.user, req.params.id);
  if (!i.activo || i.estado !== 'pendiente') fail('Solo se pueden desasignar envíos pendientes', 409);
  const reason = texto(req.body.motivo, 1000, 'Motivo');
  await q.query("UPDATE rutas_items SET activo=FALSE,estado='desasignada',version=version+1,actualizado_en=CURRENT_TIMESTAMP WHERE id=$1", [i.id]);
  await resolver(q, req.user, i.id, reason); await audit(q, req.user.id, r.id, i.id, 'desasignada', reason); return { ok: true };
 })));
 app.put('/api/rutas/:id/plan',auth,operativo,wrap(req=>tx(db,async q=>{
  const r=await ruta(q,req.user,req.params.id,true), b=req.body;
  const departure=b.salida?fecha(b.salida):null, days=b.diasRuta==null||b.diasRuta===''?null:Number(b.diasRuta);
  if(days!==null&&(!Number.isInteger(days)||days<1||days>365))fail('Indica entre 1 y 365 días de ruta');
  const iniciada = (await q.query("SELECT id FROM rutas_items WHERE ruta_id=$1 AND estado NOT IN ('pendiente','desasignada') LIMIT 1",[r.id])).rows.length;
  // Una incidencia antes de la primera carga no debe bloquear el plan inicial.
  if(iniciada && ((r.salida && r.plazo) ||
    (await q.query("SELECT id FROM rutas_items WHERE ruta_id=$1 AND estado=ANY($2::text[]) UNION ALL SELECT id FROM rutas_historial WHERE ruta_id=$1 AND accion=ANY($2::text[]) LIMIT 1",[r.id,MOVIMIENTO])).rows.length))fail('La ruta ya inició; usa la reprogramación de plazo',409);
  let warehouseId=r.almacen_id;
  if(b.almacenId && MANAGERS.includes(req.user.rol)){
   warehouseId=id(b.almacenId);
   if(!(await q.query('SELECT id FROM rutas_almacenes WHERE id=$1',[warehouseId])).rows.length)fail('Almacén no válido');
   if((await q.query('SELECT i.id FROM rutas_items i JOIN rutas_recepciones rx ON rx.etiqueta_id=i.etiqueta_id WHERE i.ruta_id=$1 AND i.activo=TRUE AND rx.almacen_id<>$2 LIMIT 1',[r.id,warehouseId])).rows.length)fail('Hay recepciones en otro almacén',409);
  }
  const deadline=b.plazo?fecha(b.plazo):departure&&days?new Date(Date.parse(departure)+days*86400000).toISOString():r.plazo;
  if(departure&&deadline&&Date.parse(deadline)<Date.parse(departure))fail('El plazo no puede ser anterior a la salida');
  let limit=r.bloque_cbm,truck=r.tipo_camion,trucks=r.cantidad_camiones;
  // Almacén asignado: ruta() verifica alcance y el plan sigue bloqueado tras movimientos.
  // El almacén puede completar transporte, pero no alterar almacén ni capacidad de planificación.
  if(MANAGERS.includes(req.user.rol)){
   if(b.bloqueCbm!=null&&b.bloqueCbm!=='')limit=Number(b.bloqueCbm);
   if(!Number.isFinite(Number(limit))||Number(limit)<0.0001||Number(limit)>1000000||Math.abs(Math.round(Number(limit)*10000)-Number(limit)*10000)>1e-6)fail('Capacidad de bloque no válida');
  }
  if(b.tipoCamion!==undefined)truck=b.tipoCamion||null;
  if(b.cantidadCamiones!==undefined)trucks=b.cantidadCamiones==null||b.cantidadCamiones===''?null:Number(b.cantidadCamiones);
  if(truck&&!['NPR','750','600'].includes(truck))fail('Tipo de camión no válido');
  if(trucks!==null&&(!Number.isInteger(trucks)||trucks<1||trucks>1000))fail('Cantidad de camiones no válida');
  await q.query('UPDATE rutas SET salida=$1,dias_ruta=$2,plazo=$3,almacen_id=$4,bloque_cbm=$5,tipo_camion=$6,cantidad_camiones=$7 WHERE id=$8',[departure,days,deadline,warehouseId,limit,truck,trucks,r.id]);
  const items=(await q.query('SELECT * FROM rutas_items WHERE ruta_id=$1 AND activo=TRUE AND plazo_propio=FALSE FOR UPDATE',[r.id])).rows;
  for(const i of items){await q.query('UPDATE rutas_items SET plazo=$1,version=version+1 WHERE id=$2',[deadline,i.id]);if(String(deadline)!==String(i.plazo))await resolver(q,req.user,i.id,'Plan de ruta actualizado',true);}
  await audit(q,req.user.id,r.id,null,'plan_actualizado',`Salida: ${departure||'pendiente'}, días: ${days||'pendientes'}, plazo: ${deadline||'pendiente'}, camión: ${truck||'pendiente'}, cantidad: ${trucks??'pendiente'}`);return {ok:true};
 })));
 app.put('/api/rutas/:id/plazo', auth, manager, wrap(req => tx(db, async q => {
  const r = await ruta(q, req.user, req.params.id, true), deadline = fecha(req.body.plazo), reason = texto(req.body.motivo, 1000, 'Motivo');
  if (deadline && r.salida && Date.parse(deadline) < Date.parse(r.salida)) fail('El plazo no puede ser anterior a la salida');
  await q.query('UPDATE rutas SET plazo=$1 WHERE id=$2', [deadline, r.id]);
  const items = (await q.query('SELECT * FROM rutas_items WHERE ruta_id=$1 AND activo=TRUE AND plazo_propio=FALSE FOR UPDATE', [r.id])).rows;
  for (const i of items) { await q.query('UPDATE rutas_items SET plazo=$1,version=version+1 WHERE id=$2', [deadline, i.id]); if (Date.parse(deadline) !== Date.parse(i.plazo)) await resolver(q, req.user, i.id, `Reprogramación: ${reason}`, true); }
  await audit(q, req.user.id, r.id, null, 'plazo_ruta', `${deadline}: ${reason}`); return { ok: true };
 })));
 app.put('/api/rutas/items/:id/plazo', auth, manager, wrap(req => tx(db, async q => {
  const { row: i, route: r } = await item(q, req.user, req.params.id), own = req.body.plazo != null;
  if (!i.activo) fail('El envío está cerrado', 409);
  const deadline = own ? fecha(req.body.plazo) : r.plazo, reason = texto(req.body.motivo, 1000, 'Motivo');
  if (deadline && r.salida && Date.parse(deadline) < Date.parse(r.salida)) fail('El plazo no puede ser anterior a la salida');
  await q.query('UPDATE rutas_items SET plazo=$1,plazo_propio=$2,version=version+1 WHERE id=$3', [deadline, own, i.id]);
  if (Date.parse(deadline) !== Date.parse(i.plazo)) await resolver(q, req.user, i.id, `Reprogramación: ${reason}`, true); await audit(q, req.user.id, r.id, i.id, 'plazo_envio', `${deadline}: ${reason}`); return { ok: true };
 })));
 app.post('/api/rutas/items/:id/recepcion', auth, operativo, wrap(req => tx(db, async q => {
  const { row: i, route: r } = await item(q, req.user, req.params.id), value = req.body.cbm;
  if (!i.activo || !['pendiente','no_llego','extraviada','novedad'].includes(i.estado)) fail('Solo se confirma recepción antes de cargar el envío', 409);
  if(!r.almacen_id)fail('Asigna el almacén responsable antes de confirmar recepción',409);
  const cbm = Number(value); if (value == null || String(value).trim() === '' || !Number.isFinite(cbm) || cbm < 0 || cbm > 1000000) fail('Indica el CBM recibido, cero o mayor');
  if ((await q.query('SELECT etiqueta_id FROM rutas_recepciones WHERE etiqueta_id=$1', [i.etiqueta_id])).rows.length) fail('La recepción ya fue confirmada', 409);
  await q.query('INSERT INTO rutas_recepciones(etiqueta_id,almacen_id,cbm,recibido_por) VALUES($1,$2,$3,$4)', [i.etiqueta_id, r.almacen_id, cbm, req.user.id]);
  await audit(q, req.user.id, r.id, i.id, 'recepcion_venezuela', `${cbm.toFixed(3)} CBM, almacén ${r.almacen_id}`); return { ok: true };
 })));
 app.put('/api/rutas/items/:id/estado', auth, operativo, wrap(req => tx(db, async q => {
  const { row: i, route: r } = await item(q, req.user, req.params.id), b = req.body;
  if (!i.activo || Number(b.version) !== i.version) fail('El envío cambió; actualiza la pantalla', 409);
  if (!TRANSICIONES[i.estado]?.includes(b.estado)) fail('Transición de entrega no válida');
  const note = ['no_llego','extraviada','novedad'].includes(b.estado) ? texto(b.nota, 1000, 'Detalle de la incidencia') : String(b.nota || '').trim().slice(0,1000);
  if (MOVIMIENTO.includes(b.estado) && !(await q.query('SELECT etiqueta_id FROM rutas_recepciones WHERE etiqueta_id=$1 AND almacen_id=$2', [i.etiqueta_id, r.almacen_id])).rows.length) fail('Confirma primero la recepción en el almacén Venezuela de esta ruta', 409);
  if (MOVIMIENTO.includes(b.estado) && (!r.salida || !r.plazo)) fail('Completa la salida y el plazo del plan de ruta antes de cargar, retirar, trasladar o entregar', 409);
  await q.query('UPDATE rutas_items SET estado=$1,activo=$2,version=version+1,actualizado_en=CURRENT_TIMESTAMP WHERE id=$3', [b.estado, b.estado !== 'entregada', i.id]);
  if (b.estado === 'no_llego') await q.query("INSERT INTO rutas_alertas(item_id,tipo,clave) VALUES($1,'no_llego',$2) ON CONFLICT(item_id,tipo,clave) DO NOTHING", [i.id, String(i.version+1)]);
  if (b.estado === 'entregada') await resolver(q, req.user, i.id, 'Entrega confirmada');
  await audit(q, req.user.id, r.id, i.id, b.estado, `${i.estado} → ${b.estado}${note ? ': '+note : ''}`); return { ok: true };
 })));
 app.put('/api/rutas/alertas/:id/resolver', auth, manager, wrap(req => tx(db, async q => {
  const a = (await q.query('SELECT * FROM rutas_alertas WHERE id=$1', [id(req.params.id)])).rows[0]; if (!a) fail('Alerta no encontrada', 404);
  const { route: r } = await item(q, req.user, a.item_id), reason = texto(req.body.motivo, 1000, 'Resolución');
  const updated = await q.query('UPDATE rutas_alertas SET resuelta_en=CURRENT_TIMESTAMP,resuelta_por=$1,resolucion=$2 WHERE id=$3 AND resuelta_en IS NULL RETURNING id', [req.user.id, reason, a.id]);
  if (updated.rows.length) await audit(q, req.user.id, r.id, a.item_id, 'alerta_resuelta', reason); return { ok: true };
 })));
 app.get('/api/cron/rutas', wrap(async req => {
  const expected = process.env.CRON_SECRET, actual = String(req.headers.authorization || '');
  if (!expected || Buffer.byteLength(actual) !== Buffer.byteLength(`Bearer ${expected}`) || !crypto.timingSafeEqual(Buffer.from(actual), Buffer.from(`Bearer ${expected}`))) fail('No autorizado', 401);
  return { creadas: await revisarVencimientos(db) };
 }));
}
module.exports = { registrar, ensureSchema, revisarVencimientos, accesoOperativo, TRANSICIONES };
