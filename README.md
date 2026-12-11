# Ladin Cloud v36

Mejoras incluidas:
- Mejor interlineado y espaciado general de textos.
- Sección de incidencias/quejas con formulario de registro operativo estructurado.
- Datos de incidencia: fecha, código asesor, código cliente, código etiqueta, área, tipo, impacto, detalle y evidencia.
- Administrador puede revisar y responder incidencias desde un formulario claro.
- Las asesoras pueden consultar sus propias incidencias y ver la respuesta del administrador.
- Respuestas se guardan con estado y fecha de respuesta.


V49: alertas de salud de clientes en selector: ⚠️ si alguna etiqueta tiene error, ✅ solo si todas están 100% correctas; validación estricta de cajas, CBM, mercancía y contenedor/fecha cuando corresponde.


Cambios v53: Cartera y mercancía con botón Actualizar, estados por etapa (atención/China/tránsito/Venezuela/completado), validación por parámetros y Ver cliente con detalle de compras/etiquetas.


CALCULADORA CBM v54: incluye tarifa base de $660/CBM, extras por tipo de mercancía y volumen, modalidad Puerta a Puerta o Retiro en Valencia y tarifa terrestre aproximada por destino.


V546: detalles de contenedor con CBM Totales para administradores y etiquetas asociadas en bloques clicables que abren los detalles de cada etiqueta.


## Web pública y tienda en preventa

Arquitectura completa en [docs/ARQUITECTURA-WEB.md](docs/ARQUITECTURA-WEB.md). La web de Criollo Cargo (zarpes, rastreo, cotizador, solicitudes y tienda) usa este mismo servidor y la misma base que el panel: `web-publica.js` (`/api/web/*`), `tienda.js` (`/api/tienda/*`) y `tarifas.js` (tarifas de referencia compartidas). Migración: `supabase/migrations/20261103000000_web_tienda.sql`.

## API de la app móvil de clientes (Caribe Cargo)

Código en `app-movil.js`. Los clientes entran con su **código de cliente** (`CCCN-G-0001`; también sirve su código anterior) y una **clave** que define el personal; su token (`typ: cliente`) solo sirve en `/api/app/*`, y el token del personal no sirve ahí.

**Rutas de la app** (con `Authorization: Bearer <token>`; cada consulta se limita al cliente de la sesión):
`POST /api/app/login` · `GET /api/app/version` · `GET /api/app/perfil` · `GET /api/app/etiquetas` · `GET /api/app/etiquetas/:id` · `GET /api/app/fotos/:id` · `GET /api/app/avisos` · `GET|PUT /api/app/preferencias` · `POST /api/app/dispositivos`

**Rutas del personal** que la alimentan (admin o la asesora del cliente):
- `PUT /api/clientes/:id/clave` — `{ clave }` (mínimo 8 caracteres) crea o cambia el acceso del cliente a la app.
- `DELETE /api/clientes/:id/clave` — quita el acceso: la sesión del teléfono deja de valer y se borran sus tokens push.

En el panel se hace desde la ficha del cliente, «Acceso a la app móvil» (genera la clave y la muestra una sola vez, con copiar y enviar por WhatsApp). `bootstrap` indica `appAccess` por cliente.

**Datos en vivo:** la app consulta `GET /api/app/version` (huella de las etiquetas, contenedores, lotes, fotos, avisos y datos del cliente) cada 15 s y recarga si cambió; el panel vuelve a pedir `/api/bootstrap` cada 20 s (`public/envivo.js`) y repinta solo si hay cambios y no hay una ventana abierta ni se está escribiendo. Es consulta periódica a propósito: en Vercel no se mantienen conexiones abiertas.
- `PUT /api/etiquetas/:id/lotes` — `{ lotes: [{ nombre, cajas, kgPorCaja, largoCm, anchoCm, altoCm }] }` reemplaza los lotes (el peso total se calcula).
- `POST /api/etiquetas/:id/fotos` — multipart con `fotos` (JPG/PNG, máx. 10 de 8 MB), `titulo`, `lugar`. Se validan por sus bytes y se guardan en `uploads/etiquetas/` (no público).
- `DELETE /api/etiquetas/:id/fotos/:fotoId`

**Avisos:** al cambiar el estado de una etiqueta (`PUT /api/etiquetas/:id`) o subir fotos se guarda un aviso para el cliente y, si tiene dispositivos registrados y la preferencia activa, se envía una notificación push por Expo (`https://exp.host/--/api/v2/push/send`). Mapa de estados: preparando sin contenedor → *En almacén*; preparando con contenedor → *Consolidado*; `transit` → *En tránsito*; `ve` → *En puerto*; facturado/entregado/cerrado → *Entregado*.

