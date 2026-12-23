/**
 * Facturación de servicios, pagos y comisiones por asesor.
 *
 * - Factura de servicios (formato «Factura_Servicios»): cliente, líneas con cajas / CBM / peso, tarifa de flete marítimo
 *   y terrestre, extra de despacho y total en USD. Se arma desde las etiquetas del cliente.
 * - Pagos: abonos por factura; el estado (pendiente / parcial / pagada) se deriva de lo abonado.
 * - Comisiones LCL: se generan al registrar CBM real recibido, con 5% del margen sobre $480/CBM por etiqueta. Se conserva la
 *   regla y la tasa usadas. El administrador puede cambiar reglas, recalcular las pendientes y marcarlas como pagadas.
 *
 * Permisos: solo el administrador crea, anula y registra pagos (así nadie se genera sus propias comisiones).
 * Cada asesor ve únicamente sus facturas y sus comisiones.
 */
const PDFDocument = require('pdfkit');
const jwt = require('jsonwebtoken');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const fcl = require('./fcl');
const { notaImportes, salidaConfirmada } = require('./notas-cobro');

const REGLA_LCL = 'lcl_etiqueta';
// La misma base monetaria, redondeada por etiqueta, alimenta las tres vistas y la factura.
const FLETE_ETIQUETA_SQL = 'ROUND(e.cbm_real_china * e.tarifa_lcl_usd_cbm, 2)';
const RECEPCION_FACTURABLE_SQL = `e.cbm_real_china > 0 AND e.tarifa_lcl_usd_cbm > 0 AND ${FLETE_ETIQUETA_SQL} > 0`;
const NO_FACTURADA_SQL = `NOT EXISTS (SELECT 1 FROM factura_items i JOIN facturas f ON f.id=i.factura_id
  WHERE i.etiqueta_id=e.id AND f.estado<>'anulada')`;
const TARIFA_MARITIMA = 660; // USD por CBM, igual que el cotizador de la web
const REGLAS = {
  porcentaje_total: 'Porcentaje sobre el total de la factura',
  porcentaje_flete: 'Porcentaje sobre el flete marítimo (CBM × tarifa)',
  fijo_cbm: 'Monto fijo por CBM',
  porcentaje_tarifa_base: 'Porcentaje sobre una tarifa base por CBM (más baja que la cobrada)',
};
const REGLA_POR_DEFECTO = { tipo: 'porcentaje_total', valor: 0 };

/* ---------- utilidades ---------- */

const num = (v) => {
  if (v === '' || v == null) return NaN;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
};
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const r3 = (n) => Math.round((n + Number.EPSILON) * 1000) / 1000;
const r4 = (n) => Math.round((n + Number.EPSILON) * 10000) / 10000;
const fecha = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null);
const texto = (v, max) => { const s = String(v ?? '').trim(); return s ? s.slice(0, max) : null; };
const iso = (v) => (v instanceof Date ? v.toISOString() : v ? String(v) : '');
const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const comprobanteUpload = multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:8,fieldSize:4096}}).single('proof');
function solicitarComprobante(req,res,next){
  if(!req.is('multipart/form-data'))return next();
  comprobanteUpload(req,res,err=>err?res.status(err.code==='LIMIT_FILE_SIZE'?413:400).json({error:'Comprobante inválido o mayor de 2 MB'}):next());
}
function tipoComprobante(buffer){
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>2*1024*1024)return null;
  if(buffer.subarray(0,5).toString('ascii')==='%PDF-')return 'application/pdf';
  if(buffer.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff])))return 'image/jpeg';
  if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  return null;
}

/**
 * Encabezado de los PDF con el logotipo horizontal oficial (manual de marca: sin deformar y con margen libre) y una
 * línea naranja #FF7303. Si la imagen no está, escribe el nombre.
 */
const LOGO_PDF = require('path').join(__dirname, 'public', 'img', 'marca', 'logo-horizontal.png');
function encabezadoPdf(doc, subtitulo) {
  try { doc.image(LOGO_PDF, 40, 34, { width: 170 }); } catch { doc.font('Helvetica-Bold').fontSize(20).fillColor('#001E52').text('CATAY CARGO', 40, 40); }
  doc.font('Helvetica').fontSize(10).fillColor('#4a5870').text(subtitulo, 40, 76);
  doc.moveTo(40, 92).lineTo(555, 92).lineWidth(1.5).strokeColor('#FF7303').stroke();
  doc.fillColor('#001E52');
}

/**
 * Teléfono → número para wa.me (solo dígitos, con código de país). Venezuela por defecto:
 * 0412-1234567 y 412-1234567 → 584121234567. Si ya trae código (+58…, +1…) se respeta. Devuelve null si no es utilizable.
 */
async function generarNotaPdf(PDFKit,nota){
  return new Promise((resolve,reject)=>{
    const doc=new PDFKit({size:'A4',margin:40});
    const chunks=[];doc.on('data',x=>chunks.push(x));doc.on('error',reject);doc.on('end',()=>resolve(Buffer.concat(chunks)));
    encabezadoPdf(doc,'Nota de cobro (no es factura fiscal)');
    doc.fontSize(14).font('Helvetica-Bold').text(nota.codigo,400,40,{width:155,align:'right'});
    doc.moveDown().fontSize(10).font('Helvetica').text('Cliente: '+nota.cliente+' · Código: '+(nota.clienteCodigo||'—'),40,105,{width:515});
    doc.text('Contenedor: '+nota.contenedor+' · Salida real China: '+nota.salida,{width:515});
    doc.text('Emisión: '+nota.fecha+' · Exigible cuando el contenedor llegue a Venezuela',{width:515});
    doc.moveDown();
    const cols=[[40,120,'Descripción'],[160,30,'Cajas'],[190,54,'CBM'],[244,59,'$/CBM'],[303,63,'Terrestre'],[366,54,'Extra'],[420,67,'Maquinaria'],[487,68,'Monto']];
    const header=()=>{
      const y=doc.y;doc.rect(40,y,515,20).fill('#001E52');doc.font('Helvetica-Bold').fontSize(8).fillColor('#FFFFFF');
      cols.forEach(([x,w,t])=>doc.text(t,x+3,y+6,{width:w-6,lineBreak:false}));
      doc.y=y+20;doc.font('Helvetica').fontSize(9).fillColor('#001E52');
    };header();
    for(const i of nota.items){
      const valores=[i.descripcion,String(i.cajas),i.cbm.toFixed(4),usd(i.tarifaMaritima),i.volumenTerrestre?usd(i.volumenTerrestre*i.tarifaTerrestre):'—',i.extra?usd(i.extra):'—',i.maquinaria?usd(i.maquinaria):'—',usd(i.monto)];
      const h=Math.max(24,doc.heightOfString(valores[0],{width:114})+10);
      if(doc.y+h>750){doc.addPage();header();}
      const y=doc.y;cols.forEach(([x,w],n)=>doc.text(valores[n],x+3,y+4,{width:w-6,lineBreak:n===0})); doc.y=y+h; doc.moveTo(40,doc.y).lineTo(555,doc.y).strokeColor('#cdd6e3').stroke();
    }
    if(doc.y>690)doc.addPage();
    const cajas=nota.items.reduce((s,i)=>s+i.cajas,0),cbm=nota.items.reduce((s,i)=>s+Math.round(i.cbm*10000),0)/10000;
    doc.moveDown().font('Helvetica-Bold').fontSize(10).text('Total cajas: '+cajas+'    |    CBM total: '+cbm.toFixed(4),40,doc.y,{width:515});
    doc.moveDown().font('Helvetica-Bold').fontSize(12).text('TOTAL USD: '+usd(nota.total),40,doc.y,{width:515,align:'right'});
    doc.font('Helvetica').fontSize(10).text('Saldo al emitir: '+usd(nota.total),{width:515,align:'right'});
    if(nota.motivo)doc.moveDown().text('Motivo de ajuste del mínimo: '+nota.motivo,{width:515});
    if(nota.observaciones)doc.moveDown().text('Observaciones: '+nota.observaciones,{width:515});
    doc.end();
  });
}

function numeroWhatsapp(telefono) {
  let d = String(telefono || '').replace(/\D/g, '').replace(/^00/, '');
  if (!d) return null;
  if (/^0[24]\d{9}$/.test(d)) d = `58${d.slice(1)}`; // 0412 1234567 / 0212 1234567
  else if (/^[24]\d{9}$/.test(d)) d = `58${d}`; // 412 1234567 (sin el 0 inicial)
  return d.length >= 11 && d.length <= 15 ? d : null;
}

const diasEntre = (desde, hasta) => Math.floor((Date.UTC(+hasta.slice(0, 4), +hasta.slice(5, 7) - 1, +hasta.slice(8, 10)) - Date.UTC(+desde.slice(0, 4), +desde.slice(5, 7) - 1, +desde.slice(8, 10))) / 86400000);

/** Monto de una línea: flete marítimo + traslado terrestre + extra de despacho. */
/** Para líneas manuales: monto acordado o CBM × tarifa, más terrestre y extra. */
function montoLinea({ cbm, tarifaMaritima, volumenTerrestre, tarifaTerrestre, extra, montoAcordado = null }) {
  const flete = montoAcordado != null ? montoAcordado : cbm * tarifaMaritima;
  return r2(flete + volumenTerrestre * tarifaTerrestre + extra);
}

function calcularComision(regla, items, total) {
  const valor = Number(regla.valor) || 0;
  const cbm = r3(items.reduce((s, i) => s + i.cbm, 0));
  if (regla.tipo === 'fijo_cbm') return { base: cbm, monto: r2(cbm * valor) };
  // Sobre una tarifa base por CBM más baja que la cobrada: base = CBM × tarifa base, y sobre eso el porcentaje.
  if (regla.tipo === 'porcentaje_tarifa_base') {
    const base = r2(cbm * (Number(regla.tarifaBase) || 0));
    return { base, monto: r2((base * valor) / 100) };
  }
  // Flete marítimo: el monto acordado de la línea o CBM × tarifa.
  const base = regla.tipo === 'porcentaje_flete' ? r2(items.reduce((s, i) => s + (i.montoAcordado != null ? i.montoAcordado : i.cbm * i.tarifaMaritima), 0)) : total;
  return { base, monto: r2((base * valor) / 100) };
}

async function reglaDe(db, asesoraId) {
  // Sin la migración 20261113000000 no existe tarifa_base: se leen solo tipo y valor.
  const leer = async (donde, params) => (await db.query(`SELECT tipo,valor,tarifa_base FROM comision_reglas WHERE ${donde}`, params).catch(() => db.query(`SELECT tipo,valor FROM comision_reglas WHERE ${donde}`, params))).rows[0];
  const propia = asesoraId ? await leer('asesora_id=$1', [asesoraId]) : null;
  const global = await leer('asesora_id IS NULL', []);
  const regla = propia || global || REGLA_POR_DEFECTO;
  // La tarifa base de la asesora; si su regla no la tiene, la de la regla global.
  const tarifaBase = regla.tarifa_base != null ? Number(regla.tarifa_base) : global?.tarifa_base != null ? Number(global.tarifa_base) : 0;
  return { tipo: regla.tipo, valor: Number(regla.valor), tarifaBase };
}

/* ---------- esquema ---------- */

