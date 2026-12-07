/**
 * CATAY CARGO - Servidor Backend Express & API REST
 * Version: v559 Fix4
 */
require('dotenv').config({ path: process.env.ENV_FILE || 'data.env' });
require('dotenv').config();

const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const crypto = require('crypto');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const multer = require('multer');
const XLSX = require('xlsx');
const archiver = require('archiver');
const fs = require('fs');
const os = require('os');
const { execFile } = require('child_process');
const { promisify } = require('util');
const PDFDocument = require('pdfkit');
const db = require('./db');
const appMovil = require('./app-movil');
const facturacion = require('./facturacion');
const importador = require('./importador');
const documentos = require('./documentos');
const webPublica = require('./web-publica');
const tienda = require('./tienda');
const rutas = require('./rutas');
const fcl = require('./fcl');

const execFileAsync = promisify(execFile);
const UPLOAD_ROOT = path.join(__dirname, 'uploads', 'quejas');
const almacenes = require('./almacen');
// En Vercel el disco es de solo lectura: los adjuntos van a Supabase Storage y esta carpeta no hace falta.
try { fs.mkdirSync(UPLOAD_ROOT, { recursive: true }); } catch (e) { if (!process.env.VERCEL) throw e; }

const app = express();
const PORT = Number(process.env.PORT || 3000);
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const MIN_SECRET_LENGTH = 32;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DOWNLOADS_DIR = path.join(__dirname, 'descargas');
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 10;

function resolveJwtSecret() {
  const configured = process.env.JWT_SECRET;
  if (configured && configured.length >= MIN_SECRET_LENGTH) return configured;
  if (IS_PRODUCTION) {
    console.error(`❌ JWT_SECRET es obligatorio en producción (mínimo ${MIN_SECRET_LENGTH} caracteres).`);
    // Diagnóstico sin revelar el valor: si llegó vacía, si es muy corta o si la variable está en otro entorno de Vercel.
    console.error(`   JWT_SECRET ${configured === undefined ? 'NO está definida en este despliegue' : `tiene ${configured.length} caracteres`}${process.env.VERCEL_ENV ? ` · entorno de Vercel: ${process.env.VERCEL_ENV}` : ''}${configured !== undefined && configured !== configured.trim() ? ' · lleva espacios al inicio o al final' : ''}.`);
    if (process.env.VERCEL) {
      console.error('   En Vercel: Settings → Environment Variables → la variable debe incluir el entorno de este despliegue (Production o Preview) y hay que redesplegar después de cambiarla.');
      throw new Error('JWT_SECRET es obligatoria en producción (mínimo 32 caracteres)'); // api/index.js lo convierte en un mensaje claro
    }
    process.exit(1);
  }
  console.warn('⚠️ JWT_SECRET no definido: se usa un secreto temporal (las sesiones se cierran al reiniciar).');
  return crypto.randomBytes(MIN_SECRET_LENGTH).toString('hex');
}

const JWT_SECRET = resolveJwtSecret();

// Detrás del proxy de Easypanel, la IP real del cliente viene en X-Forwarded-For.
if (IS_PRODUCTION || process.env.VERCEL) app.set('trust proxy', 1);

// Sin CORS_ORIGIN la app solo responde a su propio origen (frontend servido por este mismo servidor).
const corsOrigins = (process.env.CORS_ORIGIN || '').split(',').map(o => o.trim()).filter(Boolean);
if (corsOrigins.length) app.use(cors({ origin: corsOrigins }));

app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
// Solo se publica public/ y descargas/; el código, uploads/ y los .env nunca se sirven.
app.use(express.static(PUBLIC_DIR));
app.use('/descargas', express.static(DOWNLOADS_DIR));

const loginLimiter = rateLimit({
  windowMs: LOGIN_WINDOW_MS,
  limit: LOGIN_MAX_ATTEMPTS,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Demasiados intentos. Intenta de nuevo en unos minutos.' }
});

/* ==========================================================================
   UTILIDADES & MAREADORES DE DTO (DATOS DE SALIDA)
   ========================================================================== */

const { siguienteCodigoCliente, asignarCodigoCliente, guardarCodigo, partesDeCodigo } = require('./codigos');
const { estadoValido } = require('./areas');

/**
 * El correlativo del código de cliente es único para todos (CCMI-G-0015 y VLCN-T-0015 no pueden convivir). Devuelve el
 * código del otro cliente que ya lo tiene, o null.
 */
async function correlativoOcupado(codigo, exceptoId = 0) {
  const p = partesDeCodigo(codigo);
  if (!p) return null;
  const r = await db.query("SELECT id, codigo_cliente FROM clientes WHERE codigo_cliente LIKE '%-_-%' AND id <> $1", [exceptoId || 0]);
  return r.rows.find((x) => partesDeCodigo(x.codigo_cliente)?.numero === p.numero)?.codigo_cliente || null;
}