Variable opcional `APP_WHATSAPP` (número con código de país): activa el botón «Escribir a mi asesora» de la app.

Las tablas nuevas (`etiqueta_lotes`, `etiqueta_fotos`, `cliente_preferencias`, `cliente_dispositivos`, `cliente_avisos` y la columna `clientes.clave_hash`) se crean solas al arrancar, en Postgres y en SQLite.


## Facturación, comisiones e importación (panel administrativo)

Pantallas nuevas del menú **Finanzas** (`public/facturacion.js`) y su servidor (`facturacion.js`, `importador.js`, `usuarios.js`):

- **Facturación**: factura de servicios (formato *Factura_Servicios*): cliente, líneas con cajas / CBM / peso, flete marítimo (660 $/CBM por defecto), traslado terrestre y extra de despacho. Se arma desde las etiquetas del cliente que aún no están facturadas. PDF por factura, pagos (abonos) con estado pendiente / parcial / pagada y anulación. Un cliente con facturas no se puede borrar.
- **Por facturar** (Finanzas → Facturación): suma el CBM real registrado en almacén China × la tarifa LCL acordada por CBM de cada etiqueta sin factura vigente. No usa el Packing List ni el total cotizado; si falta CBM real o tarifa, la etiqueta no se contabiliza. No emite facturas ni registra abonos o comisiones. Se actualiza al entrar, al volver a la pestaña y cada 15 segundos mientras la pantalla está visible. El período usa la fecha de creación de la etiqueta, no la fecha de su última edición.
- **Comisiones LCL**: se generan al registrar CBM real recibido en almacén: **5 % × CBM real × (precio de venta por CBM − $480)**, con **$660/CBM** si la etiqueta no tiene tarifa propia. No se usa Packing List ni costo cotizado. Cada etiqueta tiene una sola comisión; las secundarias usan exclusivamente su propio volumen. Las pendientes se actualizan con volumen/tarifa y asesor; las pagadas conservan su historial y bloquean cambios de volumen/tarifa. La facturación general no genera ni duplica comisiones y anular una factura no anula la recepción. FCL conserva su flujo de importes fijos. Migraciones: `20261210000000_comisiones_recepcion.sql` y `20261211000000_comisiones_margen_lcl.sql` (PostgreSQL). Si no hay margen positivo, la comisión queda en cero. El precio de venta incluye los extras incorporados a la tarifa final; solo se recalculan pendientes. Las pagadas conservan base, monto y regla histórica.
- **Importar datos**: clientes, contenedores y etiquetas desde Excel o CSV, con mapeo automático de columnas, simulacro antes de guardar, conservación de los códigos de cliente tal cual (por ejemplo `2-W2089S`) y lista de filas con error.
- **Acceso a la app móvil** (en la ficha del cliente) y **lotes y fotos** (en la ficha de la etiqueta).
- Rutas que la web ya llamaba y no existían: `POST/PUT /api/usuarios`, `GET /api/portfolio`, `POST /api/admin/import-clients`.

Permisos: solo el administrador emite facturas, anula, registra pagos, cambia reglas, importa y paga comisiones; los asesores solo leen lo suyo.

### Cobranza, recibo de comisiones y envío por WhatsApp

- **Comisiones por asesor**: muestra generadas, pendientes y pagadas, con detalle de etiqueta, CBM y tarifa. El período LCL usa la fecha de recepción registrada; para recuperar etiquetas antiguas sin esa fecha se usa su última actualización disponible. La migración incorpora recepciones existentes sin modificar los pagos. El endpoint anterior `/api/comisiones/estimadas` se conserva como alias de las comisiones LCL pendientes reales.
- **Cobranza** (Finanzas → Cobranza): saldos por cobrar en tramos de 0-15, 16-30, 31-60 y más de 60 días **desde la fecha de la factura** (el sistema no guarda fecha de vencimiento). Lista los clientes con más atraso primero; desde cada uno se abren sus facturas, se crea un recordatorio (usa los recordatorios del sistema) o se abre WhatsApp con el mensaje de cobro. Cada asesor ve solo su cartera; el administrador ve además el resumen por asesor.
- **Recibo de comisiones** (Comisiones → «Recibo PDF»): PDF con las comisiones **ya pagadas** de un asesor en un período, con detalle por factura y espacio de firma. El asesor puede descargar el suyo.
- **Enviar por WhatsApp** (en la factura): genera un enlace temporal al PDF (válido 14 días, firmado, con límite de solicitudes) y abre WhatsApp con el mensaje armado. WhatsApp no permite adjuntar archivos desde un enlace, por eso el PDF va como enlace. Los teléfonos de Venezuela se normalizan (`0412-1234567` → `584121234567`); si el teléfono no sirve, el panel pide uno. Define `PUBLIC_URL` (por ejemplo `https://tu-dominio.com`) para que el enlace use tu dominio; sin ella usa el host desde el que el administrador abre el panel.