async function ensureSchema(db) {
  await db.query('ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS tarifa_lcl_usd_cbm NUMERIC(10,2) CHECK (tarifa_lcl_usd_cbm > 0 AND tarifa_lcl_usd_cbm < 10000000)');
  await db.query(`CREATE TABLE IF NOT EXISTS facturas (
    id SERIAL PRIMARY KEY, codigo VARCHAR(40) UNIQUE,
    cliente_id INTEGER NOT NULL REFERENCES clientes(id) ON DELETE RESTRICT,
    asesora_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha_factura DATE NOT NULL, fecha_pedido DATE, fecha_carga DATE, fecha_estimada_llegada DATE,
    direccion VARCHAR(250), metodo_envio VARCHAR(100), metodo_pago VARCHAR(100), modo_entrega VARCHAR(100),
    forma_declarar VARCHAR(100), otros_servicios VARCHAR(250), observaciones TEXT,
    total NUMERIC(12,2) NOT NULL DEFAULT 0, pagado NUMERIC(12,2) NOT NULL DEFAULT 0,
    estado VARCHAR(20) NOT NULL DEFAULT 'emitida', creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.query(`CREATE TABLE IF NOT EXISTS factura_items (
    id SERIAL PRIMARY KEY, factura_id INTEGER NOT NULL REFERENCES facturas(id) ON DELETE CASCADE,
    etiqueta_id INTEGER REFERENCES etiquetas(id) ON DELETE SET NULL, descripcion VARCHAR(250) NOT NULL,
    cajas INTEGER NOT NULL DEFAULT 0, cbm NUMERIC(12,3) NOT NULL DEFAULT 0, peso NUMERIC(12,2) NOT NULL DEFAULT 0,
    tarifa_maritima NUMERIC(10,2) NOT NULL DEFAULT 660, volumen_terrestre NUMERIC(12,3) NOT NULL DEFAULT 0,
    tarifa_terrestre NUMERIC(10,2) NOT NULL DEFAULT 0, extra NUMERIC(10,2) NOT NULL DEFAULT 0,
    monto NUMERIC(12,2) NOT NULL DEFAULT 0)`);
  await db.query(`CREATE TABLE IF NOT EXISTS factura_pagos (
    id SERIAL PRIMARY KEY, factura_id INTEGER NOT NULL REFERENCES facturas(id) ON DELETE CASCADE,
    fecha DATE NOT NULL, monto NUMERIC(12,2) NOT NULL, metodo VARCHAR(100), referencia VARCHAR(150),
    creado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL, fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.query(`CREATE TABLE IF NOT EXISTS comision_reglas (
    id SERIAL PRIMARY KEY, asesora_id INTEGER UNIQUE REFERENCES usuarios(id) ON DELETE CASCADE,
    tipo VARCHAR(30) NOT NULL, valor NUMERIC(10,3) NOT NULL DEFAULT 0)`);
  // Migración 20261113000000: tarifa base de comisión y monto acordado por línea.
  await db.query('ALTER TABLE comision_reglas ADD COLUMN IF NOT EXISTS tarifa_base NUMERIC(10,2)');
  await db.query('ALTER TABLE factura_items ADD COLUMN IF NOT EXISTS monto_acordado NUMERIC(12,2)');
  await db.query(`CREATE TABLE IF NOT EXISTS comisiones (
    id SERIAL PRIMARY KEY, factura_id INTEGER NOT NULL REFERENCES facturas(id) ON DELETE CASCADE,
    factura_item_id INTEGER REFERENCES factura_items(id) ON DELETE CASCADE,
    asesora_id INTEGER REFERENCES usuarios(id) ON DELETE SET NULL, cliente_id INTEGER REFERENCES clientes(id) ON DELETE SET NULL,
    base NUMERIC(12,3) NOT NULL DEFAULT 0, regla VARCHAR(30) NOT NULL, tasa NUMERIC(10,3) NOT NULL DEFAULT 0,
    monto NUMERIC(12,2) NOT NULL DEFAULT 0, estado VARCHAR(20) NOT NULL DEFAULT 'pendiente',
    fecha_pago DATE, pagado_por INTEGER REFERENCES usuarios(id) ON DELETE SET NULL,
    fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.query('ALTER TABLE comisiones ADD COLUMN IF NOT EXISTS factura_item_id INTEGER REFERENCES factura_items(id) ON DELETE CASCADE');
  if (!db.isPostgres || db.isPostgres()) {
    await db.query('ALTER TABLE comisiones DROP CONSTRAINT IF EXISTS comisiones_factura_id_key');
  }
  await db.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_comisiones_factura_sin_detalle ON comisiones(factura_id) WHERE factura_item_id IS NULL');
  await db.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_comisiones_detalle ON comisiones(factura_item_id) WHERE factura_item_id IS NOT NULL');
  await db.query('CREATE INDEX IF NOT EXISTS idx_comisiones_factura ON comisiones(factura_id)');
  await db.query('ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS maquinaria_usd NUMERIC(10,2) NOT NULL DEFAULT 0');
  await db.query('ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS extra_despacho_usd NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK(extra_despacho_usd>=0)');
  await db.query('ALTER TABLE factura_items ADD COLUMN IF NOT EXISTS maquinaria_usd NUMERIC(10,2) NOT NULL DEFAULT 0');
  if (!db.isPostgres || db.isPostgres()) {
    const escala=(await db.query("SELECT numeric_scale FROM information_schema.columns WHERE table_schema='public' AND table_name='etiquetas' AND column_name='cbm_real_china'")).rows[0];
    // No reejecutar migraciones que recalculan comisiones con el CBM ampliado.
    if(Number(escala?.numeric_scale||0)<4){
      await db.query(require('fs').readFileSync(require('path').join(__dirname,'supabase/migrations/20261210000000_comisiones_recepcion.sql'),'utf8'));
      await db.query(require('fs').readFileSync(require('path').join(__dirname,'supabase/migrations/20261211000000_comisiones_margen_lcl.sql'),'utf8'));
    }
  }
  if (!db.isPostgres || db.isPostgres()) await db.query(require('fs').readFileSync(require('path').join(__dirname,'supabase/migrations/20261223000100_notas_cobro_contenedor.sql'),'utf8'));
}

/* ---------- rutas ---------- */

function registrar(app, { db, auth, intId, logAction, JWT_SECRET, PDFKit = PDFDocument }) {
  const soloAdmin = (req, res, next) => (req.user.rol === 'admin' ? next() : res.status(403).json({ error: 'Solo el administrador puede hacer esto' }));
  const FACTURA_SQL = `SELECT f.id,f.codigo,f.cliente_id,f.asesora_id,TO_CHAR(f.fecha_factura,'YYYY-MM-DD') AS fecha_factura,
      TO_CHAR(f.fecha_pedido,'YYYY-MM-DD') AS fecha_pedido,TO_CHAR(f.fecha_carga,'YYYY-MM-DD') AS fecha_carga,
      TO_CHAR(f.fecha_estimada_llegada,'YYYY-MM-DD') AS fecha_estimada_llegada,f.direccion,f.metodo_envio,f.metodo_pago,
      f.modo_entrega,f.forma_declarar,f.otros_servicios,f.observaciones,${db.isPostgres && !db.isPostgres() ? 'NULL AS contenedor_id,NULL AS contenedor_numero,NULL AS nota_sent_at' : 'f.contenedor_id,f.contenedor_numero,f.nota_sent_at'},f.total,f.pagado,f.estado,f.fecha_creacion,
      c.nombre AS cliente_nombre,c.apellido AS cliente_apellido,c.codigo_cliente,c.telefono AS cliente_telefono,
      u.nombre AS asesora_nombre,u.codigo_asesora
    FROM facturas f JOIN clientes c ON c.id=f.cliente_id LEFT JOIN usuarios u ON u.id=f.asesora_id`;

  const estadoPago = (f) => (f.estado === 'anulada' ? 'anulada' : Number(f.pagado) <= 0 ? (f.nota_sent_at ? 'enviada' : 'pendiente') : Number(f.pagado) + 0.005 >= Number(f.total) ? 'pagada' : 'parcial');

  const facturaOut = (f) => ({
    id: String(f.id), codigo: f.codigo, clientId: `c${f.cliente_id}`, clientCode: f.codigo_cliente || '',
    clientName: [f.cliente_nombre, f.cliente_apellido].filter(Boolean).join(' '), clientPhone: f.cliente_telefono || '',
    advisorId: f.asesora_id ? `u${f.asesora_id}` : '', advisorName: f.asesora_nombre || '', advisorCode: f.codigo_asesora || '',
    date: f.fecha_factura, orderDate: f.fecha_pedido || '', loadDate: f.fecha_carga || '', eta: f.fecha_estimada_llegada || '',
    address: f.direccion || '', shipping: f.metodo_envio || '', paymentMethod: f.metodo_pago || '', delivery: f.modo_entrega || '',
    declaration: f.forma_declarar || '', otherServices: f.otros_servicios || '', notes: f.observaciones || '',
    total: Number(f.total), paid: Number(f.pagado), balance: r2(Number(f.total) - Number(f.pagado)),
    isNote: !!f.contenedor_id, containerId: f.contenedor_id ? 'co'+f.contenedor_id : '', containerNumber: f.contenedor_numero || '', sentAt: iso(f.nota_sent_at), status: f.estado, paymentStatus: estadoPago(f), createdAt: iso(f.fecha_creacion),
  });

  const itemOut = (i) => ({
    id: String(i.id), labelId: i.etiqueta_id ? `l${i.etiqueta_id}` : '', description: i.descripcion, boxes: Number(i.cajas),
    cbm: Number(i.cbm), weight: Number(i.peso), seaRate: Number(i.tarifa_maritima), landVolume: Number(i.volumen_terrestre),
    landRate: Number(i.tarifa_terrestre), extra: Number(i.extra), machinery: Number(i.maquinaria_usd||0), amount: Number(i.monto),
    agreedAmount: i.monto_acordado != null ? Number(i.monto_acordado) : null,
  });

  const pagoOut = (p) => ({ id: String(p.id), date: p.fecha, amount: Number(p.monto), method: p.metodo || '', reference: p.referencia || '', proofType: p.proof_type || '', createdAt: iso(p.fecha_creacion) });

  const comisionOut = (c) => ({
    id: String(c.id), invoiceId: c.factura_id ? String(c.factura_id) : '', source: c.origen, labelId: c.etiqueta_id ? 'l'+c.etiqueta_id : '', cbm: Number(c.cbm_recibido || 0), seaRate: Number(c.tarifa_cbm || 0), invoiceCode: c.factura_codigo || c.etiqueta_numero || 'Recepción', invoiceDate: c.fecha_factura, invoiceTotal: Number(c.factura_total),
    invoiceStatus: c.factura_estado, advisorId: c.asesora_id ? `u${c.asesora_id}` : '', advisorName: c.asesora_nombre || '',
    clientId: c.cliente_id ? `c${c.cliente_id}` : '', clientCode: c.codigo_cliente || '', clientName: [c.cliente_nombre, c.cliente_apellido].filter(Boolean).join(' '),
    costBase: c.costo_base_cbm == null ? null : Number(c.costo_base_cbm), base: Number(c.base), rule: c.regla, labelNumber: c.etiqueta_numero || '', ruleLabel: c.regla === REGLA_LCL ? (c.costo_base_cbm == null ? 'LCL · 5% del flete por etiqueta (histórica)' : 'LCL · 5% del margen sobre $480/m³') : fcl.isFcl(c.regla) ? 'FCL · '+fcl.TIPOS[c.regla.slice(4)] : REGLAS[c.regla] || c.regla, rate: Number(c.tasa), amount: Number(c.monto),
    status: c.estado, paidDate: c.fecha_pago || '',
    category: fcl.isFcl(c.regla) ? 'fcl' : 'general', components: fcl.componentes(c.regla,c),
  });

  async function cargarFactura(id, user) {
    const r = await db.query(`${FACTURA_SQL} WHERE f.id=$1`, [id]);
    const f = r.rows[0];
    if (!f) return { error: [404, 'Factura no encontrada'] };
    if (user.rol !== 'admin' && f.asesora_id !== user.id) return { error: [403, 'No tienes permiso'] };
    return { f };
  }

  /** Valida líneas libres y toma las cifras LCL de las etiquetas ya bloqueadas. */
  function validarItems(entrada, recepciones, esNota = false) {
    const items = [];
    for (const [n, l] of entrada.entries()) {
      const etiquetaId = l?.labelId ? intId(l.labelId) : null;
      const recibida = recepciones.get(etiquetaId);
      const descripcion = texto(l?.description, 250);
      const cbm = recibida ? Number(recibida.cbm_real_china) : num(l?.cbm);
      const cajas = recibida ? Number(recibida.cajas_en_china ?? recibida.cajas_secundaria ?? 0)
        : l?.boxes === '' || l?.boxes == null ? 0 : Math.trunc(num(l.boxes));
      const peso = l?.weight === '' || l?.weight == null ? 0 : num(l.weight);
      const tarifaMaritima = recibida ? Number(recibida.tarifa_lcl_usd_cbm)
        : l?.seaRate === '' || l?.seaRate == null ? TARIFA_MARITIMA : num(l.seaRate);
      const volumenTerrestre = l?.landVolume === '' || l?.landVolume == null ? 0 : num(l.landVolume);
      const tarifaTerrestre = l?.landRate === '' || l?.landRate == null ? 0 : num(l.landRate);
      const extra = esNota && recibida ? Number(recibida.extra_despacho_usd||0) : l?.extra === '' || l?.extra == null ? 0 : num(l.extra);
      if (!descripcion) return { error: `Línea ${n + 1}: falta la descripción` };
      const campos = { cbm, cajas, peso, tarifaMaritima, volumenTerrestre, tarifaTerrestre, extra };
      if (Object.values(campos).some((v) => !Number.isFinite(v) || v < 0)) return { error: `Línea ${n + 1}: los números deben ser válidos y no negativos` };
      // Solo las líneas libres conservan el monto manual. En LCL nunca sustituye al flete recibido.
      const montoAcordado = recibida || l?.agreedAmount === '' || l?.agreedAmount == null ? null : num(l.agreedAmount);
      if (montoAcordado != null && (!Number.isFinite(montoAcordado) || montoAcordado < 0)) return { error: `Línea ${n + 1}: el monto manual debe ser un número no negativo` };
      if (!recibida && cbm === 0 && extra === 0 && !(montoAcordado > 0)) return { error: `Línea ${n + 1}: indica el CBM, un monto manual o un extra` };

      const fleteRecibido = recibida ? Number(recibida.flete) : null;
      const maquinaria = esNota && recibida ? Number(recibida.maquinaria_usd||0) : 0;
      if(!Number.isFinite(maquinaria)||maquinaria<0)return {error:'Cargo de maquinaria inválido'};
      const item = { etiquetaId, descripcion, cajas, cbm: r4(cbm), peso: r2(peso), tarifaMaritima: r2(tarifaMaritima), volumenTerrestre: r3(volumenTerrestre), tarifaTerrestre: r2(tarifaTerrestre), extra: r2(extra), maquinaria: r2(maquinaria), montoAcordado: montoAcordado != null ? r2(montoAcordado) : null, fleteRecibido };
      items.push({ ...item, monto: r2(montoLinea({ ...item, montoAcordado: fleteRecibido ?? item.montoAcordado }) + item.maquinaria) });
    }
    return { items };
  }

  /* ----- facturas ----- */

  app.get('/api/facturas', auth, async (req, res) => {
    try {
      const admin = req.user.rol === 'admin';
      const r = await db.query(`${FACTURA_SQL} ${admin ? '' : 'WHERE f.asesora_id=$1'} ORDER BY f.id DESC LIMIT 500`, admin ? [] : [req.user.id]);
      res.json(r.rows.map(facturaOut));
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudieron cargar las facturas' }); }
  });

  function etiquetasPorFacturar(req) {
    const params = [];
    const filtros = [RECEPCION_FACTURABLE_SQL, NO_FACTURADA_SQL];
    const asesora = req.user.rol === 'admin' ? intId(req.query.asesora) : req.user.id;
    if (asesora) {
      params.push(asesora);
      filtros.push(`COALESCE(e.asesora_id,c.asesora_id)=$${params.length}`);
    }
    const mes = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(req.query.mes || ''));
    if (mes) {
      const siguiente = mes[2] === '12' ? `${String(Number(mes[1]) + 1).padStart(4, '0')}-01` : `${mes[1]}-${String(Number(mes[2]) + 1).padStart(2, '0')}`;
      params.push(`${mes[0]}-01`, `${siguiente}-01`);
      filtros.push(`e.fecha_creacion >= $${params.length - 1} AND e.fecha_creacion < $${params.length}`);
    }
    return { params, origen: `FROM etiquetas e JOIN clientes c ON c.id=e.cliente_id WHERE ${filtros.join(' AND ')}` };
  }

  // Resumen calculado sobre las etiquetas guardadas, independiente del límite de la lista de facturas.
  app.get('/api/facturas/por-facturar', auth, async (req, res) => {
    try {
      const { params, origen } = etiquetasPorFacturar(req);
      const { rows: [r] } = await db.query(`SELECT COUNT(*) AS cantidad, COALESCE(SUM(${FLETE_ETIQUETA_SQL}),0) AS total
        ${origen}`, params);
      res.json({ total: Number(r.total), labels: Number(r.cantidad) });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: 'No se pudo cargar el monto por facturar' });
    }
  });

  /** Etiquetas del cliente todavía sin facturar, con las cifras listas para armar las líneas. */
  app.get('/api/facturas/pendientes/:clienteId', auth, soloAdmin, async (req, res) => {
    try {
      const clienteId = intId(req.params.clienteId);
      const r = await db.query(`SELECT e.id,e.numero,e.tipo_mercancia,e.cajas_en_china,
          CASE WHEN e.etiqueta_padre_id IS NOT NULL THEN e.cajas_packing_list END AS cajas_secundaria,
          e.cbm_real_china,e.tarifa_lcl_usd_cbm,${FLETE_ETIQUETA_SQL} AS flete
        FROM etiquetas e WHERE e.cliente_id=$1 AND e.contenedor_id IS NULL AND ${RECEPCION_FACTURABLE_SQL} AND ${NO_FACTURADA_SQL}
        ORDER BY e.id`, [clienteId]);
      res.json(r.rows.map((e) => ({
        labelId: `l${e.id}`, number: e.numero, description: e.tipo_mercancia || e.numero,
        boxes: Number(e.cajas_en_china ?? e.cajas_secundaria ?? 0), cbm: Number(e.cbm_real_china),
        seaRate: Number(e.tarifa_lcl_usd_cbm), freight: Number(e.flete),
      })));
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudieron cargar las etiquetas' }); }
  });

  app.get('/api/notas-cobro/contenedor/:id', auth, soloAdmin, async (req,res)=>{
    try{
      const id=intId(req.params.id);
      if(db.isPostgres&&!db.isPostgres())return res.status(503).json({error:'Las notas por contenedor requieren PostgreSQL'});
      const c=(await db.query("SELECT id,numero,estado,TO_CHAR(fecha_salida,'YYYY-MM-DD') AS fecha_salida FROM contenedores WHERE id=$1",[id])).rows[0];
      if(!c) return res.status(404).json({error:'Contenedor no encontrado'});
      const rows=(await db.query(`SELECT e.id,e.numero,e.tipo_mercancia,e.cliente_id,e.cbm_real_china,e.tarifa_lcl_usd_cbm,e.maquinaria_usd,e.extra_despacho_usd,COALESCE(e.cajas_en_china,CASE WHEN e.etiqueta_padre_id IS NOT NULL THEN e.cajas_packing_list END,0) AS cajas,${FLETE_ETIQUETA_SQL} AS flete,c.nombre,c.apellido,c.codigo_cliente,
        (SELECT f.codigo FROM factura_items i JOIN facturas f ON f.id=i.factura_id WHERE i.etiqueta_id=e.id AND f.estado<>'anulada' LIMIT 1) AS facturada,
        (SELECT f.id FROM facturas f WHERE f.cliente_id=e.cliente_id AND f.contenedor_id=e.contenedor_id AND f.estado<>'anulada' LIMIT 1) AS nota
        FROM etiquetas e JOIN clientes c ON c.id=e.cliente_id WHERE e.contenedor_id=$1 AND NOT (e.tiene_subetiquetas AND COALESCE(e.cbm_real_china,0)=0 AND COALESCE(e.cajas_en_china,0)=0 AND EXISTS(SELECT 1 FROM etiquetas hija WHERE hija.etiqueta_padre_id=e.id)) ORDER BY e.cliente_id,e.id`,[id])).rows;
      const clientes=new Map();
      for(const e of rows) {
        const g=clientes.get(e.cliente_id)||{clientId:'c'+e.cliente_id,name:[e.nombre,e.apellido].filter(Boolean).join(' '),code:e.codigo_cliente,existingNote:e.nota?String(e.nota):'',items:[]};
        g.items.push({labelId:'l'+e.id,description:[e.numero,e.tipo_mercancia].filter(Boolean).join(' · ').slice(0,250),boxes:Number(e.cajas),cbm:Number(e.cbm_real_china),seaRate:Number(e.tarifa_lcl_usd_cbm),freight:Number(e.flete),machinery:Number(e.maquinaria_usd||0),extra:Number(e.extra_despacho_usd||0),facturada:e.facturada});
        clientes.set(e.cliente_id,g);
      }
      res.json({number:c.numero,ready:salidaConfirmada(c,new Date().toISOString().slice(0,10)),departure:c.fecha_salida,clients:[...clientes.values()]});
    }catch(e){console.error(e);res.status(500).json({error:'No se pudieron preparar las notas'});}
  });
  app.post('/api/notas-cobro/:id/enviada',auth,soloAdmin,async(req,res)=>{
    try{
      const id=intId(req.params.id);
      const r=await db.query("UPDATE facturas SET nota_sent_at=COALESCE(nota_sent_at,CURRENT_TIMESTAMP) WHERE id=$1 AND contenedor_id IS NOT NULL AND estado<>'anulada' RETURNING id",[id]);
      if(!r.rows.length)return res.status(404).json({error:'Nota activa no encontrada'});
      await logAction(req.user.id,'Nota marcada como enviada','facturas',id,'Confirmación manual del operador');
      res.json({ok:true});
    }catch(e){console.error(e);res.status(500).json({error:'No se pudo marcar enviada'});}
  });

  app.get('/api/facturas/:id', auth, async (req, res) => {
    try {
      const { f, error } = await cargarFactura(intId(req.params.id), req.user);
      if (error) return res.status(error[0]).json({ error: error[1] });
      const items = (await db.query('SELECT * FROM factura_items WHERE factura_id=$1 ORDER BY id', [f.id])).rows;
      const proofColumn = f.contenedor_id && req.user.rol==='admin' ? ',comprobante_tipo AS proof_type' : '';
      const pagos = (await db.query("SELECT id,TO_CHAR(fecha,'YYYY-MM-DD') AS fecha,monto,metodo,referencia,fecha_creacion"+proofColumn+" FROM factura_pagos WHERE factura_id=$1 ORDER BY id", [f.id])).rows;
      res.json({ ...facturaOut(f), items: items.map(itemOut), payments: pagos.map(pagoOut) });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo cargar la factura' }); }
  });

  app.post('/api/facturas', auth, soloAdmin, async (req, res) => {
    let tx = null;
    try {
      const b = req.body || {};
      const clienteId = intId(b.clientId);
      const cliente = clienteId ? (await db.query('SELECT id,asesora_id,codigo_cliente,nombre,apellido FROM clientes WHERE id=$1', [clienteId])).rows[0] : null;
      if (!cliente) return res.status(400).json({ error: 'Elige un cliente válido' });
      const fechaFactura = b.containerId ? new Date().toISOString().slice(0,10) : fecha(b.date) || new Date().toISOString().slice(0, 10);
      if (!Array.isArray(b.items) || !b.items.length || b.items.length > (b.containerId ? 1000 : 100)) {
        return res.status(400).json({ error: 'Agrega entre 1 y 100 líneas por factura, o hasta 1000 por nota' });
      }
      const contenedorId = b.containerId ? intId(b.containerId) : null;
      if (contenedorId && db.isPostgres && !db.isPostgres()) return res.status(503).json({error:'Las notas por contenedor requieren PostgreSQL'});
      if (b.containerId && !contenedorId) return res.status(400).json({error:'Contenedor inválido'});
      if (contenedorId && b.items.some(i=>!i.labelId)) return res.status(400).json({error:'La nota agrupa etiquetas del contenedor; no admite líneas libres'});
      const vinculadas = b.items.filter((i) => i?.labelId);
      const ids = [...new Set(vinculadas.map((i) => intId(i.labelId)))].sort((a, b) => a - b);
      if (ids.some((id) => !id)) return res.status(400).json({ error: 'Etiqueta no válida' });
      if (ids.length !== vinculadas.length) return res.status(400).json({ error: 'Cada etiqueta solo puede aparecer una vez en la factura' });

      tx = await db.connect();
      await tx.query('BEGIN');
      const recepciones = new Map(), responsables = new Map();
      const rechazar = async (codigo, mensaje) => {
        await tx.query('ROLLBACK');
        return res.status(codigo).json({ error: mensaje });
      };
      let contenedor = null;
      if (contenedorId) {
        contenedor = (await tx.query("SELECT id,numero,estado,TO_CHAR(fecha_salida,'YYYY-MM-DD') AS fecha_salida FROM contenedores WHERE id=$1 FOR UPDATE",[contenedorId])).rows[0];
        if (!salidaConfirmada(contenedor,new Date().toISOString().slice(0,10))) return await rechazar(409,'Confirma la salida real de China antes de emitir la nota');
        const existente = (await tx.query("SELECT codigo FROM facturas WHERE cliente_id=$1 AND contenedor_id=$2 AND estado<>'anulada'",[clienteId,contenedorId])).rows[0];
        if (existente) return await rechazar(409,'Ya existe la nota '+existente.codigo+' para este cliente y contenedor. Si hay una etiqueta tardía, revisa la nota y su corrección; no emitas otra.');
        const grupo = (await tx.query('SELECT e.id FROM etiquetas e WHERE e.cliente_id=$1 AND e.contenedor_id=$2 AND NOT (e.tiene_subetiquetas AND COALESCE(e.cbm_real_china,0)=0 AND COALESCE(e.cajas_en_china,0)=0 AND EXISTS(SELECT 1 FROM etiquetas hija WHERE hija.etiqueta_padre_id=e.id)) ORDER BY e.id FOR UPDATE',[clienteId,contenedorId])).rows.map(x=>Number(x.id));
        if (grupo.length !== ids.length || grupo.some((id,i)=>id!==ids[i])) return await rechazar(409,'La nota debe incluir todas las etiquetas del cliente en este contenedor. Actualiza la lista.');
      }
      // Bloquea en orden estable. La contabilidad no usa el CBM, tarifa ni monto que trae el navegador.
      for (const eid of ids) {
        await tx.query('UPDATE etiquetas SET fecha_actualizacion=fecha_actualizacion WHERE id=$1 AND cliente_id=$2', [eid, clienteId]);
        const e = (await tx.query(`SELECT e.id,e.numero,e.contenedor_id,e.asesora_id,e.cbm_real_china,e.tarifa_lcl_usd_cbm,e.maquinaria_usd,e.extra_despacho_usd,e.cajas_en_china,
            CASE WHEN e.etiqueta_padre_id IS NOT NULL THEN e.cajas_packing_list END AS cajas_secundaria,
            ${FLETE_ETIQUETA_SQL} AS flete FROM etiquetas e WHERE e.id=$1 AND e.cliente_id=$2`, [eid, clienteId])).rows[0];
        if (!e || (contenedorId && Number(e.contenedor_id)!==contenedorId)) return await rechazar(400, 'Una etiqueta no pertenece a este cliente y contenedor');
        if (!contenedorId && e.contenedor_id) return await rechazar(409,'Esta etiqueta tiene contenedor. Emite la nota desde Facturar contenedor para no duplicar mínimos.');
        const dup = (await tx.query("SELECT f.codigo FROM factura_items fi JOIN facturas f ON f.id=fi.factura_id WHERE fi.etiqueta_id=$1 AND f.estado<>'anulada'", [eid])).rows[0];
        if (dup) return await rechazar(409, `Una etiqueta de este pedido ya está en la factura ${dup.codigo}`);
        if (!(Number(e.cbm_real_china) > 0 && Number(e.tarifa_lcl_usd_cbm) > 0 && Number(e.flete) > 0)) {
          return await rechazar(409, `La etiqueta ${e.numero} necesita CBM real recibido y una tarifa por CBM para poder facturarse`);
        }
        recepciones.set(eid, e);
        responsables.set(eid, e.asesora_id || cliente.asesora_id || null);
      }
      // Evita emitir por valores distintos a los que el operador revisó en pantalla.
      for (const l of vinculadas) {
        const e = recepciones.get(intId(l.labelId));
        if ((l.cbm !== undefined && num(l.cbm) !== Number(e.cbm_real_china))
          || (l.seaRate !== undefined && num(l.seaRate) !== Number(e.tarifa_lcl_usd_cbm)) || (contenedorId && l.machinery !== undefined && num(l.machinery)!==Number(e.maquinaria_usd||0)) || (contenedorId && l.extra !== undefined && num(l.extra)!==Number(e.extra_despacho_usd||0))) {
          return await rechazar(409, `Cambió el volumen, la tarifa o un cargo fijo de ${e.numero}. Vuelve a cargar las etiquetas antes de emitir.`);
        }
      }
      const { items, error } = validarItems(b.items, recepciones, !!contenedor);
      if (error) return await rechazar(400, error);
      let importes = null;
      if (contenedor) {
        // Los cargos fijos provienen de la etiqueta, separados de transporte y mínimo.
        try { importes = notaImportes(items, b.minimumOverride == null ? null : {ajuste:num(b.minimumOverride),motivo:b.minimumReason}); }
        catch(e){ return await rechazar(400,e.message); }
        if (importes.minimo) items.push({etiquetaId:null,descripcion:'Ajuste mínimo de flete por cliente y contenedor',cajas:0,cbm:0,peso:0,tarifaMaritima:0,volumenTerrestre:0,tarifaTerrestre:0,extra:0,montoAcordado:importes.minimo,monto:importes.minimo});
      }
      const total = r2(items.reduce((s, i) => s + i.monto, 0));
      const asesores = new Set([...responsables.values()].filter(Boolean));
      const asesoraId = (asesores.size === 1 ? [...asesores][0] : cliente.asesora_id) || null;
      // La factura no genera comisiones; LCL se devenga en la recepción de la etiqueta.
      const ins = await tx.query(
        `INSERT INTO facturas(cliente_id,asesora_id,fecha_factura,fecha_pedido,fecha_carga,fecha_estimada_llegada,direccion,metodo_envio,metodo_pago,modo_entrega,forma_declarar,otros_servicios,observaciones,total,creado_por)
         VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [clienteId, asesoraId, fechaFactura, fecha(b.orderDate), fecha(b.loadDate), fecha(b.eta), texto(b.address, 250), texto(b.shipping, 100), texto(b.paymentMethod, 100), texto(b.delivery, 100), texto(b.declaration, 100), texto(b.otherServices, 250), texto(b.notes, 2000), total, req.user.id]);
      const id = ins.rows[0].id;
      const codigo = `${contenedor?'NC':'F'}-${fechaFactura.slice(0, 4)}-${String(id).padStart(6, '0')}`;
      if (contenedor) await tx.query("UPDATE facturas SET contenedor_id=$1,contenedor_numero=$2,fecha_carga=$3,nota_minimo_original=$4,nota_minimo_motivo=$5 WHERE id=$6", [contenedorId,contenedor.numero,contenedor.fecha_salida,importes.minimoOriginal,b.minimumOverride == null ? null : texto(b.minimumReason,1000),id]);
      await tx.query('UPDATE facturas SET codigo=$1 WHERE id=$2', [codigo, id]);
      for (const i of items) {
        const linea = [id, i.etiquetaId, i.descripcion, i.cajas, i.cbm, i.peso, i.tarifaMaritima, i.volumenTerrestre, i.tarifaTerrestre, i.extra, i.monto,i.maquinaria||0];
        const conMonto = i.montoAcordado != null;
        if (conMonto) linea.push(i.montoAcordado);
        const { rows: [detalle] } = await tx.query(
          `INSERT INTO factura_items(factura_id,etiqueta_id,descripcion,cajas,cbm,peso,tarifa_maritima,volumen_terrestre,tarifa_terrestre,extra,monto,maquinaria_usd${conMonto ? ',monto_acordado' : ''})
           VALUES(${linea.map((_, idx) => '$' + (idx + 1)).join(',')}) RETURNING id`, linea);
      }
      if(contenedor){
        const pdf = await generarNotaPdf(PDFKit,{codigo,fecha:fechaFactura,contenedor:contenedor.numero,salida:contenedor.fecha_salida,cliente:[cliente.nombre,cliente.apellido].filter(Boolean).join(' '),clienteCodigo:cliente.codigo_cliente,items,total,notaMinimo:importes.minimo,motivo:b.minimumOverride==null?null:texto(b.minimumReason,1000),observaciones:texto(b.notes,2000)});
        await tx.query('UPDATE facturas SET nota_pdf=$1 WHERE id=$2',[pdf,id]);
      }
      await tx.query('COMMIT');
      await logAction(req.user.id, `${contenedor?'Nota de cobro':'Factura'} ${codigo} emitida`, 'facturas', id, `Cliente ${cliente.codigo_cliente || cliente.nombre}, total $${total.toFixed(2)}.`);
      res.status(201).json({ id: String(id), codigo, total, commission: null });
    } catch (e) {
      if (tx) await tx.query('ROLLBACK').catch(() => {});
      console.error(e);
      if(e.code==='23505'&&e.constraint==='idx_nota_cliente_contenedor')return res.status(409).json({error:'Ya existe una nota para este cliente y contenedor'});
      res.status(500).json({ error: 'No se pudo emitir el documento' });
    } finally {
      if (tx && typeof tx.release === 'function') tx.release();
    }
  });

  app.post('/api/facturas/:id/anular', auth, soloAdmin, async (req, res) => {
    let tx;
    try {
      tx=await db.connect();await tx.query('BEGIN');
      await tx.query('UPDATE facturas SET pagado=pagado WHERE id=$1',[intId(req.params.id)]);
      const f=(await tx.query('SELECT * FROM facturas WHERE id=$1',[intId(req.params.id)])).rows[0];
      const reject=async(status,error)=>{await tx.query('ROLLBACK');return res.status(status).json({error});};
      if(!f)return await reject(404,'Factura no encontrada');
      if(f.estado==='anulada')return await reject(409,'La factura ya está anulada');
      if(Number(f.pagado)>0)return await reject(409,'La factura tiene pagos registrados; elimínalos antes de anularla');
      const c=(await tx.query('SELECT estado FROM comisiones WHERE factura_id=$1 AND origen<>\'almacen\' AND estado=\'pagada\'',[f.id])).rows[0];
      if(c?.estado==='pagada')return await reject(409,'La comisión de esta factura ya se pagó; no se puede anular');
      await tx.query("UPDATE facturas SET estado='anulada' WHERE id=$1",[f.id]);
      await tx.query("UPDATE comisiones SET estado='anulada' WHERE factura_id=$1 AND origen<>'almacen'",[f.id]);
      await tx.query('COMMIT');
      await logAction(req.user.id, 'Factura '+f.codigo+' anulada','facturas',f.id,'Sus servicios quedan libres para volver a facturarse.');
      res.json({ok:true});
    }catch(e){if(tx)await tx.query('ROLLBACK').catch(()=>{});console.error(e);res.status(500).json({error:'No se pudo anular la factura'});}
    finally{if(tx)tx.release();}
  });

  /* ----- pagos ----- */

  async function recalcularPagado(facturaId) {
    const s = (await db.query('SELECT COALESCE(SUM(monto),0) AS t FROM factura_pagos WHERE factura_id=$1', [facturaId])).rows[0];
    await db.query('UPDATE facturas SET pagado=$1 WHERE id=$2', [r2(Number(s.t)), facturaId]);
  }

  app.post('/api/facturas/:id/pagos', auth, soloAdmin, solicitarComprobante, async (req, res) => {
    try {
      const { f, error } = await cargarFactura(intId(req.params.id), req.user);
      if (error) return res.status(error[0]).json({ error: error[1] });
      if (f.estado === 'anulada') return res.status(409).json({ error: 'La factura está anulada' });
      const proof=req.file?.buffer||null, proofType=proof?tipoComprobante(proof):null;
      if(proof&&(!f.contenedor_id||!proofType))return res.status(400).json({error:'Adjunta un comprobante PDF, JPEG o PNG válido de hasta 2 MB para esta nota'});
      const monto = num(req.body?.amount);
      if (f.contenedor_id && !String(req.body?.method || '').trim()) return res.status(400).json({error:'Indica el método del abono'});
      if (!Number.isFinite(monto) || monto <= 0) return res.status(400).json({ error: 'El monto debe ser mayor que cero' });
      const dia = fecha(req.body?.date) || new Date().toISOString().slice(0, 10);
      // Transacción con la factura bloqueada: dos abonos simultáneos no pueden pasarse del saldo.
      const tx = await db.connect();
      try {
        await tx.query('BEGIN');
        await tx.query('UPDATE facturas SET pagado=pagado WHERE id=$1', [f.id]);
        const actual = (await tx.query('SELECT estado,total,COALESCE((SELECT SUM(monto) FROM factura_pagos WHERE factura_id=$1),0) AS abonado FROM facturas WHERE id=$1', [f.id])).rows[0];
        if(actual.estado==='anulada'){await tx.query('ROLLBACK');return res.status(409).json({error:'La factura está anulada'});}
        const saldo = r2(Number(actual.total) - Number(actual.abonado));
        if (r2(monto) > saldo + 0.005) { await tx.query('ROLLBACK'); return res.status(400).json({ error: `El abono supera el saldo pendiente ($${saldo.toFixed(2)})` }); }
        if(proof) await tx.query('INSERT INTO factura_pagos(factura_id,fecha,monto,metodo,referencia,creado_por,comprobante_tipo,comprobante) VALUES($1,$2,$3,$4,$5,$6,$7,$8)', [f.id,dia,r2(monto),texto(req.body?.method,100),texto(req.body?.reference,150),req.user.id,proofType,proof]);
        else await tx.query('INSERT INTO factura_pagos(factura_id,fecha,monto,metodo,referencia,creado_por) VALUES($1,$2,$3,$4,$5,$6)', [f.id, dia, r2(monto), texto(req.body?.method, 100), texto(req.body?.reference, 150), req.user.id]);
        await tx.query('UPDATE facturas SET pagado=$1 WHERE id=$2', [r2(Number(actual.abonado) + r2(monto)), f.id]);
        await tx.query('COMMIT');
      } catch (e) {
        await tx.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        if (typeof tx.release === 'function') tx.release();
      }
      await logAction(req.user.id, `Pago de $${r2(monto).toFixed(2)} a ${f.codigo}`, 'facturas', f.id, texto(req.body?.reference, 150) || '');
      res.status(201).json({ ok: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo registrar el pago' }); }
  });

  app.get('/api/facturas/:id/pagos/:pagoId/comprobante',auth,soloAdmin,async(req,res)=>{
    try{
      const {f,error}=await cargarFactura(intId(req.params.id),req.user);
      if(error)return res.status(error[0]).json({error:error[1]});
      if(!f.contenedor_id)return res.status(404).json({error:'Comprobante no encontrado'});
      const p=(await db.query('SELECT comprobante_tipo,comprobante FROM factura_pagos WHERE id=$1 AND factura_id=$2',[intId(req.params.pagoId),f.id])).rows[0];
      if(!p?.comprobante)return res.status(404).json({error:'Comprobante no encontrado'});
      const ext={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'}[p.comprobante_tipo];
      if(!ext)return res.status(409).json({error:'Tipo de comprobante no válido'});
      res.setHeader('Content-Type',p.comprobante_tipo);res.setHeader('X-Content-Type-Options','nosniff');res.setHeader('Cache-Control','private, no-store');
      res.setHeader('Content-Disposition',`attachment; filename="comprobante-${intId(req.params.pagoId)}.${ext}"`);return res.end(p.comprobante);
    }catch(e){console.error(e);res.status(500).json({error:'No se pudo descargar el comprobante'});}
  });

  app.delete('/api/facturas/:id/pagos/:pagoId', auth, soloAdmin, async (req, res) => {
    try {
      const { f, error } = await cargarFactura(intId(req.params.id), req.user);
      if (error) return res.status(error[0]).json({ error: error[1] });
      const p = (await db.query('SELECT id,monto FROM factura_pagos WHERE id=$1 AND factura_id=$2', [intId(req.params.pagoId), f.id])).rows[0];
      if (!p) return res.status(404).json({ error: 'Pago no encontrado' });
      await db.query('DELETE FROM factura_pagos WHERE id=$1', [p.id]);
      await recalcularPagado(f.id);
      await logAction(req.user.id, `Pago eliminado de ${f.codigo}`, 'facturas', f.id, `Se quitó un abono de $${Number(p.monto).toFixed(2)}.`);
      res.json({ ok: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo eliminar el pago' }); }
  });

  /* ----- PDF ----- */

  /** Genera el PDF de una factura ya cargada (fila de FACTURA_SQL) y lo envía por `res`. Lo usan la ruta con sesión y el enlace temporal. */
  async function servirPdf(res, f, disposicion = 'attachment') {
    try {
      if(f.contenedor_id){
        const pdf=(await db.query('SELECT nota_pdf FROM facturas WHERE id=$1',[f.id])).rows[0]?.nota_pdf;
        if(!pdf)return res.status(409).json({error:'No se guardó el PDF original de esta nota'});
        if(f.estado==='anulada')return res.status(409).json({error:'Nota anulada'});
        res.setHeader('Content-Type','application/pdf');
        res.setHeader('Content-Disposition',`${disposicion}; filename="${String(f.codigo).replace(/[^A-Za-z0-9_-]/g,'_')}.pdf"`);
        return res.end(pdf);
      }
      const items = (await db.query('SELECT * FROM factura_items WHERE factura_id=$1 ORDER BY id', [f.id])).rows.map(itemOut);
      const fo = facturaOut(f);
      const doc = new PDFKit({ size: 'A4', margin: 40 });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `${disposicion}; filename="${fo.codigo.replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
      doc.pipe(res);
      const usd = (n) => `$${Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const comprobanteUpload = multer({storage:multer.memoryStorage(),limits:{fileSize:2*1024*1024,files:1,fields:8,fieldSize:4096}}).single('proof');
function solicitarComprobante(req,res,next){
  if(!req.is('multipart/form-data'))return next();
  comprobanteUpload(req,res,err=>err?res.status(err.code==='LIMIT_FILE_SIZE'?413:400).json({error:'Comprobante inválido o mayor de 2 MB'}):next());
}
function tipoComprobante(buffer){
  if(!Buffer.isBuffer(buffer)||!buffer.length||buffer.length>2*1024*1024)return null;
  if(buffer.subarray(0,5).toString('ascii')==='%PDF-')return 'application/pdf';
  if(buffer.subarray(0,3).equals(Buffer.from([0xff,0xd8,0xff])))return 'image/jpeg';
  if(buffer.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';
  return null;
}

      encabezadoPdf(doc, fo.isNote ? 'Nota de cobro (no es factura fiscal)' : 'Factura de servicios');
      doc.fillColor('#001E52').font('Helvetica-Bold').fontSize(14).text(fo.codigo, 400, 40, { width: 155, align: 'right' });
      if (fo.status === 'anulada') doc.fillColor('#b4492b').fontSize(12).text('ANULADA', 400, 60, { width: 155, align: 'right' });
      doc.fillColor('#001E52').font('Helvetica').fontSize(10);

      let y = 100;
      const dato = (k, v, x) => { doc.font('Helvetica-Bold').text(`${k}: `, x, y, { continued: true }).font('Helvetica').text(v || '—', { width: 240 }); };
      dato(fo.isNote?'Fecha de emisión':'Fecha de facturación', fo.date, 40); dato(fo.isNote?'Código de nota':'Código de factura', fo.codigo, 310); y += 16;
      dato('Cliente', fo.clientName, 40); dato('Código de cliente', fo.clientCode, 310); y += 16;
      dato('Código de vendedor', fo.advisorCode, 40); dato('Teléfono', fo.clientPhone, 310); y += 16;
      dato('Fecha del pedido', fo.orderDate, 40); dato('Fecha de la carga', fo.loadDate, 310); y += 16;
      dato(fo.isNote?'Contenedor':'Llegada estimada', fo.isNote?fo.containerNumber:fo.eta, 40); dato('Dirección', fo.address, 310); y += 16;
      dato('Método de envío', fo.shipping, 40); dato('Método de pago', fo.paymentMethod, 310); y += 16;
      dato('Modo de entrega', fo.delivery, 40); dato('Forma de declarar', fo.declaration, 310); y += 16;
      if (fo.otherServices) { dato('Otros servicios', fo.otherServices, 40); y += 16; }

      y += 10;
      const cols = fo.isNote ? [[40,135,'Descripción'],[175,33,'Cajas'],[208,57,'CBM'],[265,60,'$/CBM'],[325,65,'Terrestre'],[390,75,'Maquinaria'],[465,90,'Monto']] : [[40, 24, '№'], [64, 150, 'Descripción'], [214, 40, 'Cajas'], [254, 55, 'CBM'], [309, 50, 'Peso kg'], [359, 62, '$/CBM'], [421, 62, 'Terrestre'], [483, 72, 'Monto']];
      doc.rect(40, y, 515, 18).fill('#001E52');
      doc.fillColor('#f2f5fa').font('Helvetica-Bold').fontSize(8.5);
      cols.forEach(([x, w, t]) => doc.text(t, x + 3, y + 5, { width: w - 6 }));
      y += 18;
      doc.fillColor('#001E52').font('Helvetica').fontSize(9);
      items.forEach((i, n) => {
        if (y > 740) { doc.addPage(); y = 40; }
        const terrestre = i.landVolume * i.landRate + i.extra;
        const fila = fo.isNote ? [i.description,String(i.boxes),i.cbm.toFixed(4),usd(i.seaRate),i.landVolume?usd(i.landVolume*i.landRate):'—',i.extra?usd(i.extra):'—',usd(i.amount)] : [String(n + 1), i.description, String(i.boxes), i.cbm.toFixed(4), i.weight ? i.weight.toFixed(2) : '—', usd(i.seaRate), terrestre ? usd(terrestre) : '—', usd(i.amount)];
        cols.forEach(([x, w], k) => doc.text(fila[k], x + 3, y + 4, { width: w - 6, ellipsis: true, lineBreak: false }));
        y += 18;
        doc.moveTo(40, y).lineTo(555, y).strokeColor('#cdd6e3').lineWidth(0.5).stroke();
      });
      y += 12;
      doc.font('Helvetica-Bold').fontSize(12).text(`TOTAL: ${usd(fo.total)}`, 40, y, { width: 515, align: 'right' });
      y += 18;
      doc.font('Helvetica').fontSize(10).text(`Pagado: ${usd(fo.paid)}   ·   Saldo: ${usd(fo.balance)}`, 40, y, { width: 515, align: 'right' });
      if (fo.notes) { y += 28; doc.font('Helvetica-Bold').text('Observaciones', 40, y); doc.font('Helvetica').text(fo.notes, 40, y + 14, { width: 515 }); }
      doc.fontSize(8).fillColor('#78849a').text('Tarifas referenciales; los valores pueden variar según mercancía, modalidad, volumen y destino.', 40, 790, { width: 515, align: 'center' });
      doc.end();
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.status(500).json({ error: 'No se pudo generar el PDF' });
    }
  }

  app.get('/api/facturas/:id/pdf', auth, async (req, res) => {
    try {
      const { f, error } = await cargarFactura(intId(req.params.id), req.user);
      if (error) return res.status(error[0]).json({ error: error[1] });
      return servirPdf(res, f);
    } catch (e) { console.error(e); if (!res.headersSent) res.status(500).json({ error: 'No se pudo generar el PDF' }); }
  });

  /* ----- Enviar la factura por WhatsApp: enlace temporal al PDF (WhatsApp no deja adjuntar desde un enlace) ----- */

  const ENLACE_DIAS = 14;
  const limiteEnlace = rateLimit({ windowMs: 15 * 60 * 1000, limit: 60, standardHeaders: true, legacyHeaders: false, message: 'Demasiadas solicitudes. Intenta de nuevo en unos minutos.' });

  /** Base pública para armar enlaces: PUBLIC_URL si está definida (recomendado); si no, el host de la solicitud del administrador. */
  const baseUrl = (req) => String(process.env.PUBLIC_URL || `${req.protocol}://${req.get('host')}`).replace(/\/$/, '');

  app.post('/api/facturas/:id/enlace', auth, soloAdmin, async (req, res) => {
    try {
      const { f, error } = await cargarFactura(intId(req.params.id), req.user);
      if (error) return res.status(error[0]).json({ error: error[1] });
      if (f.estado === 'anulada') return res.status(409).json({ error: 'La factura está anulada' });
      const token = jwt.sign({ typ: 'factura', fid: f.id }, JWT_SECRET, { expiresIn: `${ENLACE_DIAS}d` });
      const url = `${baseUrl(req)}/f/${token}`;
      const fo = facturaOut(f);
      const numero = numeroWhatsapp(fo.clientPhone);
      const mensaje = `Hola ${fo.clientName}, te compartimos tu ${fo.isNote?'nota de cobro':'factura'} ${fo.codigo} por ${usd(fo.total)}${fo.balance > 0.005 ? ` (saldo pendiente ${usd(fo.balance)})` : ' (pagada)'}. Puedes verla aquí (válido ${ENLACE_DIAS} días): ${url}`;
      await logAction(req.user.id, `Enlace de ${f.codigo} generado`, 'facturas', f.id, 'Para enviar por WhatsApp.');
      res.json({ url, days: ENLACE_DIAS, phone: numero, message: mensaje, whatsapp: numero ? `https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}` : null });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo generar el enlace' }); }
  });

  /** Descarga pública (sin sesión) con el enlace firmado y de vida corta. Solo entrega el PDF de esa factura. */
  app.get('/f/:token', limiteEnlace, async (req, res) => {
    try {
      const p = jwt.verify(String(req.params.token), JWT_SECRET);
      if (p.typ !== 'factura' || !Number.isInteger(p.fid)) throw new Error('token');
      const f = (await db.query(`${FACTURA_SQL} WHERE f.id=$1`, [p.fid])).rows[0];
      if (!f) return res.status(404).send('Factura no encontrada');
      res.setHeader('Cache-Control', 'private, no-store');
      return servirPdf(res, f, 'inline'); // se abre en el navegador del teléfono
    } catch (e) {
      res.status(410).type('text/plain').send('Este enlace venció o no es válido. Pide uno nuevo.');
    }
  });

  /* ----- comisiones ----- */

  // Alias compatible para clientes anteriores: devuelve el pendiente LCL real, sin condicionarlo a facturas.
  app.get('/api/comisiones/estimadas', auth, async (req,res)=>{
    try {
      const advisor=req.user.rol==='admin'?intId(req.query.asesora):req.user.id;
      const params=[],filters=["m.origen='almacen'","m.estado='pendiente'"];
      if(advisor){params.push(advisor);filters.push(`m.asesora_id=$${params.length}`);}
      if(/^\d{4}-(0[1-9]|1[0-2])$/.test(String(req.query.mes||''))){params.push(req.query.mes);filters.push(`TO_CHAR(m.fecha_devengo,'YYYY-MM')=$${params.length}`);}
      const rows=(await db.query(`SELECT m.asesora_id,u.nombre,m.monto FROM comisiones m LEFT JOIN usuarios u ON u.id=m.asesora_id WHERE ${filters.join(' AND ')}`,params)).rows;
      const groups=new Map();
      for(const m of rows){const key='u'+m.asesora_id,a=groups.get(key)||{advisorId:key,advisorName:m.nombre||'Asesor no disponible',estimated:0};a.estimated=r2(a.estimated+Number(m.monto));groups.set(key,a);}
      res.json({total:r2(rows.reduce((s,m)=>s+Number(m.monto),0)),labels:rows.length,...(req.user.rol==='admin'?{byAdvisor:[...groups.values()].sort((a,b)=>b.estimated-a.estimated)}:{})});
    }catch(e){console.error(e);res.status(500).json({error:'No se pudieron cargar las comisiones de almacén'});}
  });


  const COMISION_SQL = `SELECT fe.comision_carga,fe.comision_nacionalizacion,m.id,m.factura_id,m.origen,m.etiqueta_id,m.cbm_recibido,m.tarifa_cbm,m.costo_base_cbm,m.asesora_id,m.cliente_id,m.base,m.regla,m.tasa,m.monto,m.estado,TO_CHAR(m.fecha_pago,'YYYY-MM-DD') AS fecha_pago,
      f.codigo AS factura_codigo,TO_CHAR(COALESCE(m.fecha_devengo,f.fecha_factura),'YYYY-MM-DD') AS fecha_factura,f.total AS factura_total,f.estado AS factura_estado,
      u.nombre AS asesora_nombre,c.nombre AS cliente_nombre,c.apellido AS cliente_apellido,c.codigo_cliente, COALESCE(m.etiqueta_numero,e.numero) AS etiqueta_numero
    FROM comisiones m LEFT JOIN fcl_emisiones fe ON fe.factura_id=m.factura_id LEFT JOIN facturas f ON f.id=m.factura_id LEFT JOIN usuarios u ON u.id=m.asesora_id LEFT JOIN clientes c ON c.id=m.cliente_id
    LEFT JOIN factura_items li ON li.id=m.factura_item_id LEFT JOIN etiquetas e ON e.id=li.etiqueta_id`;

  app.get('/api/comisiones', auth, async (req, res) => {
    try {
      const admin = req.user.rol === 'admin';
      const asesora = admin ? intId(req.query.asesora) : req.user.id; // el asesor solo ve las suyas, aunque pida otra
      const filtros = [], params = [];
      if (asesora) { params.push(asesora); filtros.push(`m.asesora_id=$${params.length}`); }
      if (['pendiente', 'pagada', 'anulada'].includes(req.query.estado)) { params.push(req.query.estado); filtros.push(`m.estado=$${params.length}`); }
      // LCL por fecha de recepción; facturas históricas y FCL por su fecha de emisión.
      const mes = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(String(req.query.mes || ''));
      if (mes) {
        const ultimo = new Date(Date.UTC(Number(mes[1]), Number(mes[2]), 0)).getUTCDate();
        params.push(`${mes[0]}-01`, `${mes[0]}-${String(ultimo).padStart(2, '0')}`);
        filtros.push(`COALESCE(m.fecha_devengo,f.fecha_factura) BETWEEN $${params.length - 1} AND $${params.length}`);
      }
      const rows = (await db.query(`${COMISION_SQL} ${filtros.length ? 'WHERE ' + filtros.join(' AND ') : ''} ORDER BY m.id DESC`, params)).rows.map(comisionOut);
      if (!admin) for (const c of rows) if (c.rule === REGLA_LCL) c.invoiceTotal = c.costBase == null ? c.base : r2(c.cbm*c.seaRate);
      const vigentes = rows.filter((c) => c.status !== 'anulada');
      const suma = (arr) => r2(arr.reduce((s, c) => s + c.amount, 0));
      const porCliente = new Map(), facturasContadas = new Set();
      for (const c of vigentes) {
        const k = c.clientId || 'sin';
        const a = porCliente.get(k) || { clientId: c.clientId, clientCode: c.clientCode, clientName: c.clientName, invoices: 0, billed: 0, generated: 0, pending: 0, paid: 0 };
        if (c.invoiceId && !facturasContadas.has(c.invoiceId)) {
          a.invoices++;
          if (!asesora || c.rule !== REGLA_LCL) a.billed = r2(a.billed + c.invoiceTotal);
          facturasContadas.add(c.invoiceId);
        }
        if (c.invoiceId && asesora && c.rule === REGLA_LCL) a.billed = r2(a.billed + c.invoiceTotal);
        a.generated = r2(a.generated + c.amount);
        if (c.status === 'pagada') a.paid = r2(a.paid + c.amount); else a.pending = r2(a.pending + c.amount);
        porCliente.set(k, a);
      }
      const porAsesor = new Map();
      if (admin) {
        for (const c of vigentes) {
          const a = porAsesor.get(c.advisorId) || { advisorId: c.advisorId, advisorName: c.advisorName || 'Sin asesor', generated: 0, pending: 0, paid: 0 };
          a.generated = r2(a.generated + c.amount);
          if (c.status === 'pagada') a.paid = r2(a.paid + c.amount); else a.pending = r2(a.pending + c.amount);
          porAsesor.set(c.advisorId, a);
        }
      }
      res.json({
        items: rows,
        totals: { generated: suma(vigentes), pending: suma(vigentes.filter((c) => c.status === 'pendiente')), paid: suma(vigentes.filter((c) => c.status === 'pagada')) },
        byClient: [...porCliente.values()].sort((a, b) => b.generated - a.generated),
        byAdvisor: [...porAsesor.values()].sort((a, b) => b.generated - a.generated),
        rule: admin ? null : await reglaDe(db, req.user.id),
        byType: ['general','fcl_carga','fcl_nacionalizacion'].map(type=>{
          const parts=vigentes.flatMap(c=>(c.category==='fcl'?c.components:[{type:'general',amount:c.amount}]).filter(p=>p.type===type).map(p=>({...p,status:c.status})));
          const sum=state=>r2(parts.filter(p=>!state||p.status===state).reduce((n,p)=>n+p.amount,0));
          return {type,label:{general:'Comisiones generales',fcl_carga:'FCL · carga',fcl_nacionalizacion:'FCL · agenciamiento'}[type],generated:sum(),pending:sum('pendiente'),paid:sum('pagada')};
        }),
        rules: REGLAS,
      });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudieron cargar las comisiones' }); }
  });

  app.get('/api/comisiones/reglas', auth, soloAdmin, async (req, res) => {
    try {
      const r = (await db.query('SELECT asesora_id,tipo,valor,tarifa_base FROM comision_reglas').catch(() => db.query('SELECT asesora_id,tipo,valor FROM comision_reglas'))).rows;
      const tb = (x) => (x?.tarifa_base != null ? Number(x.tarifa_base) : null);
      const global = r.find((x) => x.asesora_id == null);
      res.json({
        types: REGLAS,
        global: global ? { type: global.tipo, value: Number(global.valor), baseRate: tb(global) } : { type: REGLA_POR_DEFECTO.tipo, value: REGLA_POR_DEFECTO.valor, baseRate: null, unset: true },
        advisors: r.filter((x) => x.asesora_id != null).map((x) => ({ advisorId: `u${x.asesora_id}`, type: x.tipo, value: Number(x.valor), baseRate: tb(x) })),
      });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudieron cargar las reglas' }); }
  });

  app.put('/api/comisiones/reglas', auth, soloAdmin, async (req, res) => {
    try {
      const b = req.body || {};
      const tipo = String(b.type || '');
      const valor = num(b.value);
      if (!REGLAS[tipo]) return res.status(400).json({ error: 'Tipo de regla no válido' });
      if (!Number.isFinite(valor) || valor < 0 || (tipo !== 'fijo_cbm' && valor > 100)) return res.status(400).json({ error: tipo === 'fijo_cbm' ? 'El monto por CBM debe ser un número no negativo' : 'El porcentaje debe estar entre 0 y 100' });
      const asesoraId = b.advisorId ? intId(b.advisorId) : null;
      if (asesoraId && !(await db.query("SELECT 1 AS x FROM usuarios WHERE id=$1 AND rol='asesora'", [asesoraId])).rows.length) return res.status(400).json({ error: 'Asesor no válido' });
      // Tarifa base por CBM (solo para «porcentaje sobre tarifa base»). Vacía en una asesora = usa la de la regla global.
      const tarifaBase = b.baseRate === '' || b.baseRate == null ? null : num(b.baseRate);
      if (tipo === 'porcentaje_tarifa_base') {
        if (tarifaBase != null && (!Number.isFinite(tarifaBase) || tarifaBase <= 0)) return res.status(400).json({ error: 'La tarifa base por CBM debe ser mayor que cero' });
        if (tarifaBase == null && !asesoraId) return res.status(400).json({ error: 'Indica la tarifa base por CBM (por ejemplo 500)' });
        if (tarifaBase != null && tarifaBase >= TARIFA_MARITIMA) return res.status(400).json({ error: `La tarifa base debe ser más baja que la tarifa marítima (${TARIFA_MARITIMA} $/CBM)` });
      }
      const columnas = tipo === 'porcentaje_tarifa_base' ? ',tarifa_base' : '';
      const conTarifa = tipo === 'porcentaje_tarifa_base' ? [tarifaBase] : [];
      if (asesoraId) {
        await db.query('DELETE FROM comision_reglas WHERE asesora_id=$1', [asesoraId]);
        await db.query(`INSERT INTO comision_reglas(asesora_id,tipo,valor${columnas}) VALUES($1,$2,$3${conTarifa.length ? ',$4' : ''})`, [asesoraId, tipo, valor, ...conTarifa]);
      } else {
        await db.query('DELETE FROM comision_reglas WHERE asesora_id IS NULL');
        await db.query(`INSERT INTO comision_reglas(asesora_id,tipo,valor${columnas}) VALUES(NULL,$1,$2${conTarifa.length ? ',$3' : ''})`, [tipo, valor, ...conTarifa]);
      }
      await logAction(req.user.id, 'Regla de comisión actualizada', 'comision_reglas', asesoraId || 0, `${asesoraId ? `Asesor u${asesoraId}` : 'Global'}: ${REGLAS[tipo]} = ${valor}${tarifaBase != null && tipo === 'porcentaje_tarifa_base' ? ` sobre ${tarifaBase} $/CBM` : ''}.`);
      res.json({ ok: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo guardar la regla' }); }
  });

  /** Quita la regla propia de un asesor (vuelve a aplicarle la global). */
  app.delete('/api/comisiones/reglas/:asesoraId', auth, soloAdmin, async (req, res) => {
    try {
      await db.query('DELETE FROM comision_reglas WHERE asesora_id=$1', [intId(req.params.asesoraId)]);
      res.json({ ok: true });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo quitar la regla' }); }
  });

  /** Vuelve a calcular las comisiones PENDIENTES con la regla vigente. Las pagadas no se tocan nunca. */
  app.post('/api/comisiones/recalcular', auth, soloAdmin, async (req, res) => {
    try {
      const pend = (await db.query(`SELECT m.id,m.factura_id,m.asesora_id,f.total FROM comisiones m JOIN facturas f ON f.id=m.factura_id WHERE m.estado='pendiente' AND f.estado='emitida' AND m.regla NOT IN ('fcl_carga','fcl_nacionalizacion','fcl_ambos','lcl_etiqueta')`)).rows;
      let cambiadas = 0;
      for (const m of pend) {
        const filas = (await db.query('SELECT cbm,tarifa_maritima,monto_acordado FROM factura_items WHERE factura_id=$1', [m.factura_id]).catch(() => db.query('SELECT cbm,tarifa_maritima FROM factura_items WHERE factura_id=$1', [m.factura_id]))).rows;
        const items = filas.map((i) => ({ cbm: Number(i.cbm), tarifaMaritima: Number(i.tarifa_maritima), montoAcordado: i.monto_acordado != null ? Number(i.monto_acordado) : null }));
        const regla = await reglaDe(db, m.asesora_id);
        const c = calcularComision(regla, items, Number(m.total));
        await db.query("UPDATE comisiones SET base=$1,regla=$2,tasa=$3,monto=$4 WHERE id=$5 AND estado='pendiente' AND regla NOT IN ('fcl_carga','fcl_nacionalizacion','fcl_ambos','lcl_etiqueta')", [c.base, regla.tipo, regla.valor, c.monto, m.id]);
        cambiadas++;
      }
      await logAction(req.user.id, 'Comisiones pendientes recalculadas', 'comisiones', 0, `${cambiadas} comisión(es).`);
      res.json({ ok: true, recalculated: cambiadas });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudieron recalcular las comisiones' }); }
  });

  app.post('/api/comisiones/pagar', auth, soloAdmin, async (req,res)=>{
    let tx;
    try {
      const ids=[...new Set((Array.isArray(req.body?.ids)?req.body.ids:[]).map(intId).filter(Number.isInteger))].slice(0,500);
      if(!ids.length)return res.status(400).json({error:'Elige al menos una comisión'});
      const dia=fecha(req.body?.date)||new Date().toISOString().slice(0,10);
      tx=await db.connect();await tx.query('BEGIN');
      const invoices=(await tx.query('SELECT DISTINCT factura_id FROM comisiones WHERE id=ANY($1::int[]) ORDER BY factura_id',[ids])).rows;
      for(const f of invoices)await tx.query('UPDATE facturas SET pagado=pagado WHERE id=$1',[f.factura_id]);
      const r=await tx.query("UPDATE comisiones SET estado='pagada',fecha_pago=$1,pagado_por=$2 WHERE estado='pendiente' AND id=ANY($3::int[]) AND (origen='almacen' OR EXISTS(SELECT 1 FROM facturas f WHERE f.id=comisiones.factura_id AND f.estado='emitida'))",[dia,req.user.id,ids]);
      await tx.query('COMMIT');
      await logAction(req.user.id,'Comisiones pagadas','comisiones',0,r.rowCount+' comisión(es) marcadas como pagadas el '+dia+'.');
      res.json({ok:true,paid:r.rowCount});
    }catch(e){if(tx)await tx.query('ROLLBACK').catch(()=>{});console.error(e);res.status(500).json({error:'No se pudieron marcar las comisiones'});}
    finally{if(tx)tx.release();}
  });

  /* ----- Recibo de pago de comisiones (PDF) ----- */

  app.get('/api/comisiones/recibo', auth, async (req, res) => {
    try {
      const admin = req.user.rol === 'admin';
      const asesoraId = admin ? intId(req.query.asesora) : req.user.id; // el asesor solo puede pedir el suyo
      if (!asesoraId) return res.status(400).json({ error: 'Elige un asesor' });
      const desde = fecha(req.query.desde) || '0001-01-01';
      const hasta = fecha(req.query.hasta) || '9999-12-31';
      const filas = (await db.query(`${COMISION_SQL} WHERE m.asesora_id=$1 AND m.estado='pagada' AND m.fecha_pago BETWEEN $2 AND $3 ORDER BY m.fecha_pago, m.id`, [asesoraId, desde, hasta])).rows.map(comisionOut);
      if (!filas.length) return res.status(404).json({ error: 'No hay comisiones pagadas de este asesor en ese período' });
      const asesora = (await db.query('SELECT nombre,codigo_asesora FROM usuarios WHERE id=$1', [asesoraId])).rows[0] || {};
      const total = r2(filas.reduce((s, c) => s + c.amount, 0));

      const doc = new PDFKit({ size: 'A4', margin: 40 });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `attachment; filename="recibo-comisiones-${String(asesora.codigo_asesora || asesoraId).replace(/[^A-Za-z0-9_-]/g, '_')}.pdf"`);
      doc.pipe(res);
      encabezadoPdf(doc, 'Recibo de pago de comisiones');
      doc.fillColor('#001E52').fontSize(11);
      let y = 100;
      doc.font('Helvetica-Bold').text('Asesor: ', 40, y, { continued: true }).font('Helvetica').text(`${asesora.nombre || '—'}${asesora.codigo_asesora ? ` (${asesora.codigo_asesora})` : ''}`);
      y += 16;
      const periodo = req.query.desde || req.query.hasta ? `${req.query.desde ? fecha(req.query.desde) || '' : 'inicio'} a ${req.query.hasta ? fecha(req.query.hasta) || '' : 'hoy'}` : 'Todos los pagos registrados';
      doc.font('Helvetica-Bold').text('Período: ', 40, y, { continued: true }).font('Helvetica').text(periodo);
      y += 16;
      doc.font('Helvetica-Bold').text('Emitido: ', 40, y, { continued: true }).font('Helvetica').text(new Date().toISOString().slice(0, 10));
      y += 28;

      const cols = [[40, 62, 'Fecha pago'], [102, 78, 'Referencia'], [180, 150, 'Cliente'], [330, 70, 'Base'], [400, 80, 'Regla'], [480, 75, 'Comisión']];
      doc.rect(40, y, 515, 18).fill('#001E52');
      doc.fillColor('#f2f5fa').font('Helvetica-Bold').fontSize(8.5);
      cols.forEach(([x, w, t]) => doc.text(t, x + 3, y + 5, { width: w - 6 }));
      y += 18;
      doc.fillColor('#001E52').font('Helvetica').fontSize(9);
      for (const c of filas) {
        if (y > 700) { doc.addPage(); y = 40; }
        const regla = c.rule === REGLA_LCL ? (c.costBase == null ? 'LCL 5% flete' : 'LCL 5% margen') : fcl.isFcl(c.rule) ? 'FCL fijo' : c.rule === 'fijo_cbm' ? `${usd(c.rate)}/CBM` : `${c.rate}% ${c.rule === 'porcentaje_flete' ? 'flete' : 'total'}`;
        const fila = [c.paidDate, c.invoiceCode, `${c.clientCode ? c.clientCode + ' · ' : ''}${c.clientName}`, fcl.isFcl(c.rule) ? '1 operación' : c.rule === 'fijo_cbm' ? `${c.base} CBM` : usd(c.base), regla, usd(c.amount)];
        cols.forEach(([x, w], k) => doc.text(fila[k], x + 3, y + 4, { width: w - 6, ellipsis: true, lineBreak: false }));
        y += 18;
        doc.moveTo(40, y).lineTo(555, y).strokeColor('#cdd6e3').lineWidth(0.5).stroke();
      }
      y += 14;
      doc.font('Helvetica-Bold').fontSize(13).text(`TOTAL PAGADO: ${usd(total)}`, 40, y, { width: 515, align: 'right' });
      y += 24;
      doc.font('Helvetica').fontSize(9).fillColor('#4a5870').text(`${filas.length} comisión(es) en ${new Set(filas.map((c) => c.invoiceId)).size} factura(s).`, 40, y, { width: 515, align: 'right' });
      if (y > 640) { doc.addPage(); y = 40; } else y += 60;
      doc.fillColor('#001E52').strokeColor('#001E52').lineWidth(0.8);
      doc.moveTo(60, y + 40).lineTo(260, y + 40).stroke().moveTo(330, y + 40).lineTo(530, y + 40).stroke();
      doc.fontSize(9).text('Entregado por', 60, y + 46, { width: 200, align: 'center' }).text('Recibido por (firma y fecha)', 330, y + 46, { width: 200, align: 'center' });
      doc.end();
    } catch (e) {
      console.error(e);
      if (!res.headersSent) res.status(500).json({ error: 'No se pudo generar el recibo' });
    }
  });

  /* ----- Cobranza: antigüedad de saldos ----- */

  const TRAMOS = [
    { id: '0-15', label: '0 a 15 días', min: 0, max: 15 },
    { id: '16-30', label: '16 a 30 días', min: 16, max: 30 },
    { id: '31-60', label: '31 a 60 días', min: 31, max: 60 },
    { id: '61+', label: 'Más de 60 días', min: 61, max: Infinity },
  ];

  /**
   * Llegada a Venezuela de la mercancía de cada factura (la cobranza cuenta desde ahí, no desde la fecha de factura):
   *  - con etiquetas: la fecha de llegada del último contenedor en llegar; si alguno aún no llega, «por llegar».
   *  - sin etiquetas: la llegada estimada de la factura (si ya pasó) y, si no tiene, la fecha de factura.
   * Devuelve Map(facturaId → { llegada: 'YYYY-MM-DD' | null, segun: 'contenedor' | 'estimada' | 'factura' | 'por_llegar' }).
   */
  async function llegadasDe(facturas, hoy) {
    const ids = facturas.map((f) => Number(f.id));
    const items = ids.length ? (await db.query(`SELECT i.factura_id, e.contenedor_id, TO_CHAR(k.fecha_llegada,'YYYY-MM-DD') AS llegada
      FROM factura_items i JOIN etiquetas e ON e.id=i.etiqueta_id LEFT JOIN contenedores k ON k.id=e.contenedor_id
      WHERE i.factura_id = ANY($1::int[])`, [ids])).rows : [];
    const porFactura = new Map();
    for (const it of items) { const l = porFactura.get(Number(it.factura_id)) || []; l.push(it.llegada || null); porFactura.set(Number(it.factura_id), l); }
    const r = new Map();
    const contenedores = [...new Set(facturas.map(f=>f.contenedor_id).filter(Boolean))];
    const reales = contenedores.length ? (await db.query("SELECT id,TO_CHAR(fecha_llegada,'YYYY-MM-DD') AS llegada FROM contenedores WHERE id=ANY($1::int[]) AND estado IN ('ve','done','closed')",[contenedores])).rows : [];
    const porContenedor = new Map(reales.map(c=>[Number(c.id), c.llegada]));
    for (const f of facturas) {
      if(f.contenedor_id){
        const llegada=porContenedor.get(Number(f.contenedor_id));
        r.set(Number(f.id), llegada && llegada<=hoy ? {llegada,segun:'contenedor'}:{llegada:null,segun:'por_llegar'});
        continue;
      }
      const llegadas = porFactura.get(Number(f.id));
      if (llegadas?.length) {
        r.set(Number(f.id), llegadas.some((x) => !x) ? { llegada: null, segun: 'por_llegar' } : { llegada: llegadas.sort().at(-1), segun: 'contenedor' });
      } else if (f.fecha_estimada_llegada) {
        r.set(Number(f.id), f.fecha_estimada_llegada <= hoy ? { llegada: f.fecha_estimada_llegada, segun: 'estimada' } : { llegada: null, segun: 'por_llegar' });
      } else r.set(Number(f.id), { llegada: f.fecha_factura, segun: 'factura' });
    }
    return r;
  }

  app.get('/api/cobranza', auth, async (req, res) => {
    try {
      const admin = req.user.rol === 'admin';
      const asesoraId = admin ? intId(req.query.asesora) : req.user.id;
      const rows = (await db.query(`${FACTURA_SQL} WHERE f.estado='emitida' AND f.pagado < f.total ${asesoraId ? 'AND f.asesora_id=$1' : ''} ORDER BY f.fecha_factura`, asesoraId ? [asesoraId] : [])).rows;
      const hoy = new Date().toISOString().slice(0, 10);
      const llegadas = await llegadasDe(rows, hoy);
      // «Por llegar»: la mercancía aún no llega a Venezuela, así que todavía no corre el plazo de cobro.
      const transito = { id: 'por_llegar', label: 'Por llegar a Venezuela', balance: 0, invoices: 0 };
      const buckets = TRAMOS.map((t) => ({ id: t.id, label: t.label, balance: 0, invoices: 0 }));
      const porCliente = new Map();
      const porAsesor = new Map();
      for (const f of rows) {
        const saldo = r2(Number(f.total) - Number(f.pagado));
        if (saldo <= 0.005) continue;
        const ll = llegadas.get(Number(f.id));
        const dias = ll.llegada ? Math.max(0, diasEntre(ll.llegada, hoy)) : null;
        const b = dias == null ? transito : buckets[TRAMOS.findIndex((t) => dias >= t.min && dias <= t.max)];
        b.balance = r2(b.balance + saldo); b.invoices++;
        // Por cliente Y asesora: tras una reasignación, un cliente puede tener facturas de dos asesoras y cada una responde por las suyas.
        const k = `${f.cliente_id}-${f.asesora_id || 0}`;
        const c = porCliente.get(k) || { clientId: `c${f.cliente_id}`, clientCode: f.codigo_cliente || '', clientName: [f.cliente_nombre, f.cliente_apellido].filter(Boolean).join(' '), clientPhone: f.cliente_telefono || '', advisorId: f.asesora_id ? `u${f.asesora_id}` : '', advisorName: f.asesora_nombre || '', advisorCode: f.codigo_asesora || '', balance: 0, oldestDays: 0, invoices: [] };
        c.balance = r2(c.balance + saldo); c.oldestDays = Math.max(c.oldestDays, dias ?? 0);
        c.invoices.push({ id: String(f.id), code: f.codigo, date: f.fecha_factura, arrival: ll.llegada, arrivalSource: ll.segun, days: dias, total: Number(f.total), balance: saldo });
        porCliente.set(k, c);
      }
      buckets.unshift(transito);
      for (const c of porCliente.values()) {
        const a = porAsesor.get(c.advisorId) || { advisorId: c.advisorId, advisorName: c.advisorName || 'Sin asesor', advisorCode: c.advisorCode || '', balance: 0, clients: 0, oldestDays: 0 };
        a.balance = r2(a.balance + c.balance); a.clients++; a.oldestDays = Math.max(a.oldestDays, c.oldestDays);
        porAsesor.set(c.advisorId, a);
      }
      const clientes = [...porCliente.values()].sort((a, b) => b.oldestDays - a.oldestDays || b.balance - a.balance);
      res.json({
        today: hoy,
        totals: { balance: r2(buckets.reduce((s, b) => s + b.balance, 0)), invoices: buckets.reduce((s, b) => s + b.invoices, 0), clients: clientes.length },
        buckets,
        byClient: clientes,
        byAdvisor: admin ? [...porAsesor.values()].sort((a, b) => b.balance - a.balance) : [],
      });
    } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo cargar la cobranza' }); }
  });
}

module.exports = { ensureSchema, registrar, calcularComision, montoLinea, numeroWhatsapp, diasEntre, REGLAS, TARIFA_MARITIMA };