function intId(v) {
  if (v == null) return null;
  const s = String(v).trim().replace(/^[a-z]+/i, '');
  // Vacío o 0 no es un id: Number('') da 0, y en Postgres un 0 rompe las llaves foráneas (p. ej. «sin categoría»).
  if (s === '') return null;
  const n = Number(s);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function pref(prefix, n) {
  return `${prefix}${n}`;
}

function intVal(v) {
  const n = Number.parseInt(String(v), 10);
  return Number.isFinite(n) ? n : null;
}

function numVal(v) {
  const n = Number.parseFloat(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function formatDateOnly(v) {
  if (v == null || v === '') return '';
  if (v instanceof Date && !Number.isNaN(v.getTime())) {
    return `${v.getUTCFullYear()}-${String(v.getUTCMonth() + 1).padStart(2, '0')}-${String(v.getUTCDate()).padStart(2, '0')}`;
  }
  const s = String(v).trim();
  const iso = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (iso) return iso[1];
  const parsed = new Date(s);
  return Number.isNaN(parsed.getTime())
    ? ''
    : `${parsed.getUTCFullYear()}-${String(parsed.getUTCMonth() + 1).padStart(2, '0')}-${String(parsed.getUTCDate()).padStart(2, '0')}`;
}

function userOut(r) {
  return {
    id: pref('u', r.id),
    name: r.nombre,
    email: r.email,
    role: r.rol,
    active: !!r.activo,
    advisorCode: r.codigo_asesora || ''
  };
}

function clientOut(r) {
  return {
    id: pref('c', r.id),
    code: r.codigo_cliente || '',
    name: r.nombre + (r.apellido ? ` ${r.apellido}` : ''),
    idNumber: r.cedula || '',
    phone: r.telefono || '',
    email: r.email || '',
    company: r.empresa || '',
    advisorId: r.asesora_id ? pref('u', r.asesora_id) : '',
    advisorCode: r.codigo_asesora || '',
    status: r.estado,
    state: r.estado_venezuela || '',
    firstContactDate: r.fecha_primer_contacto ? String(r.fecha_primer_contacto).slice(0, 10) : '',
    createdAt: r.fecha_registro?.toISOString?.().slice(0, 10) || String(r.fecha_registro || '').slice(0, 10),
    updatedAt: r.fecha_actualizacion?.toISOString?.().slice(0, 10) || String(r.fecha_actualizacion || r.fecha_registro || '').slice(0, 10),
    notes: r.observaciones || '',
    appAccess: !!r.clave_hash // solo si tiene clave para la app móvil; el hash nunca sale del servidor
  };
}

function labelOut(r, family = {}) {
  return {
    id: pref('l', r.id),
    number: r.numero,
    clientId: r.cliente_id ? pref('c', r.cliente_id) : '',
    // Asesora que trabajó la etiqueta (la del cliente al crearla); no cambia al reasignar la cartera.
    advisorId: r.asesora_id ? pref('u', r.asesora_id) : '',
    // Costo total en USD acordado con el cliente al crear la etiqueta (llena la factura y la comisión).
    clientCost: r.costo_cliente_usd == null ? '' : Number(r.costo_cliente_usd),
    seaRateLcl: r.tarifa_lcl_usd_cbm == null ? '' : Number(r.tarifa_lcl_usd_cbm),
    // Área: estado de Venezuela al que va el envío (casilla 区域 de la etiqueta PNG).
    destinationState: r.area_destino || '',
    containerId: r.contenedor_id ? pref('co', r.contenedor_id) : '',
    status: r.estado === 'done' ? 'facturado' : (r.estado || 'prep'),
    notes: r.observaciones || '',
    ready: !!r.lista,
    cargoType: r.tipo_mercancia || '',
    boxesPacking: r.cajas_packing_list == null ? '' : Number(r.cajas_packing_list),
    boxesChina: r.cajas_en_china == null ? '' : Number(r.cajas_en_china),
    boxesVenezuela: r.cajas_recibidas_venezuela == null ? '' : Number(r.cajas_recibidas_venezuela),
    cbmPacking: r.cbm_packing_list == null ? '' : Number(r.cbm_packing_list),
    cbmChina: r.cbm_real_china == null ? '' : Number(r.cbm_real_china),
    cbmMissing: Math.max((Number(r.cbm_packing_list) || 0) - (Number(r.cbm_real_china) || 0), 0),
    familyCode: r.familia_codigo || '',
    parentLabelId: r.etiqueta_padre_id ? pref('l', r.etiqueta_padre_id) : '',
    isFamilyParent: !!r.tiene_subetiquetas || (!r.etiqueta_padre_id && Number(family.childCount || 0) > 0),
    subLabelCount: Number(family.childCount || 0),
    familyExpected: Number(family.expected || 0),
    familyBoxesRegistered: Number(family.boxesRegistered || 0),
    familyRemaining: Number(family.remaining || 0),
    familyProgress: Number(family.progress || 0),
    familyComplete: Boolean(family.complete || false),
    arrivalChina: r.fecha_llegada_china ? String(r.fecha_llegada_china).slice(0, 10) : '',
    departureChina: r.fecha_salida_china ? String(r.fecha_salida_china).slice(0, 10) : '',
    createdAt: r.fecha_creacion?.toISOString?.() || r.fecha_creacion || '',
    updatedAt: r.fecha_actualizacion?.toISOString?.() || r.fecha_actualizacion || r.fecha_creacion || ''
  };
}

function containerOut(r) {
  return {
    id: pref('co', r.id),
    number: r.numero,
    origin: r.origen || '',
    departure: formatDateOnly(r.fecha_salida),
    eta: formatDateOnly(r.fecha_estimada),
    arrival: formatDateOnly(r.fecha_llegada), // llegó a Venezuela: desde aquí cuenta la cobranza
    status: r.estado,
    notes: r.observaciones || '',
    // Web pública (web-publica.js): si sale en el tablero de zarpes, cierre de carga, capacidad y ruta
    web: { publish: !!r.publicar_web, closing: formatDateOnly(r.fecha_cierre), capacityCbm: r.capacidad_cbm != null ? Number(r.capacidad_cbm) : 68, route: r.ruta || '' }
  };
}

function historyOut(r) {
  return {
    id: pref('h', r.id),
    userId: r.usuario_id ? pref('u', r.usuario_id) : '',
    action: r.accion,
    entity: r.tabla_afectada === 'clientes' ? 'client'
          : r.tabla_afectada === 'etiquetas' ? 'label'
          : r.tabla_afectada === 'contenedores' ? 'container'
          : r.tabla_afectada === 'usuarios' ? 'user'
          : r.tabla_afectada === 'recordatorios' ? 'reminder'
          : 'system',
    entityId: r.registro_id ? pref(r.tabla_afectada === 'clientes' ? 'c' : r.tabla_afectada === 'etiquetas' ? 'l' : r.tabla_afectada === 'contenedores' ? 'co' : r.tabla_afectada === 'usuarios' ? 'u' : 'r', r.registro_id) : '',
    createdAt: r.fecha?.toISOString?.() || r.fecha
  };
}

function reminderOut(r) {
  return {
    id: pref('r', r.id),
    title: r.titulo,
    notes: r.notas || '',
    clientId: r.cliente_id ? pref('c', r.cliente_id) : '',
    advisorId: r.asesora_id ? pref('u', r.asesora_id) : '',
    dueAt: r.fecha_hora,
    completed: !!r.completado
  };
}

function complaintOut(r) {
  return {
    id: pref('q', r.id),
    userId: r.usuario_id ? pref('u', r.usuario_id) : '',
    subject: r.asunto,
    detail: r.detalle,
    priority: r.prioridad,
    status: r.estado,
    response: r.respuesta || '',
    createdAt: r.creado_en,
    respondedAt: r.respondido_en || null,
    incidentDate: r.fecha_incidencia || r.creado_en,
    advisorCode: r.codigo_asesor || '',
    clientCode: r.codigo_cliente || '',
    labelCode: r.codigo_etiqueta || '',
    area: r.area_involucrada || 'logistica',
    evidence: r.evidencia || '',
    attachments: Array.isArray(r.attachments) ? r.attachments : []
  };
}

function teamNoteOut(r) {
  return {
    id: pref('n', r.id),
    userId: r.usuario_id ? pref('u', r.usuario_id) : '',
    text: r.texto,
    createdAt: r.creado_en
  };
}

function buildFamilySummaries(rows) {
  const byId = new Map(rows.map(r => [Number(r.id), r]));
  const children = new Map();
  for (const r of rows) {
    if (r.etiqueta_padre_id) {
      const p = Number(r.etiqueta_padre_id);
      if (!children.has(p)) children.set(p, []);
      children.get(p).push(r);
    }
  }
  const out = new Map();
  for (const r of rows) {
    const rootId = Number(r.etiqueta_padre_id || r.id);
    const root = byId.get(rootId);
    if (!root) continue;
    const subs = children.get(rootId) || [];
    const expected = Number(root.cajas_packing_list || 0);
    const boxesRegistered = subs.reduce((sum, x) => sum + Number(x.cajas_packing_list || 0), 0);
    const remaining = Math.max(expected - boxesRegistered, 0);
    const progress = expected > 0 ? Math.min(100, Math.round((boxesRegistered / expected) * 100)) : 0;
    const cbmExpected = Number(root.cbm_packing_list || 0);
    const cbmMainReal = Number(root.cbm_real_china || 0);
    const cbmSubReal = subs.reduce((sum, x) => sum + Number(x.cbm_real_china || 0), 0);
    const cbmRealTotal = cbmMainReal + cbmSubReal;
    const cbmRemaining = Math.max(cbmExpected - cbmRealTotal, 0);
    out.set(Number(r.id), {
      childCount: subs.length,
      expected,
      boxesRegistered,
      remaining,
      progress,
      complete: expected > 0 && boxesRegistered >= expected,
      cbmExpected,
      cbmMainReal,
      cbmSubReal,
      cbmRealTotal,
      cbmRemaining
    });
  }
  return out;
}

/* ==========================================================================
   INICIALIZACIÓN DE ESQUEMA DE BASE DE DATOS Y SEEDING
   ========================================================================== */

async function ensureSchema() {
  // 1. Usuarios
  await db.query(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id SERIAL PRIMARY KEY,
      nombre VARCHAR(150) NOT NULL,
      email VARCHAR(150) UNIQUE NOT NULL,
      password_hash VARCHAR(255) NOT NULL,
      rol VARCHAR(50) NOT NULL DEFAULT 'asesora',
      activo BOOLEAN NOT NULL DEFAULT TRUE,
      codigo_asesora VARCHAR(30)
    )
  `);
  await db.query("ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS codigo_asesora VARCHAR(30)");

  // 2. Clientes
  await db.query(`
    CREATE TABLE IF NOT EXISTS clientes (
      id SERIAL PRIMARY KEY,
      codigo_cliente VARCHAR(50),
      nombre VARCHAR(150) NOT NULL,
      apellido VARCHAR(150),
      telefono VARCHAR(50),
      email VARCHAR(150),
      empresa VARCHAR(200),
      asesora_id INTEGER,
      estado VARCHAR(50) NOT NULL DEFAULT 'pending',
      estado_venezuela VARCHAR(80),
      fecha_primer_contacto DATE,
      tipo_mercancia VARCHAR(180),
      cajas_packing_list INTEGER,
      cajas_en_china INTEGER,
      cajas_recibidas_venezuela INTEGER,
      cbm_packing_list NUMERIC(12,3),
      cbm_real_china NUMERIC(12,3),
      observaciones TEXT,
      fecha_registro TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query("ALTER TABLE clientes ADD COLUMN IF NOT EXISTS codigo_cliente VARCHAR(50)");
  await db.query("ALTER TABLE clientes ADD COLUMN IF NOT EXISTS estado_venezuela VARCHAR(80)");
  await db.query("ALTER TABLE clientes ADD COLUMN IF NOT EXISTS fecha_primer_contacto DATE");
  await db.query("ALTER TABLE clientes ADD COLUMN IF NOT EXISTS tipo_mercancia VARCHAR(180)");
  await db.query("ALTER TABLE clientes ADD COLUMN IF NOT EXISTS cedula VARCHAR(30)"); // cédula o RIF; lo ve el cliente en la app

  // 3. Contenedores
  await db.query(`
    CREATE TABLE IF NOT EXISTS contenedores (
      id SERIAL PRIMARY KEY,
      numero VARCHAR(100) UNIQUE NOT NULL,
      origen VARCHAR(150),
      fecha_salida DATE,
      fecha_estimada DATE,
      fecha_llegada DATE,
      estado VARCHAR(50) NOT NULL DEFAULT 'prep',
      observaciones TEXT
    )
  `);
  await db.query("ALTER TABLE contenedores ADD COLUMN IF NOT EXISTS origen VARCHAR(150)");
  await db.query("ALTER TABLE contenedores ADD COLUMN IF NOT EXISTS fecha_salida DATE");
  await db.query("ALTER TABLE contenedores ADD COLUMN IF NOT EXISTS fecha_estimada DATE");
  await db.query("ALTER TABLE contenedores ADD COLUMN IF NOT EXISTS fecha_llegada DATE");

  // 4. Etiquetas
  await db.query(`
    CREATE TABLE IF NOT EXISTS etiquetas (
      id SERIAL PRIMARY KEY,
      numero VARCHAR(100) UNIQUE NOT NULL,
      cliente_id INTEGER,
      contenedor_id INTEGER,
      estado VARCHAR(50) NOT NULL DEFAULT 'prep',
      observaciones TEXT,
      lista BOOLEAN NOT NULL DEFAULT FALSE,
      tipo_mercancia TEXT,
      cajas_packing_list INTEGER,
      cajas_en_china INTEGER,
      cajas_recibidas_venezuela INTEGER,
      cbm_packing_list NUMERIC(12,3),
      cbm_real_china NUMERIC(12,3),
      familia_codigo VARCHAR(80),
      etiqueta_padre_id INTEGER,
      tiene_subetiquetas BOOLEAN NOT NULL DEFAULT FALSE,
      fecha_llegada_china DATE,
      fecha_salida_china DATE,
      fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fecha_actualizacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `);
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS lista BOOLEAN NOT NULL DEFAULT FALSE");
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS tipo_mercancia TEXT");
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS familia_codigo VARCHAR(80)");
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS etiqueta_padre_id INTEGER");
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS tiene_subetiquetas BOOLEAN NOT NULL DEFAULT FALSE");
  // Asesora de la etiqueta (migración 20261110000000_asesor_etiqueta_llegada.sql); las viejas toman la de su cliente.
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS asesora_id INTEGER");
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS costo_cliente_usd NUMERIC(12,2)"); // migración 20261113000000
  await db.query("ALTER TABLE etiquetas ADD COLUMN IF NOT EXISTS area_destino VARCHAR(40)"); // migración 20261118000000
  await db.query("UPDATE etiquetas SET asesora_id=(SELECT c.asesora_id FROM clientes c WHERE c.id=etiquetas.cliente_id) WHERE asesora_id IS NULL");

  // 5. Historial, Recordatorios, Quejas, Notas
  await db.query(`CREATE TABLE IF NOT EXISTS historial (id SERIAL PRIMARY KEY, usuario_id INTEGER, accion VARCHAR(200), tabla_afectada VARCHAR(100), registro_id INTEGER, descripcion TEXT, fecha TIMESTAMP DEFAULT CURRENT_TIMESTAMP)`);
  await db.query(`CREATE TABLE IF NOT EXISTS recordatorios (id SERIAL PRIMARY KEY, titulo VARCHAR(200) NOT NULL, notas TEXT, cliente_id INTEGER, asesora_id INTEGER, fecha_hora TIMESTAMP NOT NULL, completado BOOLEAN NOT NULL DEFAULT FALSE, creado_por INTEGER, fecha_creacion TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.query(`CREATE TABLE IF NOT EXISTS quejas (id SERIAL PRIMARY KEY, usuario_id INTEGER, asunto VARCHAR(200) NOT NULL, detalle TEXT NOT NULL, prioridad VARCHAR(30) NOT NULL DEFAULT 'normal', estado VARCHAR(30) NOT NULL DEFAULT 'pendiente', respuesta TEXT, creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, respondido_en TIMESTAMP, fecha_incidencia DATE, codigo_asesor VARCHAR(50), codigo_cliente VARCHAR(50), codigo_etiqueta VARCHAR(50), area_involucrada VARCHAR(100), evidencia TEXT)`);
  await db.query(`CREATE TABLE IF NOT EXISTS queja_archivos (id SERIAL PRIMARY KEY, queja_id INTEGER NOT NULL, nombre_original VARCHAR(255) NOT NULL, nombre_guardado VARCHAR(255) NOT NULL, mime_type VARCHAR(150) NOT NULL, tamano BIGINT NOT NULL DEFAULT 0, creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);
  await db.query(`CREATE TABLE IF NOT EXISTS notas_equipo (id SERIAL PRIMARY KEY, usuario_id INTEGER, texto TEXT NOT NULL, creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP)`);

  // Actualizaciones de códigos por defecto
  await db.query("UPDATE usuarios SET codigo_asesora = 'ASE-' || LPAD(id::text, 3, '0') WHERE rol='asesora' AND (codigo_asesora IS NULL OR BTRIM(codigo_asesora)='')");
  await db.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS codigo_anterior VARCHAR(50)'); // migración 20261117000000
  await db.query('ALTER TABLE clientes ADD COLUMN IF NOT EXISTS codigo_numero INTEGER');
  await db.query('CREATE UNIQUE INDEX IF NOT EXISTS ux_clientes_codigo_numero ON clientes(codigo_numero)');
  for (const c of (await db.query("SELECT id FROM clientes WHERE codigo_cliente IS NULL OR BTRIM(codigo_cliente) = '' ORDER BY id")).rows) await asignarCodigoCliente(db, c.id);

  await db.query("ALTER TABLE queja_archivos ADD COLUMN IF NOT EXISTS almacen VARCHAR(10) NOT NULL DEFAULT 'disco'"); // disco | supabase

  // 6. App móvil de clientes (accesos, lotes, fotos, avisos)
  await appMovil.ensureSchema(db);

  // 7. Facturación, pagos y comisiones
  await facturacion.ensureSchema(db);

  // 8. Documentos adjuntos de clientes y etiquetas
  await documentos.ensureSchema(db);
  await require('./packing-cliente').ensureSchema(db);
  await require('./ajustes').ensureSchema(db);
  await require('./contactos').ensureSchema(db);
  await db.query('CREATE TABLE IF NOT EXISTS reservas_etiqueta (numero VARCHAR(30) PRIMARY KEY, usuario_id INTEGER NOT NULL, creado_en TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP, vence_en TIMESTAMP NOT NULL)'); // migración 20261116000000

  // 9. Web pública (zarpes, rastreo, cotizador, solicitudes) y tienda en preventa
  await webPublica.ensureSchema(db);
  await require('./encargos').ensureSchema(db);
  await require('./catalogo-china').ensureSchema(db); // migración 20261120000000
  await tienda.ensureSchema(db);
  await rutas.ensureSchema(db);
  await fcl.ensureSchema(db);
}

async function seed() {
  if (typeof db.initCheck === 'function') {
    await db.initCheck();
  }
  await ensureSchema();

  // Limpieza de cuentas demo obsoletas
  const demoUsers = await db.query("SELECT id FROM usuarios WHERE lower(email) IN ('ana@ladincloud.local','maria@ladincloud.local') OR lower(nombre) IN ('ana gonzález','maría pérez','ana gonzalez','maria perez')");
  if (demoUsers.rows.length) {
    const ids = demoUsers.rows.map(r => r.id);
    await db.query('UPDATE clientes SET asesora_id=NULL WHERE asesora_id = ANY($1::int[])', [ids]);
    await db.query('DELETE FROM usuarios WHERE id = ANY($1::int[])', [ids]);
  }

  await ensureAdminUser();
}

// Crea el administrador inicial solo si no existe; nunca modifica uno existente.
async function ensureAdminUser() {
  const email = (process.env.ADMIN_EMAIL || 'admin@ladincloud.local').trim().toLowerCase();
  const existing = await db.query('SELECT id FROM usuarios WHERE lower(email)=$1', [email]);
  if (existing.rows.length) return;

  const configured = process.env.ADMIN_PASSWORD;
  const generated = !configured;
  const password = configured || crypto.randomBytes(12).toString('base64url');
  const hash = await bcrypt.hash(password, 12);
  await db.query('INSERT INTO usuarios(nombre,email,password_hash,rol,activo) VALUES($1,$2,$3,$4,TRUE)', ['Administrador', email, hash, 'admin']);

  if (generated) {
    console.log('====================================================');
    console.log(`🔑 Administrador inicial creado: ${email}`);
    console.log(`🔑 Contraseña temporal (se muestra una sola vez): ${password}`);
    console.log('====================================================');
  }
}

/* ==========================================================================
   MIDDLEWARES & AUTENTICACIÓN
   ========================================================================== */

async function auth(req, res, next) {
  try {
    const h = req.headers.authorization || '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    if (!token) return res.status(401).json({ error: 'No autorizado' });
    const payload = jwt.verify(token, JWT_SECRET);
    const r = await db.query('SELECT * FROM usuarios WHERE id=$1 AND activo=TRUE', [payload.uid]);
    if (!r.rows.length) return res.status(401).json({ error: 'Usuario inactivo' });
    req.user = r.rows[0];
    if (!rutas.accesoOperativo(req.user, req.method, req.originalUrl)) return res.status(403).json({ error: 'Tu rol solo tiene acceso a los módulos operativos habilitados' });
    next();
  } catch (e) {
    return res.status(401).json({ error: 'Sesión inválida' });
  }
}

async function logAction(userId, action, table, recordId, description = '') {
  try {
    await db.query('INSERT INTO historial(usuario_id,accion,tabla_afectada,registro_id,descripcion,fecha) VALUES($1,$2,$3,$4,$5,CURRENT_TIMESTAMP)', [
      userId, action, table, recordId, description || action
    ]);
  } catch (e) {
    console.error('Error registrando historial:', e.message);
  }
}

/* ==========================================================================
   RUTAS PRINCIPALES DE AUTENTICACIÓN Y BOOTSTRAP
   ========================================================================== */

app.post('/api/auth/login', loginLimiter, async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const r = await db.query('SELECT * FROM usuarios WHERE LOWER(email)=LOWER($1) AND activo=TRUE', [email || '']);
    if (!r.rows.length || !(await bcrypt.compare(password || '', r.rows[0].password_hash))) {
      return res.status(401).json({ error: 'Correo o contraseña incorrectos.' });
    }
    const user = r.rows[0];
    const token = jwt.sign({ uid: user.id }, JWT_SECRET, { expiresIn: '12h' });
    const bootstrap = await getBootstrap(user);
    res.json({ token, user: userOut(user), bootstrap });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error iniciando sesión' });
  }
});

async function getBootstrap(user) {
  if (['operaciones','almacen'].includes(user.rol)) return { users: [userOut(user)], clients: [], labels: [], containers: [], history: [], reminders: [], complaints: [], teamNotes: [] };
  const usersQ = await db.query('SELECT id,nombre,email,rol,activo,codigo_asesora FROM usuarios ORDER BY nombre');
  const clientsQ = user.rol === 'admin'
    ? await db.query('SELECT c.*,u.codigo_asesora FROM clientes c LEFT JOIN usuarios u ON u.id=c.asesora_id ORDER BY c.id DESC')
    : await db.query('SELECT c.*,u.codigo_asesora FROM clientes c LEFT JOIN usuarios u ON u.id=c.asesora_id WHERE c.asesora_id=$1 ORDER BY c.id DESC', [user.id]);

  const labelsQ = await db.query(
    user.rol === 'admin'
      ? 'SELECT * FROM etiquetas ORDER BY id DESC'
      : 'SELECT e.* FROM etiquetas e JOIN clientes c ON c.id=e.cliente_id WHERE c.asesora_id=$1 ORDER BY e.id DESC',
    user.rol === 'admin' ? [] : [user.id]
  );

  const COLS_CONTENEDOR = "id,numero,origen,TO_CHAR(fecha_salida,'YYYY-MM-DD') AS fecha_salida,TO_CHAR(fecha_estimada,'YYYY-MM-DD') AS fecha_estimada,TO_CHAR(fecha_llegada,'YYYY-MM-DD') AS fecha_llegada,estado,observaciones";
  // Las columnas de la web llegan con la migración 20261103000000_web_tienda.sql; sin ella el panel sigue funcionando.
  const containersQ = await db.query(`SELECT ${COLS_CONTENEDOR},publicar_web,TO_CHAR(fecha_cierre,'YYYY-MM-DD') AS fecha_cierre,capacidad_cbm,ruta FROM contenedores ORDER BY id DESC`)
    .catch(() => db.query(`SELECT ${COLS_CONTENEDOR} FROM contenedores ORDER BY id DESC`));
  const historyQ = user.rol === 'admin' ? await db.query('SELECT * FROM historial ORDER BY fecha DESC LIMIT 200') : { rows: [] };
  const remindersQ = user.rol === 'admin' ? await db.query('SELECT * FROM recordatorios ORDER BY fecha_hora ASC') : await db.query('SELECT * FROM recordatorios WHERE asesora_id=$1 ORDER BY fecha_hora ASC', [user.id]);
  const complaintsQ = user.rol === 'admin' ? await db.query('SELECT * FROM quejas ORDER BY creado_en DESC') : await db.query('SELECT * FROM quejas WHERE usuario_id=$1 ORDER BY creado_en DESC', [user.id]);

  const complaintIds = complaintsQ.rows.map(r => Number(r.id)).filter(Boolean);
  let complaintFilesQ = { rows: [] };
  if (complaintIds.length) {
    complaintFilesQ = await db.query('SELECT id,queja_id,nombre_original,mime_type,tamano FROM queja_archivos WHERE queja_id=ANY($1::int[]) ORDER BY id', [complaintIds]);
  }

  const filesByComplaint = new Map();
  complaintFilesQ.rows.forEach(f => {
    const arr = filesByComplaint.get(Number(f.queja_id)) || [];
    arr.push({ id: pref('qa', f.id), name: f.nombre_original, mime: f.mime_type, size: Number(f.tamano || 0) });
    filesByComplaint.set(Number(f.queja_id), arr);
  });

  const complaints = complaintsQ.rows.map(r => complaintOut({ ...r, attachments: filesByComplaint.get(Number(r.id)) || [] }));
  await db.query("DELETE FROM notas_equipo WHERE creado_en < CURRENT_TIMESTAMP - INTERVAL '7 days'");
  const notesQ = await db.query('SELECT * FROM notas_equipo ORDER BY creado_en DESC LIMIT 100');
  const familySummaries = buildFamilySummaries(labelsQ.rows);

  return {
    users: usersQ.rows.map(userOut),
    clients: clientsQ.rows.map(clientOut),
    labels: labelsQ.rows.map(r => labelOut(r, familySummaries.get(Number(r.id)) || {})),
    containers: containersQ.rows.map(containerOut),
    history: historyQ.rows.map(historyOut),
    reminders: remindersQ.rows.map(reminderOut),
    complaints,
    teamNotes: notesQ.rows.map(teamNoteOut)
  };
}

app.get('/api/bootstrap', auth, async (req, res) => {
  try {
    res.json(await getBootstrap(req.user));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo cargar la información' });
  }
});

/* ==========================================================================
   GESTIÓN DE CLIENTES & REASIGNACIÓN
   ========================================================================== */

/** Cédula o RIF: letras, números, puntos, guiones y espacios (V-12.345.678, J-12345678-9). Vacío = sin dato. */
function limpiarCedula(v) {
  const s = String(v ?? '').trim();
  if (!s) return { valor: null };
  return /^[A-Za-z0-9.\-\s]{3,30}$/.test(s) ? { valor: s.replace(/\s+/g, ' ').toUpperCase() } : { error: 'La cédula o RIF solo puede llevar letras, números, puntos y guiones (3 a 30 caracteres)' };
}

app.post('/api/clientes', auth, async (req, res) => {
  try {
    const b = req.body || {};
    // El cliente queda con quien lo registra; para moverlo de cartera está «Reasignar cartera».
    const advisorId = req.user.id;
    if (!b.name) return res.status(400).json({ error: 'El nombre es obligatorio' });
    const codigoManual = String(b.code || '').trim().toUpperCase();
    const ocupado = codigoManual && await correlativoOcupado(codigoManual);
    if (ocupado) return res.status(409).json({ error: `Ese correlativo ya lo tiene el cliente ${ocupado}` });
    if (!advisorId) return res.status(400).json({ error: 'Debes asignar una asesora' });
    const ced = limpiarCedula(b.idNumber);
    if (ced.error) return res.status(400).json({ error: ced.error });

    const parts = String(b.name).trim().split(/\s+/);
    const nombre = parts.shift();
    const apellido = parts.join(' ') || null;
    const fc = /^\d{4}-\d{2}-\d{2}$/.test(String(b.firstContactDate || '')) ? String(b.firstContactDate) : null;

    const r = await db.query(
      `INSERT INTO clientes(codigo_cliente,nombre,apellido,telefono,email,empresa,asesora_id,estado,estado_venezuela,fecha_primer_contacto,observaciones,cedula)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [codigoManual || null, nombre, apellido, b.phone || null, b.email || null, b.company || null, advisorId, b.status || 'pending', b.state || null, fc, b.notes || null, ced.valor]
    );

    const final = await db.query('SELECT c.*,u.codigo_asesora FROM clientes c LEFT JOIN usuarios u ON u.id=c.asesora_id WHERE c.id=$1', [r.rows[0].id]);
    // Sin código escrito a mano: sede + origen + tipo elegidos y el siguiente correlativo (CCCN-G-0001…).
    if (!final.rows[0].codigo_cliente) final.rows[0].codigo_cliente = await asignarCodigoCliente(db, final.rows[0].id, b.codeParts);
    else await guardarCodigo(db, final.rows[0].id, final.rows[0].codigo_cliente);

    await logAction(req.user.id, `Cliente ${final.rows[0].codigo_cliente} creado`, 'clientes', final.rows[0].id, `Se creó a ${final.rows[0].nombre}${final.rows[0].apellido ? ' ' + final.rows[0].apellido : ''}. Estado: ${final.rows[0].estado}.`);
    res.status(201).json(clientOut(final.rows[0]));
  } catch (e) {
    console.error(e);
    if (e.code === '23505') return res.status(409).json({ error: 'El código de cliente ya existe' });
    res.status(500).json({ error: 'No se pudo crear el cliente' });
  }
});

app.put('/api/clientes/:id', auth, async (req, res) => {
  try {
    const id = intId(req.params.id);
    const old = await db.query('SELECT * FROM clientes WHERE id=$1', [id]);
    if (!old.rows.length) return res.status(404).json({ error: 'Cliente no encontrado' });
    if (req.user.rol !== 'admin' && old.rows[0].asesora_id !== req.user.id) return res.status(403).json({ error: 'No tienes permiso' });

    const b = req.body || {};
    const advisorId = old.rows[0].asesora_id; // la asesora no se cambia aquí: solo con «Reasignar cartera»
    const parts = String(b.name || '').trim().split(/\s+/);
    const nombre = parts.shift() || '';
    const apellido = parts.join(' ') || null;
    const code = String(b.code || old.rows[0].codigo_cliente || '').trim().toUpperCase() || await siguienteCodigoCliente(db, b.codeParts);
    const ocupado = await correlativoOcupado(code, id);
    if (ocupado) return res.status(409).json({ error: `Ese correlativo ya lo tiene el cliente ${ocupado}` });
    const fc = /^\d{4}-\d{2}-\d{2}$/.test(String(b.firstContactDate || '')) ? String(b.firstContactDate) : null;

    // Si quien llama no manda la cédula (otras pantallas), se conserva la que ya tenía en vez de borrarla.
    const ced = b.idNumber === undefined ? { valor: old.rows[0].cedula || null } : limpiarCedula(b.idNumber);
    if (ced.error) return res.status(400).json({ error: ced.error });

    await db.query(
      `UPDATE clientes SET codigo_cliente=$1,nombre=$2,apellido=$3,telefono=$4,email=$5,empresa=$6,asesora_id=$7,estado=$8,estado_venezuela=$9,fecha_primer_contacto=$10,observaciones=$11,cedula=$12,fecha_actualizacion=CURRENT_TIMESTAMP WHERE id=$13`,
      [code, nombre, apellido, b.phone || null, b.email || null, b.company || null, advisorId, b.status || 'pending', b.state || null, fc, b.notes || null, ced.valor, id]
    );

    await guardarCodigo(db, id, code);
    const final = await db.query('SELECT c.*,u.codigo_asesora FROM clientes c LEFT JOIN usuarios u ON u.id=c.asesora_id WHERE c.id=$1', [id]);
    await logAction(req.user.id, `Cliente ${code} actualizado`, 'clientes', id, `Se actualizaron los datos de ${final.rows[0].nombre}.`);
    res.json(clientOut(final.rows[0]));
  } catch (e) {
    console.error(e);
    if (e.code === '23505') return res.status(409).json({ error: 'El código de cliente ya existe' });
    res.status(500).json({ error: 'No se pudo actualizar el cliente' });
  }
});

app.delete('/api/clientes/:id', auth, async (req, res) => {
  let tx = null;
  try {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede borrar clientes' });
    const id = intId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Identificador de cliente no válido' });

    const old = await db.query('SELECT id,nombre,apellido,codigo_cliente FROM clientes WHERE id=$1', [id]);
    if (!old.rows.length) return res.status(404).json({ error: 'Cliente no encontrado' });

    const conFacturas = await db.query('SELECT codigo FROM facturas WHERE cliente_id=$1 LIMIT 1', [id]);
    if (conFacturas.rows.length) return res.status(409).json({ error: `No se puede eliminar: el cliente tiene facturas (${conFacturas.rows[0].codigo}). Se conservan por contabilidad.` });
    const fotos = await appMovil.fotosDeCliente(db, id); // los archivos se borran después; las filas caen en cascada
    const adjuntos = await documentos.documentosDe(db, { clienteId: id });
    tx = await db.connect();
    await tx.query('BEGIN');
    await tx.query('DELETE FROM etiquetas WHERE etiqueta_padre_id IN (SELECT id FROM etiquetas WHERE cliente_id=$1)', [id]);
    await tx.query('DELETE FROM etiquetas WHERE cliente_id=$1', [id]);
    await tx.query('DELETE FROM clientes WHERE id=$1', [id]);
    await tx.query('COMMIT');
    await appMovil.borrarArchivos(fotos);
    await documentos.borrarDocumentos(db, adjuntos);

    await logAction(req.user.id, `Cliente ${old.rows[0].nombre} eliminado`, 'clientes', id, `Se eliminó el cliente ${old.rows[0].codigo_cliente || ''}.`);
    res.json({ ok: true, deletedId: pref('c', id) });
  } catch (e) {
    if (tx) await tx.query('ROLLBACK').catch(() => {});
    console.error(e);
    res.status(500).json({ error: 'No se pudo eliminar el cliente' });
  } finally {
    tx?.release?.();
  }
});

app.post('/api/admin/reassign-clients', auth, async (req, res) => {
  let client;
  try {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede reasignar carteras' });
    const sourceId = intId(req.body?.sourceAdvisorId);
    const targetIds = [...new Set((req.body?.targetAdvisorIds || []).map(intId).filter(Boolean))];
    const requestedIds = [...new Set((req.body?.clientIds || []).map(intId).filter(Boolean))];

    if (!sourceId) return res.status(400).json({ error: 'Debes indicar la asesora de origen' });
    if (!targetIds.length) return res.status(400).json({ error: 'Selecciona al menos una asesora destino' });

    const source = await db.query('SELECT id,nombre,rol FROM usuarios WHERE id=$1', [sourceId]);
    // El administrador también puede tener clientes (los que registra él mismo) y repartirlos.
    if (!source.rows.length || !['asesora', 'admin'].includes(source.rows[0].rol)) return res.status(400).json({ error: 'La asesora de origen no es válida' });

    const targets = await db.query("SELECT id,nombre FROM usuarios WHERE id=ANY($1::int[]) AND rol='asesora' AND activo=TRUE", [targetIds]);
    if (targets.rows.length !== targetIds.length) return res.status(400).json({ error: 'Todas las asesoras destino deben estar activas' });

    let where = 'asesora_id=$1', params = [sourceId];
    if (requestedIds.length) {
      where += ' AND id=ANY($2::int[])';
      params.push(requestedIds);
    }

    const clients = await db.query(`SELECT id,codigo_cliente FROM clientes WHERE ${where} ORDER BY id`, params);
    if (!clients.rows.length) return res.status(400).json({ error: 'No hay clientes seleccionados para reasignar' });

    client = await db.connect();
    await client.query('BEGIN');
    const distribution = {};
    for (let i = 0; i < clients.rows.length; i++) {
      const target = targets.rows[i % targets.rows.length];
      await client.query('UPDATE clientes SET asesora_id=$1,fecha_actualizacion=CURRENT_TIMESTAMP WHERE id=$2', [target.id, clients.rows[i].id]);
      await client.query('INSERT INTO historial(usuario_id,accion,tabla_afectada,registro_id,descripcion) VALUES($1,$2,$3,$4,$5)', [
        req.user.id, `Cliente ${clients.rows[i].codigo_cliente || clients.rows[i].id} reasignado a ${target.nombre}`, 'clientes', clients.rows[i].id, `Reasignado desde ${source.rows[0].nombre} a ${target.nombre}`
      ]);
      distribution[target.id] = (distribution[target.id] || 0) + 1;
    }
    await client.query('COMMIT');

    const labels = await db.query('SELECT COUNT(*)::int AS n FROM etiquetas e WHERE e.cliente_id=ANY($1::int[])', [clients.rows.map(r => r.id)]);
    res.json({ ok: true, moved: clients.rows.length, labels: labels.rows[0].n, distribution });
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error(e);
    res.status(500).json({ error: 'No se pudo reasignar la cartera' });
  } finally {
    if (client) client.release?.();
  }
});

/* ==========================================================================
   GESTIÓN DE CONTENEDORES
   ========================================================================== */

app.post('/api/contenedores', auth, async (req, res) => {
  try {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede administrar contenedores' });
    const b = req.body || {};
    const cleanDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
    const r = await db.query(
      `INSERT INTO contenedores(numero,origen,fecha_salida,fecha_estimada,fecha_llegada,estado,observaciones)
       VALUES($1,$2,NULLIF($3,'')::date,NULLIF($4,'')::date,${LLEGADA_SQL('$5', '$7', true)},$5,$6)
       RETURNING id,numero,origen,TO_CHAR(fecha_salida,'YYYY-MM-DD') AS fecha_salida,TO_CHAR(fecha_estimada,'YYYY-MM-DD') AS fecha_estimada,TO_CHAR(fecha_llegada,'YYYY-MM-DD') AS fecha_llegada,estado,observaciones`,
      [b.number, b.origin || null, cleanDate(b.departure) || '', cleanDate(b.eta) || '', b.status || 'prep', b.notes || null, cleanDate(b.arrival) || '']
    );
    await logAction(req.user.id, `Contenedor ${b.number} creado`, 'contenedores', r.rows[0].id, `Se creó el contenedor ${b.number}.`);
    res.status(201).json(containerOut(r.rows[0]));
  } catch (e) {
    console.error(e);
    if (e.code === '23505') return res.status(409).json({ error: 'Ese contenedor ya existe' });
    res.status(500).json({ error: 'No se pudo crear el contenedor' });
  }
});

app.put('/api/contenedores/:id', auth, async (req, res) => {
  try {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede administrar contenedores' });
    const id = intId(req.params.id);
    const b = req.body || {};
    const cleanDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;

    const r = await db.query(
      `UPDATE contenedores SET numero=$1,origen=$2,fecha_salida=NULLIF($3,'')::date,fecha_estimada=NULLIF($4,'')::date,fecha_llegada=${LLEGADA_SQL('$5', '$8')},estado=$5,observaciones=$6 WHERE id=$7
       RETURNING id,numero,origen,TO_CHAR(fecha_salida,'YYYY-MM-DD') AS fecha_salida,TO_CHAR(fecha_estimada,'YYYY-MM-DD') AS fecha_estimada,TO_CHAR(fecha_llegada,'YYYY-MM-DD') AS fecha_llegada,estado,observaciones`,
      [b.number, b.origin || null, cleanDate(b.departure) || '', cleanDate(b.eta) || '', b.status || 'prep', b.notes || null, id, cleanDate(b.arrival) || '']
    );

    if (!r.rows.length) return res.status(404).json({ error: 'Contenedor no encontrado' });
    await logAction(req.user.id, `Contenedor ${b.number} actualizado`, 'contenedores', id, `Se actualizaron datos del contenedor.`);
    res.json(containerOut(r.rows[0]));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo actualizar el contenedor' });
  }
});

app.delete('/api/contenedores/:id', auth, async (req, res) => {
  let tx = null;
  try {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede administrar contenedores' });
    const id = intId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Identificador de contenedor no válido' });

    const old = await db.query('SELECT id,numero FROM contenedores WHERE id=$1', [id]);
    if (!old.rows.length) return res.status(404).json({ error: 'Contenedor no encontrado' });

    tx = await db.connect();
    await tx.query('BEGIN');
    await tx.query('UPDATE etiquetas SET contenedor_id=NULL,fecha_actualizacion=CURRENT_TIMESTAMP WHERE contenedor_id=$1', [id]);
    await tx.query('DELETE FROM contenedores WHERE id=$1', [id]);
    await tx.query('COMMIT');

    await logAction(req.user.id, `Contenedor ${old.rows[0].numero} eliminado`, 'contenedores', id, `Se eliminó el contenedor.`);
    res.json({ ok: true, deletedId: pref('co', id) });
  } catch (e) {
    if (tx) await tx.query('ROLLBACK').catch(() => {});
    console.error(e);
    res.status(500).json({ error: 'No se pudo eliminar el contenedor' });
  } finally {
    tx?.release?.();
  }
});

/* ==========================================================================
   GESTIÓN DE ETIQUETAS Y FAMILIAS (SUBETIQUETAS)
   ========================================================================== */

/**
 * Fecha de llegada a Venezuela al guardar un contenedor: con estado «En Venezuela», «Entregado» o «Cerrado» se usa la
 * fecha que indique el administrador o, si no indica ninguna, la que ya tenía o la de hoy. En los demás estados, vacía.
 * La cobranza cuenta los días de cada factura desde esta fecha.
 */
const LLEGADA_SQL = (estado, fecha, nuevo = false) => `CASE WHEN ${estado} IN ('ve','done','closed') THEN COALESCE(NULLIF(${fecha},'')::date,${nuevo ? '' : 'fecha_llegada,'}CURRENT_DATE) ELSE NULL END`;

const DIGITOS_ETIQUETA = 5;
const MINUTOS_RESERVA = 5;
const formatoEtiqueta = (n) => String(n).padStart(DIGITOS_ETIQUETA, '0');

/** Números reservados (sin vencer) por OTRAS personas. Sin la migración 20261116000000 no hay reservas. */
async function reservadosPorOtros(usuarioId) {
  try {
    const r = await db.query('SELECT numero FROM reservas_etiqueta WHERE vence_en > CURRENT_TIMESTAMP AND usuario_id <> $1', [usuarioId || 0]);
    return new Set(r.rows.map((x) => Number(x.numero)));
  } catch { return new Set(); }
}

/**
 * Siguiente número correlativo de etiqueta: el mayor número (solo dígitos) de las etiquetas principales + 1, con cinco
 * dígitos (00001, 00002…), saltando los que otra persona tiene reservados. `minimo` sirve para saltar uno ya tomado.
 */
async function siguienteCorrelativo(minimo = 1, usuarioId = null) {
  const r = await db.query('SELECT numero FROM etiquetas WHERE etiqueta_padre_id IS NULL');
  let mayor = 0;
  for (const x of r.rows) { const t = String(x.numero || '').trim(); if (/^\d{1,12}$/.test(t)) mayor = Math.max(mayor, Number(t)); }
  const reservados = await reservadosPorOtros(usuarioId);
  let n = Math.max(mayor + 1, minimo);
  while (reservados.has(n)) n++;
  return formatoEtiqueta(n);
}

/** Reserva vigente de esta persona (o null). */
async function reservaDe(usuarioId) {
  try {
    return (await db.query('SELECT numero FROM reservas_etiqueta WHERE usuario_id=$1 AND vence_en > CURRENT_TIMESTAMP ORDER BY creado_en DESC LIMIT 1', [usuarioId])).rows[0] || null;
  } catch { return null; }
}

/** Costo acordado con el cliente: null si viene vacío, undefined si no es un número válido. */
function costoCliente(v) {
  if (v === '' || v == null) return null;
  const n = Number(String(v).replace(',', '.'));
  return Number.isFinite(n) && n >= 0 && n < 10000000 ? Math.round(n * 100) / 100 : undefined;
}

/** Positiva, con dos decimales como máximo; null indica que aún no se acordó. */
function tarifaLclEtiqueta(v) {
  if (v === '' || v == null) return null;
  const texto = String(v).trim().replace(',', '.');
  if (!/^\d+(?:\.\d{1,2})?$/.test(texto)) return undefined;
  const n = Number(texto);
  return n > 0 && n < 10000000 ? n : undefined;
}

/** Guarda el costo acordado. Sin la migración 20261113000000 la columna no existe: la etiqueta se guarda igual. */
/** Guarda el área (estado de destino). Sin la migración 20261118000000 la columna no existe: la etiqueta se guarda igual. */
async function fijarAreaEtiqueta(fila, estado) {
  try {
    await db.query('UPDATE etiquetas SET area_destino=$1 WHERE id=$2', [estado, fila.id]);
    fila.area_destino = estado;
  } catch (e) { if (e.code === '23514' && e.message.startsWith('Rutas:')) throw e; console.error('Área de la etiqueta no guardada (¿falta la migración 20261118000000?):', e.message); }
}

async function fijarCostoEtiqueta(fila, costo) {
  try {
    await db.query('UPDATE etiquetas SET costo_cliente_usd=$1 WHERE id=$2', [costo, fila.id]);
    fila.costo_cliente_usd = costo;
  } catch (e) { console.error('Costo de la etiqueta no guardado (¿falta la migración 20261113000000?):', e.message); }
}

/** Guarda en la etiqueta su asesora. Sin la migración 20261110000000 la columna no existe: la etiqueta se guarda igual. */
async function fijarAsesoraEtiqueta(fila, asesoraId) {
  try {
    await db.query('UPDATE etiquetas SET asesora_id=$1 WHERE id=$2', [asesoraId || null, fila.id]);
    fila.asesora_id = asesoraId || null;
  } catch (e) { console.error('Asesora de la etiqueta no guardada (¿falta la migración 20261110000000?):', e.message); }
}

/**
 * Reserva del siguiente número de etiqueta por 5 minutos para quien abre «Nueva etiqueta». Si ya tiene una vigente,
 * se le renueva la misma. DELETE la suelta (al cerrar el formulario sin guardar).
 */
app.post('/api/etiquetas/reservar-numero', auth, async (req, res) => {
  try {
    await db.query('DELETE FROM reservas_etiqueta WHERE vence_en <= CURRENT_TIMESTAMP');
    const propia = await reservaDe(req.user.id);
    const usado = propia && (await db.query('SELECT 1 FROM etiquetas WHERE numero=$1', [propia.numero])).rows.length;
    if (propia && !usado) {
      await db.query(`UPDATE reservas_etiqueta SET vence_en = CURRENT_TIMESTAMP + INTERVAL '${MINUTOS_RESERVA} minutes' WHERE numero=$1`, [propia.numero]);
      return res.json({ number: propia.numero, seconds: MINUTOS_RESERVA * 60 });
    }
    await db.query('DELETE FROM reservas_etiqueta WHERE usuario_id=$1', [req.user.id]);
    let numero = await siguienteCorrelativo(1, req.user.id);
    for (let intento = 0; ; intento++) {
      try {
        await db.query(`INSERT INTO reservas_etiqueta(numero,usuario_id,vence_en) VALUES($1,$2,CURRENT_TIMESTAMP + INTERVAL '${MINUTOS_RESERVA} minutes')`, [numero, req.user.id]);
        break;
      } catch (e) {
        if (e.code !== '23505' || intento >= 5) throw e;
        numero = await siguienteCorrelativo(Number(numero) + 1, req.user.id);
      }
    }
    res.json({ number: numero, seconds: MINUTOS_RESERVA * 60 });
  } catch (e) {
    console.error(e);
    res.status(e.code === '42P01' ? 503 : 500).json({ error: e.code === '42P01' ? 'Falta aplicar la migración 20261116000000_etiquetas_5_digitos_reserva.sql' : 'No se pudo reservar el número' });
  }
});

app.delete('/api/etiquetas/reservar-numero', auth, async (req, res) => {
  try { await db.query('DELETE FROM reservas_etiqueta WHERE usuario_id=$1', [req.user.id]); } catch { /* sin la tabla no hay nada que soltar */ }
  res.json({ ok: true });
});

app.post('/api/etiquetas', auth, async (req, res) => {
  try {
    const b = req.body || {}, clientId = intId(b.clientId), containerId = b.containerId ? intId(b.containerId) : null;
    if (b.destinationState !== undefined && !estadoValido(b.destinationState)) return res.status(400).json({ error: 'Selecciona un estado de destino válido para el shipping mark' });
    // El número de la etiqueta principal lo asigna el sistema (correlativo); el de la subetiqueta sale de la principal.
    if (!clientId) return res.status(400).json({ error: 'El cliente es obligatorio' });
    const tarifaLcl = tarifaLclEtiqueta(b.seaRateLcl);
    if (tarifaLcl === undefined) return res.status(400).json({ error: 'La tarifa LCL debe ser mayor que cero y tener hasta dos decimales' });
    const costo = costoCliente(b.clientCost);
    if (costo === undefined) return res.status(400).json({ error: 'El costo acordado con el cliente debe ser un número en dólares, 0 o mayor' });

    const c = await db.query('SELECT asesora_id, estado_venezuela FROM clientes WHERE id=$1', [clientId]);
    if (!c.rows.length) return res.status(404).json({ error: 'Cliente no encontrado' });
    if (req.user.rol !== 'admin' && c.rows[0].asesora_id !== req.user.id) return res.status(403).json({ error: 'No tienes permiso' });

    const parentId = b.parentLabelId ? intId(b.parentLabelId) : null;
    let familyCode = null, hasSubs = !!b.hasSubLabels, labelNumber = '';
    let boxesPacking = b.boxesPacking === '' || b.boxesPacking == null ? null : intVal(b.boxesPacking),
        boxesChina = b.boxesChina === '' || b.boxesChina == null ? null : intVal(b.boxesChina),
        cbmPacking = b.cbmPacking === '' || b.cbmPacking == null ? null : numVal(b.cbmPacking),
        cbmChina = b.cbmChina === '' || b.cbmChina == null ? null : numVal(b.cbmChina);

    if (parentId) {
      const p = await db.query('SELECT id,numero,cliente_id,familia_codigo,etiqueta_padre_id,cajas_packing_list,cajas_en_china,cbm_packing_list,cbm_real_china FROM etiquetas WHERE id=$1', [parentId]);
      if (!p.rows.length) return res.status(404).json({ error: 'Etiqueta principal no encontrada' });
      const root = p.rows[0];
      if (Number(root.cliente_id) !== clientId) return res.status(400).json({ error: 'La subetiqueta debe pertenecer al mismo cliente' });
      if (root.etiqueta_padre_id) return res.status(400).json({ error: 'Solo una etiqueta principal puede tener subetiquetas' });

      if (!labelNumber) {
        const q = await db.query("SELECT COALESCE(MAX(substring(numero from '-([0-9]+)$')::int),0)+1 AS n FROM etiquetas WHERE etiqueta_padre_id=$1 AND numero ~ '-[0-9]+$'", [parentId]);
        labelNumber = `${root.numero}-${Number(q.rows[0]?.n || 1)}`;
      }

      const boxExpected = Number(root.cajas_packing_list || 0), boxBase = Number(root.cajas_en_china || 0);
      const boxQ = await db.query('SELECT COALESCE(SUM(cajas_packing_list),0)::int AS n FROM etiquetas WHERE etiqueta_padre_id=$1', [parentId]);
      const boxSubs = Number(boxQ.rows[0]?.n || 0), incomingBoxes = Math.max(0, Number(boxesPacking || 0)), boxAvailable = Math.max(boxExpected - boxBase - boxSubs, 0);

      if (boxExpected > 0 && incomingBoxes > boxAvailable) return res.status(400).json({ error: `Las subetiquetas no pueden registrar más de ${boxAvailable} cajas disponibles.` });

      const cbmExpected = Number(root.cbm_packing_list || 0), cbmBase = Number(root.cbm_real_china || 0);
      const cbmQ = await db.query('SELECT COALESCE(SUM(cbm_real_china),0) AS n FROM etiquetas WHERE etiqueta_padre_id=$1', [parentId]);
      const cbmSubs = Number(cbmQ.rows[0]?.n || 0), cbmAvailable = Math.max(cbmExpected - cbmBase - cbmSubs, 0);

      cbmPacking = cbmAvailable;
      boxesPacking = boxesPacking == null ? 0 : boxesPacking;
      boxesChina = null;
      familyCode = null;
      hasSubs = false;
      await db.query('UPDATE etiquetas SET tiene_subetiquetas=TRUE WHERE id=$1', [parentId]);
    }

    const cleanDate = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
    const status = b.status === 'done' ? 'facturado' : (b.status || 'prep');

    // Correlativo: si dos etiquetas se crean a la vez y chocan, se toma el siguiente número.
    // Si trae el número que esta persona tiene reservado (y sigue vigente), se usa ese; si no, el siguiente libre.
    const automatico = !parentId;
    if (automatico) {
      const reserva = await reservaDe(req.user.id);
      labelNumber = reserva && String(b.number || '').trim() === reserva.numero ? reserva.numero : await siguienteCorrelativo(1, req.user.id);
    }
    let r;
    for (let intento = 0; ; intento++) {
      try {
        r = await db.query(
          `INSERT INTO etiquetas(numero,cliente_id,contenedor_id,estado,observaciones,tipo_mercancia,cajas_packing_list,cajas_en_china,cajas_recibidas_venezuela,cbm_packing_list,cbm_real_china,familia_codigo,etiqueta_padre_id,tiene_subetiquetas,fecha_llegada_china,fecha_salida_china,tarifa_lcl_usd_cbm)
           VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,NULLIF($15,'')::date,NULLIF($16,'')::date,$17) RETURNING *`,
          [labelNumber, clientId, containerId, status, b.notes || null, b.cargoType || null, boxesPacking, boxesChina, null, cbmPacking, cbmChina, familyCode, parentId, hasSubs, cleanDate(b.arrivalChina) || '', null, tarifaLcl]
        );
        break;
      } catch (e) {
        if (e.code !== '23505' || !automatico || intento >= 4) throw e;
        labelNumber = await siguienteCorrelativo(Number(labelNumber) + 1, req.user.id);
      }
    }
    if (automatico) { try { await db.query('DELETE FROM reservas_etiqueta WHERE usuario_id=$1 OR numero=$2', [req.user.id, labelNumber]); } catch { /* sin la migración */ } }
    if (costo !== null) await fijarCostoEtiqueta(r.rows[0], costo);
    // Destino propio del shipping mark; no se hereda del cliente.
    const area = estadoValido(b.destinationState);
    if (area) await fijarAreaEtiqueta(r.rows[0], area);

    await fijarAsesoraEtiqueta(r.rows[0], c.rows[0].asesora_id);
    await logAction(req.user.id, `Etiqueta ${labelNumber} agregada`, 'etiquetas', r.rows[0].id, `Se creó la etiqueta ${labelNumber}.`);
    res.status(201).json(labelOut(r.rows[0]));
  } catch (e) {
    if (e.code === '23514' && e.message.startsWith('Rutas:')) return res.status(409).json({ error: e.message });
    console.error(e);
    if (e.code === '23505') return res.status(409).json({ error: 'Esa etiqueta ya existe' });
    res.status(500).json({ error: 'No se pudo crear la etiqueta' });
  }
});

app.put('/api/etiquetas/:id', auth, async (req, res) => {
  try {
    const id = intId(req.params.id);
    const oldQ = await db.query('SELECT e.*,c.asesora_id AS cliente_asesora_id,(SELECT COUNT(*) FROM etiquetas x WHERE x.etiqueta_padre_id=e.id) AS child_count FROM etiquetas e LEFT JOIN clientes c ON c.id=e.cliente_id WHERE e.id=$1', [id]);
    if (!oldQ.rows.length) return res.status(404).json({ error: 'Etiqueta no encontrada' });
    const old = oldQ.rows[0];
    if (req.user.rol !== 'admin' && old.cliente_asesora_id !== req.user.id) return res.status(403).json({ error: 'No tienes permiso' });

    const b = req.body || {}, clientId = intId(b.clientId), containerId = b.containerId ? intId(b.containerId) : null, parentId = b.parentLabelId ? intId(b.parentLabelId) : null;
    if (b.destinationState !== undefined && !estadoValido(b.destinationState)) return res.status(400).json({ error: 'Selecciona un estado de destino válido para el shipping mark' });
    const tarifaLcl = b.seaRateLcl === undefined ? old.tarifa_lcl_usd_cbm : tarifaLclEtiqueta(b.seaRateLcl);
    if (tarifaLcl === undefined) return res.status(400).json({ error: 'La tarifa LCL debe ser mayor que cero y tener hasta dos decimales' });
    let labelNumber = String(b.number || old.numero).trim(), familyCode = old.familia_codigo || null, hasSubs = !!b.hasSubLabels;
    let boxesPacking = b.boxesPacking === '' || b.boxesPacking == null ? null : intVal(b.boxesPacking),
        boxesChina = b.boxesChina === '' || b.boxesChina == null ? null : intVal(b.boxesChina),
        cbmPacking = b.cbmPacking === '' || b.cbmPacking == null ? null : numVal(b.cbmPacking),
        cbmChina = b.cbmChina === '' || b.cbmChina == null ? null : numVal(b.cbmChina);

    const status = b.status === 'done' ? 'facturado' : (b.status || 'prep');
    const r = await db.query(
      `UPDATE etiquetas SET numero=$1,cliente_id=$2,contenedor_id=$3,estado=$4,observaciones=$5,lista=$6,tipo_mercancia=$7,cajas_packing_list=$8,cajas_en_china=$9,cajas_recibidas_venezuela=NULL,cbm_packing_list=$10,cbm_real_china=$11,familia_codigo=$12,etiqueta_padre_id=$13,tiene_subetiquetas=$14,fecha_llegada_china=NULL,fecha_salida_china=NULL,tarifa_lcl_usd_cbm=CASE WHEN $17 THEN $16 ELSE tarifa_lcl_usd_cbm END,fecha_actualizacion=CURRENT_TIMESTAMP WHERE id=$15 RETURNING *`,
      [labelNumber, clientId, containerId, status, b.notes || null, !!b.ready, b.cargoType || null, boxesPacking, boxesChina, cbmPacking, cbmChina, familyCode, parentId, hasSubs, id, tarifaLcl, b.seaRateLcl !== undefined]
    );

    if (b.destinationState !== undefined) {
      const area = b.destinationState === '' ? null : estadoValido(b.destinationState);
      if (b.destinationState !== '' && !area) return res.status(400).json({ error: 'El área debe ser uno de los 24 estados de Venezuela' });
      await fijarAreaEtiqueta(r.rows[0], area);
    }
    if (b.clientCost !== undefined) {
      const costoNuevo = costoCliente(b.clientCost);
      if (costoNuevo === undefined) return res.status(400).json({ error: 'El costo acordado con el cliente debe ser un número en dólares, 0 o mayor' });
      await fijarCostoEtiqueta(r.rows[0], costoNuevo);
    }
    // Si la etiqueta pasa a otro cliente, queda con la asesora de ese cliente; si no, conserva la suya.
    if (Number(old.cliente_id) !== Number(clientId)) {
      const nuevo = await db.query('SELECT asesora_id FROM clientes WHERE id=$1', [clientId]);
      await fijarAsesoraEtiqueta(r.rows[0], nuevo.rows[0]?.asesora_id ?? null);
    }
    await logAction(req.user.id, `Etiqueta ${labelNumber} actualizada`, 'etiquetas', id, `Se actualizó la etiqueta.`);
    await appMovil.avisarCambioDeEstado(db, old, r.rows[0]); // avisa al cliente solo si cambió lo que ve en la app
    res.json(labelOut(r.rows[0]));
  } catch (e) {
    if (e.code === '23514' && e.message.startsWith('Rutas:')) return res.status(409).json({ error: e.message });
    console.error(e);
    if (e.code === '23505') return res.status(409).json({ error: 'Esa etiqueta ya existe' });
    res.status(500).json({ error: 'No se pudo actualizar la etiqueta' });
  }
});

app.delete('/api/etiquetas/:id', auth, async (req, res) => {
  const client = await db.connect().catch(() => null);
  try {
    const id = intId(req.params.id);
    if (!id) return res.status(400).json({ error: 'Identificador de etiqueta no válido' });
    const old = await db.query(`SELECT e.id,e.numero,e.etiqueta_padre_id,e.cliente_id,c.asesora_id FROM etiquetas e LEFT JOIN clientes c ON c.id=e.cliente_id WHERE e.id=$1`, [id]);
    if (!old.rows.length) return res.status(404).json({ error: 'Etiqueta no encontrada' });
    if (req.user.rol !== 'admin' && old.rows[0].asesora_id !== req.user.id) return res.status(403).json({ error: 'No tienes permiso para eliminar esta etiqueta' });

    const hijas = await db.query('SELECT id FROM etiquetas WHERE etiqueta_padre_id=$1', [id]);
    const fotos = await appMovil.fotosDeEtiquetas(db, [id, ...hijas.rows.map(h => h.id)]); // archivos a borrar tras el COMMIT
    const adjuntos = await documentos.documentosDe(db, { etiquetaIds: [id, ...hijas.rows.map(h => h.id)] });

    if (client) await client.query('BEGIN');
    const q = (text, params) => client ? client.query(text, params) : db.query(text, params);
    const parentId = old.rows[0].etiqueta_padre_id;
    let deletedNumbers = [];

    if (!parentId) {
      const children = await q('SELECT id,numero FROM etiquetas WHERE etiqueta_padre_id=$1', [id]);
      deletedNumbers = children.rows.map(r => r.numero);
      if (children.rows.length) await q('DELETE FROM etiquetas WHERE etiqueta_padre_id=$1', [id]);
    } else {
      deletedNumbers = [old.rows[0].numero];
    }
    await q('DELETE FROM etiquetas WHERE id=$1', [id]);
    if (parentId) {
      await q('UPDATE etiquetas SET tiene_subetiquetas=EXISTS(SELECT 1 FROM etiquetas x WHERE x.etiqueta_padre_id=$1) WHERE id=$1', [parentId]);
    }
    if (client) await client.query('COMMIT');
    await appMovil.borrarArchivos(fotos);
    await documentos.borrarDocumentos(db, adjuntos);

    await logAction(req.user.id, `Etiqueta ${old.rows[0].numero} eliminada`, 'etiquetas', id, `Se eliminó la etiqueta.`);
    res.json({ ok: true, deleted: deletedNumbers.length + 1 });
  } catch (e) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    console.error(e);
    res.status(500).json({ error: 'No se pudo eliminar la etiqueta' });
  } finally {
    client?.release?.();
  }
});

/* ==========================================================================
   INCIDENCIAS / QUEJAS CON FORMATO PDF Y ARCHIVOS ADJUNTOS
   ========================================================================== */

const complaintUpload = multer({
  storage: multer.memoryStorage(),
  limits: { files: 15, fileSize: 12 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = /^(image\/(jpeg|png)|application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|application\/vnd\.ms-excel|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet|text\/plain|text\/csv)$/i.test(String(file.mimetype || ''));
    cb(allowed ? null : new Error('Tipo de archivo no permitido.'), allowed);
  }
});

app.post('/api/quejas', auth, complaintUpload.array('files', 15), async (req, res) => {
  try {
    const b = req.body || {};
    if (!b.subject || !b.detail || !b.incidentDate) return res.status(400).json({ error: 'Fecha, tipo de incidencia y detalle son obligatorios' });
    const advisorQ = await db.query('SELECT codigo_asesora FROM usuarios WHERE id=$1', [req.user.id]);
    const advisorCode = String(b.advisorCode || advisorQ.rows[0]?.codigo_asesora || '').trim() || null;
    const cleanDate = /^\d{4}-\d{2}-\d{2}$/.test(String(b.incidentDate)) ? String(b.incidentDate) : null;

    const r = await db.query(
      `INSERT INTO quejas(usuario_id,asunto,detalle,prioridad,estado,fecha_incidencia,codigo_asesor,codigo_cliente,codigo_etiqueta,area_involucrada,evidencia)
       VALUES($1,$2,$3,$4,'pendiente',$5,$6,$7,$8,$9,$10) RETURNING *`,
      [req.user.id, String(b.subject).trim(), String(b.detail).trim(), b.priority || 'medio', cleanDate, advisorCode, b.clientCode || null, b.labelCode || null, b.area || 'logistica', b.evidence || null]
    );

    const complaintId = Number(r.rows[0].id);
    const files = Array.isArray(req.files) ? req.files : [];
    if (files.length) {
      for (const f of files) {
        const ext = path.extname(String(f.originalname || '')).toLowerCase().replace(/[^a-z0-9.]/g, '');
        const stored = `${Date.now()}_${Math.random().toString(36).slice(2, 10)}${ext}`;
        const guardado = await almacenes.quejas.guardar(`${pref('q', complaintId)}/${stored}`, f.buffer, f.mimetype);
        // multer entrega el nombre como latin1: «evidencia ñandú.png» llegaría como «evidencia Ã±andÃº.png».
        const nombreOriginal = Buffer.from(String(f.originalname || ''), 'latin1').toString('utf8').slice(0, 255);
        await db.query('INSERT INTO queja_archivos(queja_id,nombre_original,nombre_guardado,mime_type,tamano,almacen) VALUES($1,$2,$3,$4,$5,$6)', [
          complaintId, nombreOriginal, guardado.clave, f.mimetype, f.size, guardado.almacen
        ]);
      }
    }

    await logAction(req.user.id, `Incidencia enviada: ${b.subject}`, 'quejas', complaintId, `Registrada por ${req.user.nombre}.`);
    const at = await db.query('SELECT id,nombre_original,mime_type,tamano FROM queja_archivos WHERE queja_id=$1 ORDER BY id', [complaintId]);
    res.status(201).json(complaintOut({ ...r.rows[0], attachments: at.rows.map(f => ({ id: pref('qa', f.id), name: f.nombre_original, mime: f.mime_type, size: Number(f.tamano || 0) })) }));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: e.message || 'No se pudo registrar la incidencia' });
  }
});

/** Descarga de un adjunto de incidencia (la web ya llamaba a esta ruta y no existía). Solo el administrador o quien la registró. */
app.get('/api/quejas/:id/archivos/:fileId', auth, async (req, res) => {
  try {
    const qid = intId(req.params.id);
    const q = (await db.query('SELECT id,usuario_id FROM quejas WHERE id=$1', [qid])).rows[0];
    if (!q) return res.status(404).json({ error: 'Incidencia no encontrada' });
    if (req.user.rol !== 'admin' && q.usuario_id !== req.user.id) return res.status(403).json({ error: 'No tienes permiso' });
    const f = (await db.query('SELECT nombre_original,nombre_guardado,mime_type,almacen FROM queja_archivos WHERE id=$1 AND queja_id=$2', [intId(req.params.fileId), qid])).rows[0];
    if (!f) return res.status(404).json({ error: 'Archivo no encontrado' });
    let contenido = await almacenes.quejas.leer(f.almacen || 'disco', f.nombre_guardado);
    if (!contenido && (f.almacen || 'disco') === 'disco') { // archivos anteriores: uploads/quejas/q<id>/<archivo>
      const viejo = path.join(UPLOAD_ROOT, pref('q', qid), path.basename(f.nombre_guardado));
      if (fs.existsSync(viejo)) contenido = fs.readFileSync(viejo);
    }
    if (!contenido) return res.status(404).json({ error: 'Archivo no encontrado' });
    res.setHeader('Content-Type', f.mime_type || 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(f.nombre_original || 'archivo')}`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(contenido);
  } catch (e) { console.error(e); res.status(500).json({ error: 'No se pudo descargar el archivo' }); }
});

app.get('/api/quejas', auth, async (req, res) => {
  try {
    const r = req.user.rol === 'admin'
      ? await db.query('SELECT * FROM quejas ORDER BY creado_en DESC')
      : await db.query('SELECT * FROM quejas WHERE usuario_id=$1 ORDER BY creado_en DESC', [req.user.id]);
    res.json(r.rows.map(complaintOut));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudieron cargar las incidencias' });
  }
});

app.get('/api/quejas/:id/pdf', auth, async (req, res) => {
  try {
    const id = intId(req.params.id);
    const q = await db.query('SELECT * FROM quejas WHERE id=$1', [id]);
    if (!q.rows.length) return res.status(404).json({ error: 'Incidencia no encontrada' });

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="INC-${String(id).padStart(4, '0')}.pdf"`);

    const doc = new PDFDocument({ size: 'A4', margin: 48 });
    doc.pipe(res);
    doc.font('Helvetica-Bold').fontSize(18).text(`CATAY CARGO - INCIDENCIA INC-${String(id).padStart(4, '0')}`);
    doc.moveDown(0.5);
    doc.font('Helvetica').fontSize(10).text(`Fecha: ${q.rows[0].fecha_incidencia || q.rows[0].creado_en}`);
    doc.text(`Asunto: ${q.rows[0].asunto}`);
    doc.text(`Prioridad: ${q.rows[0].prioridad}`);
    doc.text(`Estado: ${q.rows[0].estado}`);
    doc.moveDown(1);
    doc.font('Helvetica-Bold').text('Detalle:');
    doc.font('Helvetica').text(q.rows[0].detalle);
    if (q.rows[0].respuesta) {
      doc.moveDown(1);
      doc.font('Helvetica-Bold').text('Respuesta Administración:');
      doc.font('Helvetica').text(q.rows[0].respuesta);
    }
    doc.end();
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Error generando PDF' });
  }
});

app.put('/api/quejas/:id', auth, async (req, res) => {
  try {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede responder incidencias' });
    const id = intId(req.params.id);
    const old = await db.query('SELECT * FROM quejas WHERE id=$1', [id]);
    if (!old.rows.length) return res.status(404).json({ error: 'Incidencia no encontrada' });

    const b = req.body || {};
    let status = b.status || old.rows[0].estado;
    const response = String(b.response ?? old.rows[0].respuesta ?? '').trim();
    if (response && status === 'pendiente') status = 'respondida';

    const r = await db.query(`UPDATE quejas SET estado=$1,respuesta=$2,respondido_en=CASE WHEN $2<>'' THEN CURRENT_TIMESTAMP ELSE respondido_en END WHERE id=$3 RETURNING *`, [status, response, id]);
    await logAction(req.user.id, `Incidencia ${id} actualizada`, 'quejas', id, `Respuesta registrada.`);
    res.json(complaintOut(r.rows[0]));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo guardar la respuesta' });
  }
});

/* ==========================================================================
   RECORDATORIOS Y NOTAS DE EQUIPO
   ========================================================================== */

app.get('/api/team-notes', auth, async (req, res) => {
  try {
    await db.query("DELETE FROM notas_equipo WHERE creado_en < CURRENT_TIMESTAMP - INTERVAL '7 days'");
    const r = await db.query('SELECT * FROM notas_equipo ORDER BY creado_en DESC LIMIT 100');
    res.json(r.rows.map(teamNoteOut));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudieron cargar las notas' });
  }
});

app.post('/api/team-notes', auth, async (req, res) => {
  try {
    const text = String(req.body?.text || '').trim();
    if (!text) return res.status(400).json({ error: 'La nota no puede estar vacía' });
    await db.query("DELETE FROM notas_equipo WHERE creado_en < CURRENT_TIMESTAMP - INTERVAL '7 days'");
    const r = await db.query('INSERT INTO notas_equipo(usuario_id,texto) VALUES($1,$2) RETURNING *', [req.user.id, text]);
    res.status(201).json(teamNoteOut(r.rows[0]));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo publicar la nota' });
  }
});

app.post('/api/reminders', auth, async (req, res) => {
  try {
    const b = req.body || {};
    const advisorId = b.advisorId ? intId(b.advisorId) : null;
    const clientId = b.clientId ? intId(b.clientId) : null;
    if (!b.title || !b.dueAt) return res.status(400).json({ error: 'Título y fecha son obligatorios' });

    const r = await db.query('INSERT INTO recordatorios(titulo,notas,cliente_id,asesora_id,fecha_hora,completado,creado_por) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *', [
      String(b.title).trim(), b.notes || null, clientId, advisorId, b.dueAt, !!b.completed, req.user.id
    ]);
    res.status(201).json(reminderOut(r.rows[0]));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo crear el recordatorio' });
  }
});

app.put('/api/reminders/:id', auth, async (req, res) => {
  try {
    const id = intId(req.params.id);
    const old = await db.query('SELECT * FROM recordatorios WHERE id=$1', [id]);
    if (!old.rows.length) return res.status(404).json({ error: 'Recordatorio no encontrado' });

    const b = req.body || {};
    const title = String(b.title ?? old.rows[0].titulo).trim();
    const notes = b.notes ?? old.rows[0].notas;
    const dueAt = b.dueAt || old.rows[0].fecha_hora;
    const completed = !!b.completed;

    const r = await db.query('UPDATE recordatorios SET titulo=$1,notas=$2,fecha_hora=$3,completado=$4 WHERE id=$5 RETURNING *', [title, notes, dueAt, completed, id]);
    res.json(reminderOut(r.rows[0]));
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo actualizar el recordatorio' });
  }
});

app.delete('/api/reminders/:id', auth, async (req, res) => {
  try {
    const id = intId(req.params.id);
    await db.query('DELETE FROM recordatorios WHERE id=$1', [id]);
    res.json({ ok: true });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'No se pudo eliminar el recordatorio' });
  }
});

/* ==========================================================================
   EXPORTACIÓN & RESPALDO DE SEGURIDAD (BACKUP ZIP CSV)
   ========================================================================== */

function csvEscapeValue(value) {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return '';
    value = value.toISOString();
  } else if (typeof value === 'object') {
    try { value = JSON.stringify(value); } catch { value = String(value); }
  }
  let str = String(value).replace(/\r?\n/g, '\n');
  // Inyección de fórmulas (CSV injection): un texto que empieza con = + - @ se ejecutaría al abrir el CSV en Excel.
  // Se antepone una comilla simple, salvo números y teléfonos (solo dígitos y separadores), que no pueden ser fórmulas peligrosas.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(str) && !/^[+-]?[\d\s().,-]+$/.test(str)) str = `'${str}`;
  return /[";\n\r]/.test(str) ? '"' + str.replace(/"/g, '""') + '"' : str;
}

function rowsToExcelCsv(rows) {
  const cols = [];
  for (const row of rows) {
    for (const k of Object.keys(row || {})) {
      if (!cols.includes(k)) cols.push(k);
    }
  }
  const header = cols.map(csvEscapeValue).join(';');
  const lines = rows.map(row => cols.map(k => csvEscapeValue(row?.[k])).join(';'));
  return '\uFEFF' + [header, ...lines].join('\r\n') + '\r\n';
}

app.get('/api/admin/backup-csv.zip', auth, async (req, res) => {
  if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede descargar copias de seguridad' });
  try {
    const [clientesQ, etiquetasQ, contenedoresQ] = await Promise.all([
      db.query('SELECT * FROM clientes ORDER BY id'),
      db.query('SELECT * FROM etiquetas ORDER BY id'),
      db.query('SELECT * FROM contenedores ORDER BY id')
    ]);

    const stamp = new Date();
    const pad = n => String(n).padStart(2, '0');
    const filename = `CatayCargo_Backup_${stamp.getFullYear()}-${pad(stamp.getMonth() + 1)}-${pad(stamp.getDate())}_${pad(stamp.getHours())}-${pad(stamp.getMinutes())}-${pad(stamp.getSeconds())}.zip`;

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'no-store');

    const archive = archiver('zip', { zlib: { level: 9 } });
    archive.on('error', err => {
      console.error('CSV ZIP error:', err);
      if (!res.headersSent) res.status(500).json({ error: 'No se pudo generar la copia' });
    });
    archive.pipe(res);
    archive.append(rowsToExcelCsv(clientesQ.rows), { name: 'clientes.csv' });
    archive.append(rowsToExcelCsv(etiquetasQ.rows), { name: 'etiquetas.csv' });
    archive.append(rowsToExcelCsv(contenedoresQ.rows), { name: 'contenedores.csv' });
    await archive.finalize();
  } catch (e) {
    console.error('CSV backup error:', e);
    if (!res.headersSent) res.status(500).json({ error: 'No se pudo generar la copia' });
  }
});

/* ==========================================================================
   APP MÓVIL DE CLIENTES (/api/app/*) Y RUTAS DEL PERSONAL QUE LA ALIMENTAN
   ========================================================================== */

const { authCliente } = appMovil.registrar(app, { db, JWT_SECRET, loginLimiter, auth, intId, logAction });
// Packing lists que sube el cliente desde la app (la IA los revisa); en el panel ya no hay lector con IA.
require('./packing-cliente').registrar(app, { db, auth, intId, logAction, authCliente });
require('./ajustes').registrar(app, { db, auth, logAction });
require('./contactos').registrar(app, { db, auth, intId, logAction });
facturacion.registrar(app, { db, auth, intId, logAction, JWT_SECRET });
importador.registrar(app, { db, auth, intId, logAction });
require('./usuarios').registrar(app, { db, auth, intId, logAction, userOut, getBootstrap });
rutas.registrar(app, { db, auth });
fcl.registrar(app, { db, auth });
documentos.registrar(app, { db, auth, intId, logAction });

/* ==========================================================================
   WEB PÚBLICA DE CATAY CARGO (/api/web/*) Y TIENDA EN PREVENTA (/api/tienda/*)
   ========================================================================== */

webPublica.registrar(app, { db, auth, intId, logAction });
require('./encargos').registrar(app, { db, auth, intId }); // «Pídelo de China»: encargos con enlaces y fotos
require('./catalogo-china').registrar(app, { db }); // «Directo de China»: catálogo de 1688 en vivo (OTAPI)
const tiendaApi = tienda.registrar(app, { db, auth, intId, logAction });
require('./tienda-lote').registrar(app, { db, auth, logAction, ...tiendaApi }); // carga masiva desde Excel/CSV
require('./importador-1688').registrar(app, { auth, logAction }); // borradores de productos desde 1688 y otros mercados chinos

/* ==========================================================================
   CATCH-ALL / SERVIR APLICACIÓN FRONTEND
   ========================================================================== */

app.use((req, res) => {
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Ruta no encontrada' });
  res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

/* ==========================================================================
   INICIALIZACIÓN DEL SERVIDOR
   ========================================================================== */

function getLocalIpAddresses() {
  const interfaces = os.networkInterfaces();
  const addresses = [];
  for (const name of Object.keys(interfaces)) {
    for (const net of interfaces[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        addresses.push(net.address);
      }
    }
  }
  return addresses;
}

if (process.env.VERCEL) {
  // Vercel: funciones sin servidor, sin listen. Cada instancia se prepara una sola vez (conexión + administrador inicial).
  // El esquema se aplica con supabase/migrations, no al arrancar (FORCE_SCHEMA=1 lo fuerza, solo para pruebas locales).
  let listo = null;
  const preparar = async () => {
    if (typeof db.initCheck === 'function') await db.initCheck();
    if (process.env.FORCE_SCHEMA === '1') await ensureSchema();
    await ensureAdminUser();
  };
  module.exports = async (req, res) => {
    try {
      await (listo || (listo = preparar()));
    } catch (e) {
      listo = null; // la próxima solicitud lo intenta de nuevo
      console.error('No se pudo preparar la instancia:', e.message);
      return res.status(503).json({ error: 'Servicio no disponible, intenta de nuevo en unos segundos' });
    }
    return app(req, res);
  };
} else seed()
  .then(() => {
    if (db.isPostgres()) {
      const checkRoutes = () => rutas.revisarVencimientos(db).catch(e => console.error('Alertas de rutas:', e.message));
      checkRoutes();
      setInterval(checkRoutes, 5 * 60 * 1000).unref();
    }
    app.listen(PORT, '0.0.0.0', () => {
      const localIps = getLocalIpAddresses();
      console.log('====================================================');
      console.log(`🚀 CATAY CARGO Servidor Activo en Puerto ${PORT}`);
      console.log(`📍 Acceso Local:  http://localhost:${PORT}`);
      if (localIps.length) {
        localIps.forEach(ip => console.log(`🌐 Acceso Red:    http://${ip}:${PORT}`));
      }
      console.log('====================================================');
    });
  })
  .catch(err => {
    console.error('❌ Error iniciando Catay Cargo:', err);
    process.exit(1);
  });