### Datos del cliente en la app («Mis datos»)

- El cliente ve en la app los **mismos datos que tiene el panel** (misma fila de `clientes`): código, nombre, **cédula / RIF**, teléfono, correo, empresa, estado, «cliente desde» y su asesora. Es solo lectura; para corregir algo se lo pide a su asesora, y el cambio hecho en el panel se ve en la app al abrir la pantalla.
- Hasta ahora el panel no tenía cédula: se añadió el campo **Cédula / RIF** (ficha del cliente y columna «Cédula» al importar). Se normaliza en mayúsculas y solo admite letras, números, puntos y guiones.
- No se muestran al cliente las observaciones internas ni el estado de atención (son notas del equipo). `GET /api/app/perfil` devuelve solo una lista fija de campos.
- La columna `clientes.cedula` se crea sola al arrancar el servidor (y está en `supabase/migrations/20261029000300_cliente_cedula.sql`).
- `APP_WHATSAPP` (opcional) activa el botón «Corregir un dato con mi asesora» por WhatsApp.


## Lector de packing list con IA

En la ficha de una etiqueta principal, el recuadro **«Leer packing list con IA»** recibe la foto (JPG, PNG o WEBP) o el Excel/CSV del packing list del proveedor y autocompleta cajas, CBM, tipo de mercancía, observaciones y, si lo encuentra por RIF o nombre, el cliente. En una etiqueta ya guardada también carga los lotes de la app del cliente (sin guardarlos). Nada se guarda hasta que el usuario confirma.

Código: `packing-ia.js` (`POST /api/packing-list/leer`, `GET /api/packing-list/estado`). Compara la suma de las líneas con los totales impresos y el CBM con las medidas de las cajas, y avisa cuando no cuadran.

Usa cualquier proveedor compatible con la API de OpenAI. En el `.env`:

| Proveedor | `IA_PROVEEDOR` | `IA_API_KEY` | Modelo por defecto |
|---|---|---|---|
| Google Gemini | `gemini` | clave de AI Studio | `gemini-3.6-flash`, si está saturado `gemini-3.5-flash` y luego `gemini-3.5-flash-lite` |
| OpenAI | `openai` | clave de OpenAI | `gpt-4o-mini` |
| Ollama (local, gratis) | `ollama` | — | `qwen2.5vl` (`ollama pull qwen2.5vl`) |
| DeepSeek | `deepseek` | clave de DeepSeek | `deepseek-chat` (no lee fotos: solo Excel/CSV) |

`IA_MODELO` cambia el modelo e `IA_BASE_URL` apunta a otro servidor compatible. Los PDF no se leen directo: sube una captura.


## Documentos adjuntos, asesor fijo y estadísticas por mes

- **Documentos** (`documentos.js`, `public/documentos.js`): en la ficha del cliente (cédula, RIF, registro mercantil, otro) y de la etiqueta (packing list, factura comercial, fotos de la mercancía, fotos de las cajas, otro). PDF, JPG, PNG, WEBP, Excel o Word de hasta 10 MB; el tipo se valida por los bytes. Los ven y suben el administrador y la asesora del cliente. Se guardan en el bucket privado `documentos` de Supabase Storage (o en `uploads/documentos/` sin Storage) y se borran con su cliente o etiqueta. En Supabase hay que aplicar `supabase/migrations/20261102000000_documentos.sql`.
- **Asesor del cliente**: al crear un cliente queda asignado a quien lo registra (nombre y código de asesora, sin lista desplegable). Para moverlo de cartera se usa «Reasignar cartera», que ahora también reparte los clientes registrados por el administrador.
- **Período** (`public/periodo.js`): Estadísticas, Reportes, Facturación y Comisiones tienen un selector «Global / mes». Con un mes elegido se cuenta solo lo registrado ese mes (clientes y etiquetas por fecha de registro, facturas y comisiones por fecha de la factura). `GET /api/comisiones?mes=YYYY-MM`.
- **Exportar etiquetas**: el CSV respeta la búsqueda y el filtro de estado de la pantalla e incluye cliente, asesora, mercancía, cajas, CBM, contenedor y fechas.
