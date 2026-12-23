/**
 * Facturación, comisiones, importación de datos y acceso a la app móvil del cliente.
 * Se carga DESPUÉS de app.js y se engancha a él: añade entradas al menú, nuevas vistas y secciones en los modales de
 * cliente y de etiqueta. Usa las funciones de app.js (api, me, openModal, closeModal, toast, esc, field, selectField…).
 */
(function () {
  'use strict';

  const usd = (n) => '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const num = (v) => { const n = Number(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; };
  const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
  const hoy = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  const isAdmin = () => me()?.role === 'admin';
  const page = () => document.getElementById('page');
  const $ = (id) => document.getElementById(id);
  const aviso = (m) => toast(m);
  const fecha = (d) => (typeof fmtDate === 'function' ? fmtDate(d) : d || '—');

  const ESTADO_PAGO = { pendiente: 'Pendiente', enviada:'Enviada', parcial: 'Parcial', pagada: 'Pagada', anulada: 'Anulada' };
  const pillPago = (s) => `<span class="fx-pill ${esc(s)}">${esc(ESTADO_PAGO[s] || s)}</span>`;
  const ESTADO_COM = { pendiente: ['Pendiente', 'pendiente'], pagada: ['Pagada', 'pagada'], anulada: ['Anulada', 'anulada'] };
  const pillCom = (s) => `<span class="fx-pill ${ESTADO_COM[s]?.[1] || ''}">${esc(ESTADO_COM[s]?.[0] || s)}</span>`;

  const cargando = (titulo) => `<div class="page-head"><div><h1>${esc(titulo)}</h1><p>Cargando…</p></div></div>`;
  const fallo = (titulo, e) => `<div class="page-head"><div><h1>${esc(titulo)}</h1></div></div><div class="card section"><div class="empty">${esc(e?.message || 'No se pudo cargar')}</div></div>`;

  /** Pide un archivo con la sesión (PDF, fotos) y lo devuelve como Blob. */
  async function pedirArchivo(ruta) {
    const r = await fetch(ruta, { headers: { Authorization: `Bearer ${session.token}` }, cache: 'no-store' });
    if (!r.ok) { let m = `HTTP ${r.status}`; try { m = (await r.json()).error || m; } catch (_) {} throw new Error(m); }
    return r.blob();
  }

  async function descargarPdf(id, codigo) {
    try {
      const url = URL.createObjectURL(await pedirArchivo(`/api/facturas/${encodeURIComponent(id)}/pdf`));
      const a = document.createElement('a');
      a.href = url; a.download = `${codigo || 'factura'}.pdf`; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (e) { aviso(e.message); }
  }

  /* =====================================================================================================
     Menú y enrutado de vistas
     ===================================================================================================== */

  const VISTAS = { billing: mostrarFacturacion, collections: mostrarCobranza, commissions: mostrarComisiones, import: mostrarImportacion };

  const shellOriginal = window.shellHTML;
  window.shellHTML = function () {
    const html = shellOriginal();
    const btn = (v, t) => `<button data-view="${v}" title="${t}"><span class="nav-label">${t}</span></button>`;
    const items = [btn('billing', 'Facturación'), btn('collections', 'Cobranza'), btn('commissions', 'Comisiones'), isAdmin() ? btn('import', 'Importar datos') : ''].join('');
    return html.replace('</nav>', `<div class="nav-group"><div class="nav-divider"><span class="nav-label">Finanzas</span></div>${items}</div></nav>`);
  };

  const renderOriginal = window.renderView;
  window.renderView = function () {
    const vista = VISTAS[currentView];
    if (!vista) return renderOriginal();
    if (currentView === 'import' && !isAdmin()) { currentView = 'dashboard'; return renderOriginal(); }
    document.querySelectorAll('.nav button').forEach((b) => b.classList.toggle('active', b.dataset.view === currentView));
    if (page()) vista();
  };

  const alCambiar = (vista) => currentView === vista && page();

  /* =====================================================================================================
     Facturación
     ===================================================================================================== */

  let facturas = [];
  let filtroTexto = '';
  let filtroEstado = '';
  let filtroAsesorFac = ''; // solo el administrador: vista por asesor (código de asesor)

  function resumenEnVivo(vista, id, endpoint, filtroAsesora, describir, actualizarDetalle) {
    const enCurso = new WeakSet();
    return async () => {
      const kpi = $(id);
      if (currentView !== vista || document.hidden || !kpi || enCurso.has(kpi)) return;
      const q = new URLSearchParams();
      const asesora = filtroAsesora();
      if (isAdmin() && asesora) q.set('asesora', asesora);
      const mes = window.Periodo?.valor();
      if (mes) q.set('mes', mes);
      enCurso.add(kpi);
      const vigente = () => currentView === vista && $(id) === kpi;
      try {
        const d = await api(endpoint + (q.size ? '?' + q : ''));
        if (!vigente()) return;
        const monto = usd(d.total), detalle = describir(d);
        if (kpi.querySelector('b').textContent !== monto) kpi.querySelector('b').textContent = monto;
        if (kpi.querySelector('small').textContent !== detalle) kpi.querySelector('small').textContent = detalle;
        actualizarDetalle?.(d);
      } catch (_) {
        if (!vigente()) return;
        kpi.querySelector('b').textContent = '—';
        kpi.querySelector('small').textContent = 'No se pudo actualizar. Se reintentará.';
        actualizarDetalle?.(null);
      } finally { enCurso.delete(kpi); }
    };
  }

  const refrescarPorFacturar = resumenEnVivo('billing', 'fxPorFacturar', '/api/facturas/por-facturar',
    () => filtroAsesorFac, (d) => `${d.labels} recepción(es) con CBM real y tarifa, aún sin facturar`);
  const refrescarResumenes = () => refrescarPorFacturar();
  window.setInterval(refrescarResumenes, 15000);
  document.addEventListener('visibilitychange', refrescarResumenes);
  window.addEventListener('focus', refrescarResumenes);

  async function mostrarFacturacion() {
    page().innerHTML = cargando('Facturación');
    try { facturas = await api('/api/facturas'); } catch (e) { if (alCambiar('billing')) page().innerHTML = fallo('Facturación', e); return; }
    if (!alCambiar('billing')) return;
    const selPeriodo = window.Periodo ? Periodo.selector(facturas.map((f) => f.date)) : '';
    if (window.Periodo) facturas = facturas.filter((f) => Periodo.en(f.date)); // por mes de la factura (Global: todas)
    const asesoras = isAdmin() ? db.users.filter((u) => u.role === 'asesora') : [];
    if (filtroAsesorFac && !asesoras.some((u) => u.id === filtroAsesorFac)) filtroAsesorFac = '';
    const delAsesor = (f) => !filtroAsesorFac || f.advisorId === filtroAsesorFac;
    const vigentes = facturas.filter((f) => f.status !== 'anulada' && delAsesor(f));
    const sum = (k) => r2(vigentes.reduce((s, f) => s + f[k], 0));
    page().innerHTML = `
      <div class="page-head"><div><h1>Facturación</h1><p>${isAdmin() ? (filtroAsesorFac ? `Facturas de ${esc(userName(filtroAsesorFac))}.` : 'Facturas de servicios de flete, pagos y saldos por cliente.') : 'Facturas de tus clientes (solo lectura).'}</p>${selPeriodo}</div>
        <div class="row">${isAdmin() ? '<button class="btn btn-primary" id="fxNueva">Nueva factura</button>' : ''}</div></div>
      <div class="fx-kpis">
        <div class="fx-kpi" id="fxPorFacturar" aria-live="polite"><span>Por facturar</span><b>—</b><small>Consultando etiquetas…</small></div>
        <div class="fx-kpi"><span>Facturado</span><b>${usd(sum('total'))}</b><small>${vigentes.length} factura(s) vigentes</small></div>
        <div class="fx-kpi"><span>Cobrado</span><b>${usd(sum('paid'))}</b></div>
        <div class="fx-kpi"><span>Por cobrar</span><b>${usd(r2(sum('total') - sum('paid')))}</b></div>
      </div>
      ${isAdmin() && !filtroAsesorFac && asesoras.length ? porAsesorHtml(facturas, asesoras) : ''}
      <div class="fx-toolbar">
        ${isAdmin() ? `<select id="fxAsesor" aria-label="Asesor"><option value="">Todos los asesores</option>${asesoras.map((u) => `<option value="${esc(u.id)}" ${filtroAsesorFac === u.id ? 'selected' : ''}>${esc(u.advisorCode ? `${u.advisorCode} · ${u.name}` : u.name)}${u.active ? '' : ' (inactiva)'}</option>`).join('')}</select>` : ''}
        <input type="search" id="fxBuscar" placeholder="Buscar por código, cliente o asesor" value="${esc(filtroTexto)}" aria-label="Buscar facturas">
        <select id="fxEstado" aria-label="Estado de pago"><option value="">Todos los estados</option>${Object.entries(ESTADO_PAGO).map(([k, v]) => `<option value="${k}" ${filtroEstado === k ? 'selected' : ''}>${v}</option>`).join('')}</select>
      </div>
      <div class="card section"><div class="table-wrap fx-scroll"><table class="table"><thead><tr><th>Referencia</th><th>Fecha de comisión</th><th>Cliente</th><th>Asesor</th><th class="fx-num">Total</th><th class="fx-num">Pagado</th><th class="fx-num">Saldo</th><th>Estado</th><th></th></tr></thead><tbody id="fxFilas"></tbody></table></div></div>`;
    pintarFacturas();
    refrescarPorFacturar();
    $('fxBuscar').oninput = (e) => { filtroTexto = e.target.value; pintarFacturas(); };
    $('fxEstado').onchange = (e) => { filtroEstado = e.target.value; pintarFacturas(); };
    $('fxAsesor')?.addEventListener('change', (e) => { filtroAsesorFac = e.target.value; mostrarFacturacion(); });
    document.querySelectorAll('[data-fx-asesor]').forEach((b) => (b.onclick = () => { filtroAsesorFac = b.dataset.fxAsesor; mostrarFacturacion(); }));
    $('fxNueva')?.addEventListener('click', () => facturaModal());
  }

  function pintarFacturas() {
    const q = filtroTexto.trim().toLowerCase();
    const filas = facturas.filter((f) => (!filtroAsesorFac || f.advisorId === filtroAsesorFac) && (!filtroEstado || f.paymentStatus === filtroEstado) && (!q || [f.codigo, f.clientName, f.clientCode, f.advisorName,f.containerNumber].join(' ').toLowerCase().includes(q)));
    $('fxFilas').innerHTML = filas.length
      ? filas.map((f) => `<tr><td><span class="code-pill">${esc(f.codigo)}</span>${f.containerNumber?`<br><small>${esc(f.containerNumber)}</small>`:""}</td><td>${esc(fecha(f.date))}</td>
          <td><b>${esc(f.clientName)}</b><br><small class="fx-muted">${esc(f.clientCode)}</small></td><td>${esc(f.advisorName || '—')}${f.advisorCode ? `<br><small class="fx-muted">${esc(f.advisorCode)}</small>` : ''}</td>
          <td class="fx-num">${usd(f.total)}</td><td class="fx-num">${usd(f.paid)}</td><td class="fx-num">${f.status === 'anulada' ? '—' : usd(f.balance)}</td>
          <td>${pillPago(f.paymentStatus)}</td>
          <td><div class="fx-table-actions"><button class="btn btn-secondary btn-sm" data-fx-ver="${esc(f.id)}">Ver</button><button class="btn btn-secondary btn-sm" data-fx-pdf="${esc(f.id)}" data-cod="${esc(f.codigo)}">PDF</button></div></td></tr>`).join('')
      : `<tr><td colspan="9"><div class="empty compact">${facturas.length ? 'Ninguna factura coincide con el filtro.' : 'Todavía no hay facturas.'}</div></td></tr>`;
    document.querySelectorAll('[data-fx-ver]').forEach((b) => (b.onclick = () => facturaDetalle(b.dataset.fxVer)));
    document.querySelectorAll('[data-fx-pdf]').forEach((b) => (b.onclick = () => descargarPdf(b.dataset.fxPdf, b.dataset.cod)));
  }

  /** Resumen por asesor (administrador, sin filtro): facturas, facturado, cobrado y por cobrar del periodo. */
  function porAsesorHtml(lista, asesoras) {
    const filas = asesoras.map((u) => {
      const suyas = lista.filter((f) => f.status !== 'anulada' && f.advisorId === u.id);
      const t = r2(suyas.reduce((s, f) => s + f.total, 0)), p = r2(suyas.reduce((s, f) => s + f.paid, 0));
      return { u, n: suyas.length, t, p };
    }).filter((x) => x.n);
    if (!filas.length) return '';
    return `<div class="card section"><h3 style="margin-top:0">Por asesor</h3><div class="table-wrap fx-scroll"><table class="table"><thead><tr><th>Asesor</th><th class="fx-num">Facturas</th><th class="fx-num">Facturado</th><th class="fx-num">Cobrado</th><th class="fx-num">Por cobrar</th><th></th></tr></thead><tbody>${filas.map(({ u, n, t, p }) => `<tr><td><b>${esc(u.name)}</b>${u.advisorCode ? ` <span class="code-pill">${esc(u.advisorCode)}</span>` : ''}</td><td class="fx-num">${n}</td><td class="fx-num">${usd(t)}</td><td class="fx-num">${usd(p)}</td><td class="fx-num"><b>${usd(r2(t - p))}</b></td><td><button class="btn btn-secondary btn-sm" data-fx-asesor="${esc(u.id)}">Ver sus facturas</button></td></tr>`).join('')}</tbody></table></div></div>`;
  }

  /* ---------- Nueva factura ---------- */

  function facturaModal() {
    if (!isAdmin()) return;
    let lineas = [];
    let pendientes = [];
    const clientes = [...db.clients].sort((a, b) => String(a.name).localeCompare(String(b.name)));
    const opcionesCliente = (q = '') => {
      const t = q.trim().toLowerCase();
      const lista = clientes.filter((c) => !t || `${c.code} ${c.name} ${c.company || ''}`.toLowerCase().includes(t));
      return `<option value="">Selecciona un cliente</option>` + lista.slice(0, 300).map((c) => `<option value="${esc(c.id)}">${esc(c.code || '—')} · ${esc(c.name)}</option>`).join('');
    };

    openModal('Nueva factura de servicios', `
      <div class="fx-box"><h3>1. Cliente</h3>
        <div class="fx-grid">
          <div class="field"><label>Buscar cliente</label><input id="fxCliBuscar" type="search" placeholder="Código, nombre o empresa"></div>
          <div class="field"><label>Cliente</label><select id="fxCliente">${opcionesCliente()}</select></div>
          ${field('fxFecha', 'Fecha de facturación', hoy(), 'date')}
        </div>
      </div>
      <div class="fx-box"><h3>2. Datos del envío</h3>
        <div class="fx-grid">
          ${field('fxPedido', 'Fecha del pedido', '', 'date')}${field('fxCarga', 'Fecha de la carga', '', 'date')}${field('fxEta', 'Llegada estimada', '', 'date')}
          ${field('fxDireccion', 'Dirección / destino', '', 'text', 'maxlength="250"')}${field('fxEnvio', 'Método de envío', 'Marítimo', 'text', 'maxlength="100"')}${field('fxPago', 'Método de pago', '', 'text', 'maxlength="100"')}
          ${field('fxEntrega', 'Modo de entrega', '', 'text', 'maxlength="100"')}${field('fxDeclara', 'Forma de declarar', '', 'text', 'maxlength="100"')}${field('fxOtros', 'Otros servicios', '', 'text', 'maxlength="250"')}
        </div>
      </div>
      <div class="fx-box"><h3>3. Mercancía</h3>
        <div id="fxPendientes" class="fx-muted">Elige un cliente para ver sus recepciones listas para facturar.</div>
        <div class="fx-scroll"><table class="fx-lines"><thead><tr><th>Descripción</th><th>Cajas</th><th>CBM</th><th>Peso kg</th><th>$/CBM</th><th title="Costo total acordado con el cliente. Si lo llenas, reemplaza CBM × $/CBM.">Acordado $</th><th>Vol. terrestre</th><th>$/CBM terr.</th><th>Extra $</th><th class="fx-num">Monto</th><th></th></tr></thead><tbody id="fxLineas"></tbody></table></div>
        <div class="row" style="margin-top:8px"><button class="btn btn-secondary btn-sm" id="fxAgregar" type="button">+ Línea manual</button></div>
        <div class="fx-total"><span>Total</span><b id="fxTotal">$0.00</b></div>
      </div>
      <div class="field"><label>Observaciones</label><input id="fxNotas" maxlength="2000"></div>
      <small class="fx-muted">La comisión del asesor se calcula al emitir, con la regla vigente (sección Comisiones).</small>`,
      '<button class="btn btn-secondary" id="modalCancel">Cancelar</button><button class="btn btn-primary" id="fxEmitir">Emitir factura</button>');
    $('modalCancel').onclick = closeModal;

    // Las etiquetas traen el flete de almacén del servidor. Las líneas manuales conservan sus opciones.
    const acordado = (l) => l.agreedAmount !== '' && l.agreedAmount != null && Number.isFinite(Number(l.agreedAmount));
    const monto = (l) => r2((l.labelId ? num(l.freight) : acordado(l) ? num(l.agreedAmount) : num(l.cbm) * num(l.seaRate)) + num(l.landVolume) * num(l.landRate) + num(l.extra));
    const total = () => r2(lineas.reduce((s, l) => s + monto(l), 0));

    function pintarLineas() {
      $('fxLineas').innerHTML = lineas.map((l, i) => {
        const inp = (k, cls = '', tipo = 'number') => `<td><input class="${cls}" data-i="${i}" data-k="${k}" ${l.labelId && ['boxes', 'cbm', 'seaRate', 'agreedAmount'].includes(k) ? 'readonly' : ''} type="${tipo}" ${tipo === 'number' ? 'min="0" step="any"' : 'maxlength="250"'} value="${esc(l[k] ?? '')}"></td>`;
        return `<tr>${inp('description', 'fx-desc', 'text')}${inp('boxes')}${inp('cbm')}${inp('weight')}${inp('seaRate')}${inp('agreedAmount')}${inp('landVolume')}${inp('landRate')}${inp('extra')}<td class="fx-monto" id="fxM${i}">${usd(monto(l))}</td><td><button class="btn btn-secondary btn-sm" data-quitar="${i}" type="button" aria-label="Quitar línea">×</button></td></tr>`;
      }).join('') || '<tr><td colspan="11"><div class="empty compact">Agrega shipping marks pendientes o una línea manual.</div></td></tr>';
      $('fxTotal').textContent = usd(total());
      document.querySelectorAll('#fxLineas input').forEach((el) => (el.oninput = () => {
        lineas[+el.dataset.i][el.dataset.k] = el.value;
        const m = $(`fxM${el.dataset.i}`); if (m) m.textContent = usd(monto(lineas[+el.dataset.i]));
        $('fxTotal').textContent = usd(total());
      }));
      document.querySelectorAll('[data-quitar]').forEach((b) => (b.onclick = () => { lineas.splice(+b.dataset.quitar, 1); pintarLineas(); pintarPendientes(); }));
    }

    function pintarPendientes() {
      const usadas = new Set(lineas.map((l) => l.labelId).filter(Boolean));
      $('fxPendientes').innerHTML = pendientes.length
        ? `<div class="fx-muted">Recepciones listas para facturar (toca para agregar):</div><div class="fx-chips">${pendientes.map((p) => `<button type="button" class="fx-chip" data-add="${esc(p.labelId)}" ${usadas.has(p.labelId) ? 'disabled' : ''}>${esc(p.number)} · ${esc(p.description)} · ${p.cbm} CBM reales · ${usd(p.seaRate)}/CBM</button>`).join('')}</div>`
        : 'No hay recepciones sin facturar con CBM real y tarifa por etiqueta.';
      document.querySelectorAll('[data-add]').forEach((b) => (b.onclick = () => {
        const p = pendientes.find((x) => x.labelId === b.dataset.add);
        if (p) lineas.push({ labelId: p.labelId, description: p.description, boxes: p.boxes, cbm: p.cbm, weight: '', seaRate: p.seaRate, freight: p.freight, agreedAmount: '', landVolume: '', landRate: '', extra: '' });
        pintarLineas(); pintarPendientes();
      }));
    }

    $('fxCliBuscar').oninput = (e) => { $('fxCliente').innerHTML = opcionesCliente(e.target.value); };
    $('fxCliente').onchange = async (e) => {
      lineas = []; pendientes = []; pintarLineas();
      const c = clientes.find((x) => x.id === e.target.value);
      if (c && !$('fxDireccion').value) $('fxDireccion').value = c.state || '';
      if (!e.target.value) { $('fxPendientes').textContent = 'Elige un cliente para ver sus recepciones listas para facturar.'; return; }
      try { pendientes = await api(`/api/facturas/pendientes/${encodeURIComponent(e.target.value)}`); } catch (err) { aviso(err.message); }
      pintarPendientes();
    };
    $('fxAgregar').onclick = () => { lineas.push({ labelId: '', description: '', boxes: '', cbm: '', weight: '', seaRate: 660, agreedAmount: '', landVolume: '', landRate: '', extra: '' }); pintarLineas(); };

    $('fxEmitir').onclick = async () => {
      const clientId = $('fxCliente').value;
      if (!clientId) return aviso('Elige un cliente');
      if (!lineas.length) return aviso('Agrega al menos una línea');
      const btn = $('fxEmitir'); btn.disabled = true;
      try {
        const r = await api('/api/facturas', { method: 'POST', body: JSON.stringify({
          clientId, date: $('fxFecha').value, orderDate: $('fxPedido').value, loadDate: $('fxCarga').value, eta: $('fxEta').value,
          address: $('fxDireccion').value, shipping: $('fxEnvio').value, paymentMethod: $('fxPago').value, delivery: $('fxEntrega').value,
          declaration: $('fxDeclara').value, otherServices: $('fxOtros').value, notes: $('fxNotas').value, items: lineas,
        }) });
        closeModal();
        aviso(`Factura ${r.codigo} emitida por ${usd(r.total)}${r.commission != null ? ` · comisión ${usd(r.commission)}` : ''}`);
        if (currentView === 'billing') mostrarFacturacion(); else if(currentView === 'fcl') renderView();
      } catch (e) { aviso(e.message); btn.disabled = false; }
    };
    pintarLineas();
  }

  async function notaContenedor(id){
    if(!isAdmin()) return;
    let datos; try{datos=await api('/api/notas-cobro/contenedor/'+encodeURIComponent(id));}catch(e){return aviso(e.message);}
    openModal('Facturar contenedor '+esc(datos.number),`
      <div class="fx-box"><div><b>Salida real:</b> ${esc(fecha(datos.departure))}</div>
      ${datos.ready?'':'<p class="fx-muted">Confirma la salida real antes de emitir.</p>'}
      <div class="field"><label>Cliente</label><select id="ncCliente"><option value="">Selecciona un cliente</option>${datos.clients.map(c=>`<option value="${esc(c.clientId)}">${esc(c.code||'')} · ${esc(c.name)}</option>`).join('')}</select></div></div>
      <div id="ncDetalle"></div>`,
      '<button class="btn btn-secondary" id="modalCancel">Cerrar</button><button class="btn btn-primary" id="ncEmitir" disabled>Emitir nota</button>');
    $('modalCancel').onclick=closeModal;
    let items=[], cliente, minimo=0;
    function recalcular(){
      const cbm=items.reduce((s,i)=>s+Math.round(i.cbm*10000),0);
      const flete=r2(items.reduce((s,i)=>s+i.freight,0));
      minimo=cbm<1250?Math.max(0,r2(100-flete)):0;
      const ajuste=$('ncMinimo')?.value;
      const importe=ajuste===''||ajuste==null?minimo:num(ajuste);
      if($('ncTotal'))$('ncTotal').textContent=usd(r2(items.reduce((s,i)=>s+r2(i.freight+num(i.landVolume)*num(i.landRate)+num(i.extra)+num(i.machinery)),0)+importe));
      if($('ncMinimo'))$('ncMinimo').placeholder=String(minimo);
    }
    $('ncCliente').onchange=()=>{
      cliente=datos.clients.find(x=>x.clientId===$('ncCliente').value);
      $('ncEmitir').disabled=true;
      if(!cliente){$('ncDetalle').innerHTML='';return;}
      if(cliente.existingNote){
        $('ncDetalle').innerHTML='<p>Ya existe una nota para este cliente y contenedor. Si hay una etiqueta tardía, revisa la nota y su corrección antes de emitir otros cargos.</p><button class="btn btn-secondary" id="ncVer">Ver nota existente</button>';
        $('ncVer').onclick=()=>facturaDetalle(cliente.existingNote);return;
      }
      items=cliente.items.map(i=>({...i,landVolume:0,landRate:0}));
      const bloqueado=items.some(i=>i.facturada||i.cbm<=0||i.seaRate<=0||i.freight<=0);
      $('ncDetalle').innerHTML=`${bloqueado?'<p class="fx-muted">Hay etiquetas ya facturadas o sin recepción válida. Revisa antes de emitir una nota única.</p>':''}<div class="fx-scroll"><table class="fx-lines"><thead><tr><th>Etiqueta</th><th>CBM real</th><th>Tarifa marítima</th><th>Flete</th><th>Vol. terrestre</th><th>Tarifa terrestre</th><th>Extra USD</th><th>Maquinaria fija USD</th></tr></thead><tbody>${items.map((i,n)=>`<tr><td>${esc(i.description)}${i.facturada?' · '+esc(i.facturada):''}</td><td>${i.cbm.toFixed(4)}</td><td>${usd(i.seaRate)}</td><td>${usd(i.freight)}</td>${['landVolume','landRate'].map(k=>`<td><input data-nc-i="${n}" data-nc-k="${k}" type="number" min="0" step="any" value="0"></td>`).join('')}<td>${usd(i.extra)}</td><td>${usd(i.machinery)}</td></tr>`).join('')}</tbody></table></div>
      <div class="fx-grid">${field('ncMinimo','Ajuste excepcional del mínimo (USD; dejar en blanco para automático)','', 'number','min="0" step="0.01"')}${field('ncMotivo','Motivo obligatorio si ajustas el mínimo','','text','maxlength="1000"')}</div>
      <div class="fx-total"><span>Total nota</span><b id="ncTotal">$0.00</b></div>`;
      document.querySelectorAll('[data-nc-i]').forEach(x=>x.oninput=()=>{items[+x.dataset.ncI][x.dataset.ncK]=x.value;recalcular();});
      $('ncMinimo').oninput=recalcular;
      recalcular();
      $('ncEmitir').disabled=bloqueado||!datos.ready||!items.length;
    };
    $('ncEmitir').onclick=async()=>{
      if(!cliente||!items.length)return;
      const ajuste=$('ncMinimo').value;
      if(ajuste!==''&&(!$('ncMotivo').value.trim()||num(ajuste)<0||num(ajuste)>minimo))return aviso('Indica un ajuste válido y su motivo.');
      const boton=$('ncEmitir');boton.disabled=true;
      try{const r=await api('/api/facturas',{method:'POST',body:JSON.stringify({clientId:cliente.clientId,containerId:id,items,minimumOverride:ajuste===''?null:ajuste,minimumReason:$('ncMotivo').value})});aviso('Nota '+r.codigo+' emitida por '+usd(r.total));await facturaDetalle(r.id);}
      catch(e){aviso(e.message);boton.disabled=false;}
    };
  }

  /* ---------- Detalle de factura ---------- */

  async function facturaDetalle(id) {
    let f;
    try { f = await api(`/api/facturas/${encodeURIComponent(id)}`); } catch (e) { return aviso(e.message); }
    const admin = isAdmin();
    const puedePagar = admin && f.status !== 'anulada' && f.balance > 0.005;
    openModal(`${f.isNote?'Nota de cobro':'Factura'} ${esc(f.codigo)}`, `
      <div class="fx-box">
        <div class="fx-grid">
          <div><b>Cliente</b><br>${esc(f.clientName)} <span class="code-pill">${esc(f.clientCode)}</span></div>
          <div><b>Asesor</b><br>${esc(f.advisorName || '—')} ${f.advisorCode ? `<span class="code-pill">${esc(f.advisorCode)}</span>` : ''}</div>
          <div><b>Fecha</b><br>${esc(fecha(f.date))}</div>
          <div><b>Estado</b><br>${pillPago(f.paymentStatus)}</div>
          <div><b>Pedido / carga</b><br>${esc(fecha(f.orderDate))} / ${esc(fecha(f.loadDate))}</div>
          ${f.isNote?`<div><b>Contenedor</b><br>${esc(f.containerNumber)} · Cobro desde llegada real</div>`:`<div><b>Llegada estimada</b><br>${esc(fecha(f.eta))}</div>`}
          <div><b>Envío</b><br>${esc(f.shipping || '—')} · ${esc(f.address || '—')}</div>
          <div><b>Pago / entrega</b><br>${esc(f.paymentMethod || '—')} · ${esc(f.delivery || '—')}</div>
        </div>
        ${f.notes ? `<p class="fx-muted" style="margin:8px 0 0">${esc(f.notes)}</p>` : ''}
      </div>
      <div class="fx-scroll"><table class="table"><thead><tr><th>Descripción</th><th class="fx-num">Cajas</th><th class="fx-num">CBM</th><th class="fx-num">$/CBM</th><th class="fx-num">Terrestre</th><th class="fx-num">Extra</th>${f.isNote?'<th class="fx-num">Maquinaria</th>':''}<th class="fx-num">Monto</th></tr></thead><tbody>
        ${f.items.map((i) => `<tr><td>${esc(i.description)}</td><td class="fx-num">${i.boxes}</td><td class="fx-num">${i.cbm.toFixed(4)}</td><td class="fx-num">${i.agreedAmount != null ? `${usd(i.agreedAmount)} <small class="fx-muted">acordado</small>` : usd(i.seaRate)}</td><td class="fx-num">${i.landVolume ? `${i.landVolume} × ${usd(i.landRate)}` : '—'}</td><td class="fx-num">${i.extra ? usd(i.extra) : '—'}</td>${f.isNote?`<td class="fx-num">${i.machinery?usd(i.machinery):'—'}</td>`:''}<td class="fx-num"><b>${usd(i.amount)}</b></td></tr>`).join('')}
      </tbody></table></div>
      <div class="fx-total"><span>Total</span><b>${usd(f.total)}</b></div>
      <div class="fx-total" style="font-size:16px"><span>Pagado ${usd(f.paid)} · Saldo</span><b style="font-size:24px">${usd(f.balance)}</b></div>
      <div class="fx-box" style="margin-top:12px"><h3>Pagos</h3>
        ${f.payments.length ? f.payments.map((p) => `<div class="fx-rule-row"><span>${esc(fecha(p.date))} · <b>${usd(p.amount)}</b> ${p.method ? '· ' + esc(p.method) : ''} ${p.reference ? '· ' + esc(p.reference) : ''}</span>${admin && p.proofType ? `<button class="btn btn-secondary btn-sm" data-nc-proof="${esc(p.id)}" data-nc-type="${esc(p.proofType)}">Comprobante</button>` : ''}${admin && f.status !== 'anulada' ? `<button class="btn btn-secondary btn-sm" data-borrar-pago="${esc(p.id)}">Eliminar</button>` : ''}</div>`).join('') : '<span class="fx-muted">Sin pagos registrados.</span>'}
        ${puedePagar ? `<div class="fx-grid" style="margin-top:10px">${field('fxPMonto', 'Monto del abono', f.balance, 'number', 'min="0" step="0.01"')}${field('fxPFecha', 'Fecha', hoy(), 'date')}${field('fxPMetodo', 'Método', '', 'text', 'maxlength="100" placeholder="Binance, móvil, efectivo, transferencia…"')}${field('fxPRef', 'Referencia', '', 'text', 'maxlength="150"')}${f.isNote?'<div class="field"><label for="ncProof">Comprobante (opcional, máx. 2 MB)</label><input id="ncProof" type="file" accept="application/pdf,image/jpeg,image/png"></div>':''}</div><div class="row" style="margin-top:8px"><button class="btn btn-primary btn-sm" id="fxPagar">Registrar abono</button></div>` : ''}
      </div>`,
      `<button class="btn btn-secondary" id="modalCancel">Cerrar</button><button class="btn btn-secondary" id="fxPdf">Descargar PDF</button>${admin && f.status !== 'anulada' ? '<button class="btn btn-secondary" id="fxWsp">Enviar por WhatsApp</button><button class="btn btn-secondary" id="fxAnular">Anular</button>' : ''}${admin&&f.isNote&&!f.sentAt&&f.status!=='anulada'?'<button class="btn btn-secondary" id="ncEnviada">Marcar enviada</button>':''}`);
    $('modalCancel').onclick = closeModal;
    $('fxPdf').onclick = () => descargarPdf(f.id, f.codigo);
    $('ncEnviada')?.addEventListener('click',async()=>{try{await api('/api/notas-cobro/'+encodeURIComponent(f.id)+'/enviada',{method:'POST'});aviso('Nota marcada como enviada');facturaDetalle(f.id);if(currentView==='billing')mostrarFacturacion();}catch(e){aviso(e.message);}});
    $('fxWsp')?.addEventListener('click', async () => {
      try {
        const r = await api(`/api/facturas/${encodeURIComponent(f.id)}/enlace`, { method: 'POST' });
        abrirWhatsapp(r.phone, r.message, f.clientPhone);
      } catch (e) { aviso(e.message); }
    });
    $('fxPagar')?.addEventListener('click', async () => {
      const btn=$('fxPagar');if(btn.disabled)return;btn.disabled=true;
      try {
        const pago={amount:$('fxPMonto').value,date:$('fxPFecha').value,method:$('fxPMetodo').value,reference:$('fxPRef').value};
        const archivo=$('ncProof')?.files?.[0];let body=JSON.stringify(pago);
        if(archivo){if(archivo.size>2*1024*1024)throw new Error('El comprobante no puede superar 2 MB');body=new FormData();for(const [k,v] of Object.entries(pago))body.append(k,v);body.append('proof',archivo);}
        await api(`/api/facturas/${encodeURIComponent(f.id)}/pagos`, {method:'POST',body});
        aviso('Abono registrado');
        facturaDetalle(f.id);
        if (currentView === 'billing') mostrarFacturacion(); else if(currentView === 'fcl') renderView();
      } catch (e) { aviso(e.message);btn.disabled=false; }
    });
    document.querySelectorAll('[data-nc-proof]').forEach(b=>b.onclick=async()=>{try{const blob=await pedirArchivo(`/api/facturas/${encodeURIComponent(f.id)}/pagos/${encodeURIComponent(b.dataset.ncProof)}/comprobante`);const ext={'application/pdf':'pdf','image/jpeg':'jpg','image/png':'png'}[b.dataset.ncType]||'bin';const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download='comprobante-'+b.dataset.ncProof+'.'+ext;document.body.appendChild(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(url),5000);}catch(e){aviso(e.message);}});
    document.querySelectorAll('[data-borrar-pago]').forEach((b) => (b.onclick = async () => {
      if (!confirm('¿Eliminar este abono? El saldo de la factura se recalcula.')) return;
      try { await api(`/api/facturas/${encodeURIComponent(f.id)}/pagos/${encodeURIComponent(b.dataset.borrarPago)}`, { method: 'DELETE' }); facturaDetalle(f.id); if (currentView === 'billing') mostrarFacturacion(); else if(currentView === 'fcl') renderView(); } catch (e) { aviso(e.message); }
    }));
    $('fxAnular')?.addEventListener('click', async () => {
      if (!confirm(`¿Anular la factura ${f.codigo}? Sus shipping marks quedarán libres para volver a facturarse Las comisiones LCL por recepción en almacén se conservan.`)) return;
      try { await api(`/api/facturas/${encodeURIComponent(f.id)}/anular`, { method: 'POST' }); closeModal(); aviso('Factura anulada'); if (currentView === 'billing') mostrarFacturacion(); else if(currentView === 'fcl') renderView(); } catch (e) { aviso(e.message); }
    });
  }

  /* =====================================================================================================
     Cobranza: antigüedad de saldos
     ===================================================================================================== */

  let cobFiltroAsesor = '';
  const COLOR_TRAMO = { por_llegar: 'var(--navy, #2f5fa7)', '0-15': 'var(--green)', '16-30': 'var(--amber-d)', '31-60': 'var(--brick)', '61+': 'var(--brick)' };

  /** Mismo criterio que el servidor: 0412-1234567 / 412-1234567 → 584121234567; respeta códigos de país ya escritos. */
  function numeroWhatsapp(tel) {
    let d = String(tel || '').replace(/\D/g, '').replace(/^00/, '');
    if (!d) return null;
    if (/^0[24]\d{9}$/.test(d)) d = `58${d.slice(1)}`;
    else if (/^[24]\d{9}$/.test(d)) d = `58${d}`;
    return d.length >= 11 && d.length <= 15 ? d : null;
  }

  async function mostrarCobranza() {
    page().innerHTML = cargando('Cobranza');
    const admin = isAdmin();
    let d;
    try { d = await api(`/api/cobranza${admin && cobFiltroAsesor ? `?asesora=${encodeURIComponent(cobFiltroAsesor)}` : ''}`); } catch (e) { if (alCambiar('collections')) page().innerHTML = fallo('Cobranza', e); return; }
    if (!alCambiar('collections')) return;
    const asesoras = db.users.filter((u) => u.role === 'asesora' && u.active);

    const tramos = d.buckets.map((b) => `<div class="fx-kpi" style="border-top-color:${COLOR_TRAMO[b.id]}"><span>${esc(b.label)}</span><b style="color:${COLOR_TRAMO[b.id]}">${usd(b.balance)}</b><small>${b.invoices} factura(s)</small></div>`).join('');
    const filas = d.byClient.map((c, i) => {
      const color = c.oldestDays > 60 ? 'var(--brick)' : c.oldestDays > 30 ? 'var(--brick)' : c.oldestDays > 15 ? 'var(--amber-d)' : 'var(--green)';
      return `<tr><td><span class="code-pill">${esc(c.clientCode || '—')}</span> <b>${esc(c.clientName)}</b>${c.clientPhone ? `<br><small class="fx-muted">${esc(c.clientPhone)}</small>` : ''}</td>
        ${admin ? `<td>${esc(c.advisorName || '—')}</td>` : ''}
        <td class="fx-num">${c.invoices.length}</td><td class="fx-num" style="color:${color};font-weight:700">${c.invoices.every((f) => f.days == null) ? 'Por llegar' : `${c.oldestDays} d`}</td><td class="fx-num"><b>${usd(c.balance)}</b></td>
        <td><div class="fx-table-actions"><button class="btn btn-secondary btn-sm" data-cob-det="${i}">Facturas</button><button class="btn btn-secondary btn-sm" data-cob-rec="${i}">Recordatorio</button><button class="btn btn-secondary btn-sm" data-cob-wsp="${i}">WhatsApp</button></div></td></tr>
        <tr id="cobDet${i}" hidden><td colspan="${admin ? 6 : 5}"><div class="fx-box" style="margin:0">${c.invoices.map((f) => `<div class="fx-rule-row"><span><span class="code-pill">${esc(f.code)}</span> ${esc(fecha(f.date))} · ${f.days == null ? '<b>por llegar a Venezuela</b>' : `${f.days} día(s) desde ${f.arrivalSource === 'factura' ? 'la factura (sin fecha de llegada)' : `la llegada (${esc(fecha(f.arrival))}${f.arrivalSource === 'estimada' ? ', estimada' : ''})`}`} · total ${usd(f.total)}</span><span><b>${usd(f.balance)}</b> <button class="btn btn-secondary btn-sm" data-cob-fac="${esc(f.id)}">Ver</button></span></div>`).join('')}</div></td></tr>`;
    }).join('');

    page().innerHTML = `
      <div class="page-head"><div><h1>Cobranza</h1><p>Los días cuentan desde que la mercancía llega a Venezuela (fecha de llegada de su contenedor). Lo que aún no llega queda en «Por llegar» y no se cuenta como atraso.</p></div></div>
      <div class="fx-kpis"><div class="fx-kpi"><span>Por cobrar</span><b>${usd(d.totals.balance)}</b><small>${d.totals.invoices} factura(s) · ${d.totals.clients} cliente(s)</small></div>${tramos}</div>
      ${admin ? `<div class="fx-toolbar"><select id="cobAsesor" aria-label="Asesor"><option value="">Todos los asesores</option>${asesoras.map((u) => `<option value="${esc(u.id)}" ${cobFiltroAsesor === u.id ? 'selected' : ''}>${esc(u.advisorCode ? `${u.advisorCode} · ${u.name}` : u.name)}</option>`).join('')}</select></div>` : ''}
      ${admin && d.byAdvisor.length > 1 ? `<div class="card section"><h3 style="margin-top:0">Por asesor</h3><div class="table-wrap fx-scroll"><table class="table"><thead><tr><th>Asesor</th><th class="fx-num">Clientes con saldo</th><th class="fx-num">Mayor atraso</th><th class="fx-num">Por cobrar</th></tr></thead><tbody>${d.byAdvisor.map((a) => `<tr><td><b>${esc(a.advisorName)}</b>${a.advisorCode ? ` <span class="code-pill">${esc(a.advisorCode)}</span>` : ''}</td><td class="fx-num">${a.clients}</td><td class="fx-num">${a.oldestDays} d</td><td class="fx-num"><b>${usd(a.balance)}</b></td></tr>`).join('')}</tbody></table></div></div>` : ''}
      <div class="card section"><div class="table-wrap fx-scroll"><table class="table"><thead><tr><th>Cliente</th>${admin ? '<th>Asesor</th>' : ''}<th class="fx-num">Facturas</th><th class="fx-num">Mayor atraso</th><th class="fx-num">Saldo</th><th></th></tr></thead><tbody>
        ${filas || `<tr><td colspan="${admin ? 6 : 5}"><div class="empty compact">No hay saldos pendientes. 🎉</div></td></tr>`}</tbody></table></div></div>`;

    $('cobAsesor')?.addEventListener('change', (e) => { cobFiltroAsesor = e.target.value; mostrarCobranza(); });
    document.querySelectorAll('[data-cob-det]').forEach((b) => (b.onclick = () => { const f = $(`cobDet${b.dataset.cobDet}`); f.hidden = !f.hidden; }));
    document.querySelectorAll('[data-cob-fac]').forEach((b) => (b.onclick = () => facturaDetalle(b.dataset.cobFac)));
    document.querySelectorAll('[data-cob-rec]').forEach((b) => (b.onclick = () => {
      const c = d.byClient[+b.dataset.cobRec];
      if (typeof reminderModal !== 'function') return aviso('No se pudo abrir el recordatorio');
      reminderModal({ title: `Cobrar a ${c.clientName} (${c.clientCode})`, advisorId: c.advisorId || me()?.id, clientId: c.clientId, dueAt: new Date(Date.now() + 86400000).toISOString(), notes: `Saldo pendiente ${usd(c.balance)} en ${c.invoices.length} factura(s): ${c.invoices.map((f) => f.code).join(', ')}. Mayor atraso: ${c.oldestDays} días.`, completed: false });
    }));
    document.querySelectorAll('[data-cob-wsp]').forEach((b) => (b.onclick = () => {
      const c = d.byClient[+b.dataset.cobWsp];
      const msg = `Hola ${c.clientName}, te escribimos de Catay Cargo para recordarte que tienes un saldo pendiente de ${usd(c.balance)} (${c.invoices.map((f) => f.code).join(', ')}). ¿Podemos ayudarte con el pago?`;
      abrirWhatsapp(numeroWhatsapp(c.clientPhone), msg, c.clientPhone);
    }));
  }

  /** Abre WhatsApp con el mensaje listo; si el teléfono no sirve, pide uno. */
  function abrirWhatsapp(numero, mensaje, telefonoOriginal = '') {
    if (numero) { window.open(`https://wa.me/${numero}?text=${encodeURIComponent(mensaje)}`, '_blank', 'noopener'); return; }
    openModal('Enviar por WhatsApp', `<p class="fx-muted">${telefonoOriginal ? `El teléfono «${esc(telefonoOriginal)}» no es válido para WhatsApp.` : 'Este cliente no tiene teléfono registrado.'} Escribe uno con código de país (por ejemplo 0412 1234567 o +58 412 1234567).</p>${field('wspNum', 'Teléfono', '', 'tel')}<div class="field"><label>Mensaje</label><textarea id="wspMsg" rows="5" style="width:100%">${esc(mensaje)}</textarea></div>`,
      '<button class="btn btn-secondary" id="modalCancel">Cancelar</button><button class="btn btn-primary" id="wspAbrir">Abrir WhatsApp</button>');
    $('modalCancel').onclick = closeModal;
    $('wspAbrir').onclick = () => {
      const n = numeroWhatsapp($('wspNum').value);
      if (!n) return aviso('Ese teléfono no es válido');
      window.open(`https://wa.me/${n}?text=${encodeURIComponent($('wspMsg').value)}`, '_blank', 'noopener');
      closeModal();
    };
  }

  /* =====================================================================================================
     Comisiones
     ===================================================================================================== */

  let comFiltroAsesor = '';
  let comFiltroEstado = '';

  let cargaComisiones = 0;

  async function mostrarComisiones() {
    const carga = ++cargaComisiones;
    const vigente = () => carga === cargaComisiones && alCambiar('commissions');
    page().innerHTML = cargando('Comisiones');

    const admin = isAdmin();
    let datos, reglas = null;
    try {
      const q = new URLSearchParams();
      if (admin && comFiltroAsesor) q.set('asesora', comFiltroAsesor);
      if (comFiltroEstado) q.set('estado', comFiltroEstado);
      if (window.Periodo?.valor()) q.set('mes', Periodo.valor()); // por mes de la factura
      [datos, reglas] = await Promise.all([api(`/api/comisiones${q.toString() ? '?' + q : ''}`), admin ? api('/api/comisiones/reglas') : null]);
    } catch (e) { if (vigente()) page().innerHTML = fallo('Comisiones', e); return; }
    if (!vigente()) return;

    const t = datos.totals;
    const textoRegla = (tipo, valor, base, costoBase = null) => (tipo === 'lcl_etiqueta' ? (costoBase == null ? 'LCL · 5% del flete (histórica)' : 'LCL · 5% del margen sobre $480/m³') : tipo.startsWith('fcl_') ? ({fcl_carga:'FCL · carga: $50',fcl_nacionalizacion:'FCL · agenciamiento: $100',fcl_ambos:'FCL · carga $50 + agenciamiento $100'}[tipo]) : tipo === 'fijo_cbm' ? `${usd(valor)} por CBM`
      : tipo === 'porcentaje_tarifa_base' ? `${valor} % de una tarifa base${base ? ` de ${usd(base)}` : ''} por CBM`
      : `${valor} % ${tipo === 'porcentaje_flete' ? 'del flete marítimo' : 'del total de la factura'}`);
    const asesoras = db.users.filter((u) => u.role === 'asesora' && u.active);

    const kpis = `<div class="fx-kpis">
      <div class="fx-kpi"><span>Generadas</span><b>${usd(t.generated)}</b></div>
      <div class="fx-kpi"><span>Pendientes de pago</span><b>${usd(t.pending)}</b></div>
      <div class="fx-kpi"><span>Pagadas</span><b>${usd(t.paid)}</b></div></div>`;

    const reglaAsesor = !admin ? '<div class="fx-box"><h3>Comisión por recepción LCL</h3><p>5 % × m³ reales recibidos × (precio de venta por m³ − $480). Si la etiqueta no tiene tarifa propia se usan $660/m³. Se genera al registrar la recepción, sin esperar a la factura.</p></div>' : '';

    const porCliente = `<div class="card section"><h3 style="margin-top:0">${admin ? 'Por cliente' : 'Mis comisiones por cliente'}</h3><div class="table-wrap fx-scroll"><table class="table"><thead><tr><th>Cliente</th><th class="fx-num">Facturas</th><th class="fx-num">Facturado</th><th class="fx-num">Comisión generada</th><th class="fx-num">Pendiente</th><th class="fx-num">Pagada</th></tr></thead><tbody>
      ${datos.byClient.length ? datos.byClient.map((c) => `<tr><td><span class="code-pill">${esc(c.clientCode || '—')}</span> <b>${esc(c.clientName || 'Sin cliente')}</b></td><td class="fx-num">${c.invoices}</td><td class="fx-num">${usd(c.billed)}</td><td class="fx-num"><b>${usd(c.generated)}</b></td><td class="fx-num">${usd(c.pending)}</td><td class="fx-num">${usd(c.paid)}</td></tr>`).join('') : '<tr><td colspan="6"><div class="empty compact">Aún no hay comisiones generadas.</div></td></tr>'}
    </tbody></table></div></div>`;

    function filasPorAsesor() {
      const filas = new Map();
      const incluir = (a) => !comFiltroAsesor || a.advisorId === comFiltroAsesor;
      for (const u of asesoras) {
        const a = { advisorId: u.id, advisorName: u.name };
        if (incluir(a)) filas.set(a.advisorId, a);
      }
      for (const a of datos.byAdvisor) {
        if (incluir(a)) filas.set(a.advisorId, { ...filas.get(a.advisorId), ...a });
      }
      return [...filas.values()]
        .sort((a, b) => (b.generated || 0) - (a.generated || 0) || a.advisorName.localeCompare(b.advisorName, 'es'))
        .map((a) => `<tr><td><b>${esc(a.advisorName)}</b></td><td class="fx-num"><b>${usd(a.generated ?? 0)}</b></td><td class="fx-num">${usd(a.pending ?? 0)}</td><td class="fx-num">${usd(a.paid ?? 0)}</td><td class="fx-num">${a.paid > 0 && a.advisorId ? `<button class="btn btn-secondary btn-sm" data-recibo="${esc(a.advisorId)}" data-nombre="${esc(a.advisorName)}">Recibo PDF</button>` : ''}</td></tr>`).join('')
        || '<tr><td colspan="5"><div class="empty compact">No hay asesores con este filtro.</div></td></tr>';
    }
    const porAsesor = admin ? `<div class="card section"><h3 style="margin-top:0">Comisiones por asesor</h3>
      <p class="fx-muted">LCL genera una comisión al registrar m³ reales recibidos en almacén: 5 % × m³ × (precio de venta por m³ − $480). Si no tiene tarifa propia se usan $660/m³. Facturar no genera otra comisión.</p>
      <div class="table-wrap fx-scroll"><table class="table"><thead><tr><th>Asesor</th><th class="fx-num">Generada</th><th class="fx-num">Pendiente de pago</th><th class="fx-num">Pagada</th><th></th></tr></thead><tbody id="comFilasAsesor">${filasPorAsesor()}</tbody></table></div></div>` : '';

    const reglasHtml = admin ? (() => {
      const propias = new Map(reglas.advisors.map((r) => [r.advisorId, r]));
      return `<div class="fx-box"><h3>Reglas de comisión</h3>
        <p class="fx-muted" style="margin:0 0 8px">${reglas.global.unset ? '<span class="fx-warn"><b>Sin definir:</b> las comisiones generales históricas no tienen una regla configurada. LCL usa su 5 % fijo.</span> ' : ''}LCL: 5 % del margen sobre $480/m³ de costo. El precio de venta incluye los extras que formen parte de la tarifa final por m³. Sin ganancia, la comisión es $0. Las reglas editables solo recalculan comisiones generales históricas; FCL conserva carga $50, agenciamiento $100 y ambos $150.</p>
        <div class="fx-rule-row"><span><b>Global:</b> ${esc(textoRegla(reglas.global.type, reglas.global.value, reglas.global.baseRate))}</span><button class="btn btn-secondary btn-sm" data-regla="">Cambiar</button></div>
        ${asesoras.map((u) => { const r = propias.get(u.id); return `<div class="fx-rule-row"><span>${esc(u.name)}${u.advisorCode ? ` <span class="code-pill">${esc(u.advisorCode)}</span>` : ''}: ${r ? esc(textoRegla(r.type, r.value, r.baseRate || reglas.global.baseRate)) : '<span class="fx-muted">usa la global</span>'}</span><button class="btn btn-secondary btn-sm" data-regla="${esc(u.id)}">${r ? 'Cambiar' : 'Regla propia'}</button></div>`; }).join('')}
        <div class="row" style="margin-top:10px"><button class="btn btn-secondary btn-sm" id="comRecalcular">Recalcular pendientes generales (no LCL ni FCL)</button></div></div>`;
    })() : '';

    const porTipo = '<div class="card section"><h3>Desglose por servicio</h3><div class="table-wrap"><table class="table"><thead><tr><th>Servicio</th><th>Generada</th><th>Pendiente</th><th>Pagada</th></tr></thead><tbody>'+ (datos.byType||[]).map(t=>`<tr><td>${esc(t.label)}</td><td>${usd(t.generated)}</td><td>${usd(t.pending)}</td><td>${usd(t.paid)}</td></tr>`).join('')+'</tbody></table></div><button class="btn btn-secondary btn-sm" id="comExport">Exportar detalle por servicio</button></div>';
    const miRecibo = !admin && t.paid > 0 ? '<div class="fx-toolbar"><button class="btn btn-secondary btn-sm" id="miRecibo">Descargar mi recibo de pagos (PDF)</button></div>' : '';
    const filtros = `${miRecibo}<div class="fx-toolbar">${admin ? `<select id="comAsesor" aria-label="Asesor"><option value="">Todos los asesores</option>${asesoras.map((u) => `<option value="${esc(u.id)}" ${comFiltroAsesor === u.id ? 'selected' : ''}>${esc(u.name)}</option>`).join('')}</select>` : ''}
      <select id="comEstado" aria-label="Estado"><option value="">Todos los estados</option>${Object.entries(ESTADO_COM).map(([k, v]) => `<option value="${k}" ${comFiltroEstado === k ? 'selected' : ''}>${v[0]}</option>`).join('')}</select>
      ${admin ? '<button class="btn btn-primary btn-sm" id="comPagar">Marcar seleccionadas como pagadas</button>' : ''}</div>`;

    const detalle = `<div class="card section"><div class="table-wrap fx-scroll"><table class="table"><thead><tr>${admin ? '<th></th>' : ''}<th>Referencia</th><th>Fecha de comisión</th><th>Cliente</th>${admin ? '<th>Asesor</th>' : ''}<th class="fx-num">Base</th><th>Regla</th><th class="fx-num">Comisión</th><th>Estado</th></tr></thead><tbody>
      ${datos.items.length ? datos.items.map((c) => `<tr>${admin ? `<td>${c.status === 'pendiente' ? `<input type="checkbox" data-com="${esc(c.id)}" aria-label="Seleccionar ${esc(c.invoiceCode)}">` : ''}</td>` : ''}<td><span class="code-pill">${esc(c.invoiceCode)}</span>${c.source === 'almacen' ? `<br><small class="fx-muted">${c.cbm} m³ × ${usd(c.seaRate)}/m³</small>` : ''}${c.labelNumber && c.invoiceId ? `<br><small class="fx-muted">Etiqueta ${esc(c.labelNumber)}</small>` : ''}</td><td>${esc(fecha(c.invoiceDate))}</td><td>${esc(c.clientName)}<br><small class="fx-muted">${esc(c.clientCode)}</small></td>${admin ? `<td>${esc(c.advisorName || '—')}</td>` : ''}<td class="fx-num">${c.category === 'fcl' ? '1 operación' : c.rule === 'fijo_cbm' ? c.base + ' CBM' : usd(c.base)}</td><td><small>${esc(c.category === 'fcl' ? c.components.map(p=>p.label+': '+usd(p.amount)).join(' + ') : textoRegla(c.rule, c.rate, null, c.costBase))}</small></td><td class="fx-num"><b>${usd(c.amount)}</b></td><td>${pillCom(c.status)}${c.paidDate ? `<br><small class="fx-muted">${esc(fecha(c.paidDate))}</small>` : ''}</td></tr>`).join('') : `<tr><td colspan="${admin ? 9 : 7}"><div class="empty compact">No hay comisiones con este filtro.</div></td></tr>`}
    </tbody></table></div></div>`;

    page().innerHTML = `<div class="page-head"><div><h1>Comisiones</h1><p>${admin ? 'Comisiones por recepción en almacén de cada asesor.' : 'Las comisiones que generan tus clientes.'}</p>${window.Periodo ? Periodo.selector(datos.items.map((c) => c.invoiceDate)) : ''}</div></div>${kpis}${porAsesor}${porTipo}${reglaAsesor}${reglasHtml}${porCliente}${filtros}${detalle}`;
    $('comFilasAsesor')?.addEventListener('click', e => {
      const b=e.target.closest('[data-recibo]');
      if(b)reciboModal(b.dataset.recibo,b.dataset.nombre);
    });
    $('comExport')?.addEventListener('click',()=>{
      const safe=v=>typeof v==='string'&&/^[=+@\-\t\r]/.test(v)?"'"+v:v;
      downloadCsv('comisiones-por-servicio.csv',[['Referencia','Fecha de comisión','Cliente','Asesor','Servicio','Comisión USD','Estado'],...datos.items.flatMap(c=>(c.components?.length?c.components:[{label:c.ruleLabel,amount:c.amount}]).map(p=>[c.invoiceCode,c.invoiceDate,c.clientName,c.advisorName,p.label,p.amount,c.status].map(safe)))]);
    });
    $('miRecibo')?.addEventListener('click', () => reciboModal('', me()?.name || ''));
    $('comAsesor')?.addEventListener('change', (e) => { comFiltroAsesor = e.target.value; mostrarComisiones(); });
    $('comEstado')?.addEventListener('change', (e) => { comFiltroEstado = e.target.value; mostrarComisiones(); });
    document.querySelectorAll('[data-regla]').forEach((b) => (b.onclick = () => reglaModal(b.dataset.regla, reglas, asesoras)));
    $('comRecalcular')?.addEventListener('click', async () => {
      if (!confirm('Se volverán a calcular las comisiones PENDIENTES con las reglas actuales. Las ya pagadas y las comisiones LCL o FCL no se tocan. ¿Continuar?')) return;
      try { const r = await api('/api/comisiones/recalcular', { method: 'POST' }); aviso(`${r.recalculated} comisión(es) recalculadas`); mostrarComisiones(); } catch (e) { aviso(e.message); }
    });
    $('comPagar')?.addEventListener('click', () => {
      const ids = [...document.querySelectorAll('[data-com]:checked')].map((x) => x.dataset.com);
      if (!ids.length) return aviso('Selecciona al menos una comisión pendiente');
      openModal('Marcar comisiones como pagadas', `<p>${ids.length} comisión(es) seleccionada(s).</p>${field('comFechaPago', 'Fecha de pago', hoy(), 'date')}`, '<button class="btn btn-secondary" id="modalCancel">Cancelar</button><button class="btn btn-primary" id="comConfirmar">Confirmar pago</button>');
      $('modalCancel').onclick = closeModal;
      $('comConfirmar').onclick = async () => {
        try { const r = await api('/api/comisiones/pagar', { method: 'POST', body: JSON.stringify({ ids, date: $('comFechaPago').value }) }); closeModal(); aviso(`${r.paid} comisión(es) marcadas como pagadas`); mostrarComisiones(); } catch (e) { aviso(e.message); }
      };
    });
  }

  /** Recibo PDF de las comisiones PAGADAS de un asesor en un período (vacío = todas). */
  function reciboModal(asesoraId, nombre) {
    const d = new Date();
    const inicioMes = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
    openModal(`Recibo de comisiones · ${esc(nombre)}`, `<p class="fx-muted">Incluye solo las comisiones ya marcadas como pagadas, con su fecha de pago dentro del período. Déjalo vacío para incluir todas.</p>
      <div class="fx-grid">${field('rcDesde', 'Desde', inicioMes, 'date')}${field('rcHasta', 'Hasta', hoy(), 'date')}</div>`,
      '<button class="btn btn-secondary" id="modalCancel">Cancelar</button><button class="btn btn-primary" id="rcDescargar">Descargar PDF</button>');
    $('modalCancel').onclick = closeModal;
    $('rcDescargar').onclick = async () => {
      const q = new URLSearchParams();
      if (asesoraId) q.set('asesora', asesoraId);
      if ($('rcDesde').value) q.set('desde', $('rcDesde').value);
      if ($('rcHasta').value) q.set('hasta', $('rcHasta').value);
      try {
        const url = URL.createObjectURL(await pedirArchivo(`/api/comisiones/recibo?${q}`));
        const a = document.createElement('a');
        a.href = url; a.download = `recibo-comisiones-${hoy()}.pdf`; document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 5000);
        closeModal();
      } catch (e) { aviso(e.message); }
    };
  }

  function reglaModal(asesoraId, reglas, asesoras) {
    const global = !asesoraId;
    const actual = global ? reglas.global : reglas.advisors.find((r) => r.advisorId === asesoraId) || reglas.global;
    const nombre = global ? 'todos los asesores (regla global)' : asesoras.find((u) => u.id === asesoraId)?.name || '';
    openModal(`Regla de comisión · ${esc(nombre)}`, `
      ${selectField('rgTipo', '¿Cómo se calcula?', Object.entries(reglas.types), actual.type)}
      ${field('rgValor', 'Valor', actual.value, 'number', 'min="0" step="0.01"')}
      <div id="rgBaseCaja">${field('rgBase', 'Tarifa base por CBM (USD)', actual.baseRate ?? '', 'number', `min="0" step="0.01" placeholder="${global ? 'Ej.: 500' : 'Vacío = la de la regla global'}"`)}</div>
      <small class="fx-muted" id="rgAyuda"></small>
      <p class="fx-muted">Se aplica a las facturas que se emitan desde ahora. Para las ya emitidas y pendientes de pago, usa «Recalcular pendientes».</p>`,
      `<button class="btn btn-secondary" id="modalCancel">Cancelar</button>${!global && reglas.advisors.some((r) => r.advisorId === asesoraId) ? '<button class="btn btn-secondary" id="rgQuitar">Quitar regla propia</button>' : ''}<button class="btn btn-primary" id="rgGuardar">Guardar</button>`);
    $('modalCancel').onclick = closeModal;
    const ayuda = () => {
      const t = $('rgTipo').value;
      $('rgBaseCaja').style.display = t === 'porcentaje_tarifa_base' ? '' : 'none';
      $('rgAyuda').textContent = t === 'fijo_cbm' ? 'Valor en dólares por cada m³ (CBM).'
        : t === 'porcentaje_tarifa_base' ? 'Porcentaje (0 a 100) que se aplica a CBM × tarifa base. La tarifa base debe ser menor que la tarifa marítima que se cobra al cliente.'
        : 'Valor en porcentaje (0 a 100).';
    };
    $('rgTipo').onchange = ayuda; ayuda();
    $('rgGuardar').onclick = async () => {
      try { await api('/api/comisiones/reglas', { method: 'PUT', body: JSON.stringify({ type: $('rgTipo').value, value: $('rgValor').value, baseRate: $('rgTipo').value === 'porcentaje_tarifa_base' ? $('rgBase').value : null, advisorId: asesoraId || null }) }); closeModal(); aviso('Regla guardada'); mostrarComisiones(); } catch (e) { aviso(e.message); }
    };
    $('rgQuitar')?.addEventListener('click', async () => {
      try { await api(`/api/comisiones/reglas/${encodeURIComponent(asesoraId)}`, { method: 'DELETE' }); closeModal(); aviso('Ahora usa la regla global'); mostrarComisiones(); } catch (e) { aviso(e.message); }
    });
  }

  /* =====================================================================================================
     Importar datos (clientes, contenedores y etiquetas desde Excel o CSV)
     ===================================================================================================== */

  const imp = { tipo: 'clientes', archivo: null, analisis: null, mapeo: {}, modo: 'omitir', asesora: '', campos: null, resultado: null, simulado: false };

  async function mostrarImportacion() {
    if (!imp.campos) {
      page().innerHTML = cargando('Importar datos');
      try { imp.campos = await api('/api/importar/campos'); } catch (e) { if (alCambiar('import')) page().innerHTML = fallo('Importar datos', e); return; }
      if (!alCambiar('import')) return;
    }
    pintarImportacion();
  }

  function pintarImportacion() {
    const paso = imp.resultado && !imp.resultado.simulated ? 4 : imp.analisis ? 2 : 1;
    const campos = imp.campos[imp.tipo].fields;
    const asesoras = db.users.filter((u) => u.role === 'asesora' && u.active);
    const r = imp.resultado;

    page().innerHTML = `
      <div class="page-head"><div><h1>Importar datos</h1><p>Trae a este sistema los datos que ya tienes en Excel o CSV (códigos de cliente incluidos), sin escribirlos a mano. Nada se guarda hasta que confirmes.</p></div></div>
      <div class="fx-steps"><span class="fx-step ${paso === 1 ? 'on' : ''}">1 · Archivo</span><span class="fx-step ${paso === 2 ? 'on' : ''}">2 · Columnas y revisión</span><span class="fx-step ${paso === 4 ? 'on' : ''}">3 · Resultado</span></div>
      <div class="fx-box"><h3>1. ¿Qué vas a importar?</h3>
        <div class="fx-grid">
          <div class="field"><label>Tipo de datos</label><select id="impTipo">${Object.entries(imp.campos).map(([k, v]) => `<option value="${k}" ${imp.tipo === k ? 'selected' : ''}>${esc(v.label)}</option>`).join('')}</select></div>
          <div class="field"><label>Archivo (.xlsx, .xls o .csv, máx. 10 MB)</label><input id="impArchivo" type="file" accept=".xlsx,.xls,.csv"></div>
        </div>
        <small class="fx-muted">${imp.tipo === 'etiquetas' ? 'Importa primero los clientes y los contenedores: cada shipping mark se liga por el código del cliente y el número del contenedor.' : imp.tipo === 'clientes' ? 'El código de cliente se conserva tal como viene (por ejemplo 2-W2089S). Si una fila no lo trae, el sistema le asigna uno.' : 'El número de contenedor identifica cada fila.'}</small>
        <div class="row" style="margin-top:10px"><button class="btn btn-primary" id="impAnalizar">Analizar archivo</button></div>
      </div>
      ${imp.analisis ? `<div class="fx-box"><h3>2. Revisa las columnas</h3>
        <p class="fx-muted" style="margin:0 0 8px">Detecté ${imp.analisis.totalRows} fila(s) en la hoja «${esc(imp.analisis.sheet)}». Confirma qué columna del archivo corresponde a cada dato.</p>
        <div class="fx-grid">${campos.map((c) => `<div class="field"><label>${esc(c.label)}${c.required ? ' *' : ''}</label><select data-mapeo="${esc(c.id)}"><option value="">— no importar —</option>${imp.analisis.headers.map((h) => `<option value="${esc(h)}" ${imp.mapeo[c.id] === h ? 'selected' : ''}>${esc(h)}</option>`).join('')}</select></div>`).join('')}</div>
        <div class="fx-scroll" style="margin-top:10px"><table class="table"><thead><tr>${imp.analisis.headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${imp.analisis.preview.map((f) => `<tr>${f.map((c) => `<td>${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
        <div class="fx-grid" style="margin-top:12px">
          <div class="field"><label>Si el registro ya existe</label><select id="impModo"><option value="omitir" ${imp.modo === 'omitir' ? 'selected' : ''}>Omitirlo (no tocar lo que ya hay)</option><option value="actualizar" ${imp.modo === 'actualizar' ? 'selected' : ''}>Actualizarlo con los datos del archivo</option></select></div>
          ${imp.tipo === 'clientes' ? `<div class="field"><label>Asesor por defecto (si el código del archivo no existe)</label><select id="impAsesora"><option value="">Yo (administrador)</option>${asesoras.map((u) => `<option value="${esc(u.id)}" ${imp.asesora === u.id ? 'selected' : ''}>${esc(u.name)}${u.advisorCode ? ' · ' + esc(u.advisorCode) : ''}</option>`).join('')}</select></div>` : ''}
        </div>
        <div class="row" style="margin-top:12px"><button class="btn btn-secondary" id="impSimular">Simular (no guarda nada)</button><button class="btn btn-primary" id="impAplicar" ${r && r.simulated ? '' : 'disabled'}>Importar de verdad</button></div>
        <small class="fx-muted">Primero simula: te muestra cuántos se crearían y qué filas tienen problemas. «Importar de verdad» se activa después de simular.</small></div>` : ''}
      ${r ? resultadoHtml(r) : ''}`;

    $('impTipo').onchange = (e) => { Object.assign(imp, { tipo: e.target.value, archivo: null, analisis: null, mapeo: {}, resultado: null }); pintarImportacion(); };
    $('impArchivo').onchange = (e) => { imp.archivo = e.target.files[0] || null; imp.analisis = null; imp.resultado = null; };
    $('impAnalizar').onclick = analizarArchivo;
    document.querySelectorAll('[data-mapeo]').forEach((s) => (s.onchange = () => { if (s.value) imp.mapeo[s.dataset.mapeo] = s.value; else delete imp.mapeo[s.dataset.mapeo]; imp.resultado = null; $('impAplicar').disabled = true; }));
    $('impModo')?.addEventListener('change', (e) => { imp.modo = e.target.value; imp.resultado = null; $('impAplicar').disabled = true; });
    $('impAsesora')?.addEventListener('change', (e) => { imp.asesora = e.target.value; });
    $('impSimular')?.addEventListener('click', () => ejecutarImportacion(true));
    $('impAplicar')?.addEventListener('click', () => {
      if (!imp.resultado?.simulated) return aviso('Simula primero');
      if (confirm(`Se guardarán los datos: ${imp.resultado.created} nuevo(s) y ${imp.resultado.updated} actualizado(s). ¿Confirmas la importación?`)) ejecutarImportacion(false);
    });
  }

  function resultadoHtml(r) {
    const lista = (arr, cls) => arr.length ? `<ul class="fx-errors ${cls}">${arr.map((e) => `<li>Fila ${e.row}: ${esc(e.reason)}</li>`).join('')}</ul>` : '';
    return `<div class="fx-box"><h3>${r.simulated ? 'Simulacro (no se guardó nada)' : 'Importación terminada'}</h3>
      <div class="fx-result"><div><b>${r.created}</b>${r.simulated ? 'se crearían' : 'creados'}</div><div><b>${r.updated}</b>${r.simulated ? 'se actualizarían' : 'actualizados'}</div><div><b>${r.skipped}</b>omitidos (ya existían)</div><div><b class="${r.errorCount ? 'fx-bad' : ''}">${r.errorCount}</b>con error</div></div>
      ${r.warnings?.length ? `<p class="fx-warn"><b>Avisos (${r.warnings.length}):</b></p>${lista(r.warnings, 'fx-warn')}` : ''}
      ${r.errorCount ? `<p class="fx-bad"><b>Filas con problemas${r.errors.length < r.errorCount ? ` (se muestran ${r.errors.length})` : ''}:</b> no se importan; corrígelas en el archivo y vuelve a cargarlo.</p>${lista(r.errors, 'fx-bad')}` : '<p>Todas las filas son válidas.</p>'}
      ${!r.simulated ? '<p class="fx-muted">Los datos ya aparecen en Clientes, Shipping marks y Contenedores.</p>' : ''}</div>`;
  }

  async function analizarArchivo() {
    if (!imp.archivo) return aviso('Elige un archivo primero');
    const f = new FormData(); f.append('tipo', imp.tipo); f.append('archivo', imp.archivo);
    try {
      imp.analisis = await enviar('/api/importar/analizar', f);
      imp.mapeo = { ...imp.analisis.mapping }; imp.resultado = null;
      pintarImportacion();
    } catch (e) { aviso(e.message); }
  }

  async function ejecutarImportacion(simular) {
    const req = imp.campos[imp.tipo].fields.filter((c) => c.required && !imp.mapeo[c.id]);
    if (req.length) return aviso(`Falta indicar la columna de: ${req.map((c) => c.label).join(', ')}`);
    const f = new FormData();
    f.append('tipo', imp.tipo); f.append('archivo', imp.archivo); f.append('mapeo', JSON.stringify(imp.mapeo));
    f.append('modo', imp.modo); if (imp.asesora) f.append('asesoraDefecto', imp.asesora); if (simular) f.append('simular', '1');
    try {
      imp.resultado = await enviar('/api/importar/aplicar', f);
      if (!simular) { await loadRemote(); aviso('Importación completada'); }
      pintarImportacion();
      window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
    } catch (e) { aviso(e.message); }
  }

  /** Reduce una foto a 1600 px y JPEG al 82 %: en Vercel el cuerpo de una solicitud no puede pasar de 4.5 MB y las fotos del teléfono pesan más. */
  async function comprimirImagen(file) {
    if (!/^image\/(jpeg|png)$/.test(file.type) || file.size < 700 * 1024) return file;
    try {
      const bmp = await createImageBitmap(file);
      const escala = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const lienzo = document.createElement('canvas');
      lienzo.width = Math.round(bmp.width * escala); lienzo.height = Math.round(bmp.height * escala);
      lienzo.getContext('2d').drawImage(bmp, 0, 0, lienzo.width, lienzo.height);
      const blob = await new Promise((r) => lienzo.toBlob(r, 'image/jpeg', 0.82));
      if (!blob || blob.size >= file.size) return file;
      return new File([blob], `${file.name.replace(/\.\w+$/, '')}.jpg`, { type: 'image/jpeg' });
    } catch (_) { return file; }
  }

  /** POST multipart con la sesión (api() fija Content-Type JSON, que rompe los formularios con archivo). */
  async function enviar(ruta, formData) {
    const r = await fetch(ruta, { method: 'POST', headers: { Authorization: `Bearer ${session.token}` }, body: formData });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
    return j;
  }

  /* =====================================================================================================
     Cliente: acceso a la app móvil
     ===================================================================================================== */

  const clientModalOriginal = window.clientModal;
  // Sin letras que se confunden (0/O, 1/l/I) para que el cliente la escriba sin errores.
  const ALFABETO = 'ABCDEFGHJKMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  const claveNueva = () => Array.from(crypto.getRandomValues(new Uint32Array(10)), (n) => ALFABETO[n % ALFABETO.length]).join('');

  window.clientModal = function (existing = null) {
    clientModalOriginal(existing);
    // La asesora del cliente también puede darle acceso (el servidor lo permite solo para sus clientes).
    if (!existing || !(isAdmin() || existing.advisorId === me()?.id)) return;
    const cuerpo = document.querySelector('#modal .modal-body');
    if (!cuerpo) return;
    cuerpo.insertAdjacentHTML('beforeend', '<div class="fx-box" id="fxAcceso" style="margin-top:14px"></div>');
    let activo = !!existing.appAccess;
    const pintar = (claveMostrada = '') => {
      const caja = $('fxAcceso');
      if (!caja) return;
      const tel = String(existing.phone || '').replace(/D/g, '');
      const mensaje = `Hola ${existing.name}, ya puedes seguir tu carga en la app de Catay Cargo.
Código de cliente: ${existing.code}
Clave: ${claveMostrada}`;
      caja.innerHTML = `<h3>Acceso a la app móvil</h3>
        <p style="margin:0 0 8px">${activo ? '<span class="fx-pill pagada">Con acceso</span>' : '<span class="fx-pill pendiente">Sin acceso</span>'}
          <span class="fx-muted">El cliente entra con su código <b>${esc(existing.code || '—')}</b> y una clave. Ve las mismas shipping marks, fotos y datos del panel, y se actualizan solas.</span></p>
        ${claveMostrada ? `<div class="fx-box" style="margin:8px 0"><b>Clave nueva:</b> <code id="fxClaveVista" style="font-size:16px">${esc(claveMostrada)}</code>
          <p class="fx-muted" style="margin:6px 0">Entrégasela ahora al cliente: no se vuelve a mostrar.</p>
          <div class="row"><button class="btn btn-secondary btn-sm" id="fxClaveCopiar" type="button">Copiar código y clave</button>
          ${tel ? `<a class="btn btn-secondary btn-sm" target="_blank" rel="noopener" href="https://wa.me/${esc(tel)}?text=${encodeURIComponent(mensaje)}">Enviar por WhatsApp</a>` : ''}</div></div>` : ''}
        <div class="fx-grid">${field('fxAppClave', 'Clave propia (opcional, mínimo 8)', '', 'password', 'autocomplete="new-password" minlength="8"')}</div>
        <div class="row" style="margin-top:8px">
          <button class="btn btn-primary btn-sm" id="fxAppGenerar" type="button">${activo ? 'Generar clave nueva' : 'Dar acceso (generar clave)'}</button>
          <button class="btn btn-secondary btn-sm" id="fxAppGuardar" type="button">Usar la clave escrita</button>
          ${activo ? '<button class="btn btn-secondary btn-sm" id="fxAppQuitar" type="button">Quitar acceso</button>' : ''}
        </div>
        ${activo ? '<p class="fx-muted" style="margin:6px 0 0">Al cambiar la clave o quitar el acceso, la sesión abierta en el teléfono se cierra.</p>' : ''}`;
      const definir = async (clave) => {
        if (clave.length < 8) return aviso('La clave debe tener al menos 8 caracteres');
        try {
          await api(`/api/clientes/${encodeURIComponent(existing.id)}/clave`, { method: 'PUT', body: JSON.stringify({ clave }) });
          activo = existing.appAccess = true;
          const c = db.clients.find((x) => x.id === existing.id); if (c) c.appAccess = true;
          aviso('Acceso a la app activado'); pintar(clave);
        } catch (e) { aviso(e.message); }
      };
      $('fxAppGenerar').onclick = () => definir(claveNueva());
      $('fxAppGuardar').onclick = () => definir($('fxAppClave').value);
      if ($('fxClaveCopiar')) $('fxClaveCopiar').onclick = () => navigator.clipboard.writeText(`Código: ${existing.code}
Clave: ${claveMostrada}`).then(() => aviso('Copiado'), () => aviso('No se pudo copiar: selecciónala a mano'));
      if ($('fxAppQuitar')) $('fxAppQuitar').onclick = async () => {
        if (!confirm(`¿Quitar el acceso a la app de ${existing.name}? Su sesión en el teléfono se cerrará.`)) return;
        try {
          await api(`/api/clientes/${encodeURIComponent(existing.id)}/clave`, { method: 'DELETE' });
          activo = existing.appAccess = false;
          const c = db.clients.find((x) => x.id === existing.id); if (c) c.appAccess = false;
          aviso('Acceso quitado'); pintar();
        } catch (e) { aviso(e.message); }
      };
    };
    pintar();
  };

  /* =====================================================================================================
     Etiqueta: lotes y fotos para la app del cliente
     ===================================================================================================== */

  const labelModalOriginal = window.labelModal;
  window.labelModal = function (existing = null, presetClientId = '', presetParentId = '') {
    labelModalOriginal(existing, presetClientId, presetParentId);
    const cuerpo = document.querySelector('#modal .modal-body');
    if (!cuerpo) return;
    ponerAsesoraEtiqueta(cuerpo, existing);
    ponerNumeroYCosto(cuerpo, existing, presetParentId);
    if (!existing || !isAdmin()) return;
    cuerpo.insertAdjacentHTML('beforeend', '<div class="fx-box" id="fxApp" style="margin-top:14px"><h3>Lotes y fotos (app del cliente)</h3><span class="fx-muted">Cargando…</span></div>');
    cargarAppEtiqueta(existing);
  };

  /**
   * Asesora de la etiqueta: la guarda el servidor al crearla (la del cliente en ese momento) y no cambia al reasignar
   * la cartera, para que etiquetas, estadísticas y comisiones sigan siendo de quien las trabajó.
   */
  function ponerAsesoraEtiqueta(cuerpo, etq) {
    const cliente = etq ? db.clients.find((c) => sameRefId(c.id, etq.clientId)) : null;
    const asesora = db.users.find((u) => sameRefId(u.id, etq?.advisorId || cliente?.advisorId));
    const texto = etq
      ? `<b>Asesora de la shipping mark:</b> ${esc(asesora?.name || 'Sin asignar')}${asesora?.advisorCode ? ` <span class="code-pill">${esc(asesora.advisorCode)}</span>` : ''}${etq.advisorId && cliente && !sameRefId(etq.advisorId, cliente.advisorId) ? ` <span class="fx-muted">· el cliente hoy está con ${esc(userName(cliente.advisorId))}</span>` : ''}`
      : '<span class="fx-muted">La shipping mark queda a nombre de la asesora del cliente (con su código), aunque después se reasigne la cartera.</span>';
    const html = `<p id="fxAsesoraEtq" style="margin:0 0 10px;font-size:14px">${texto}</p>`;
    const intro = cuerpo.querySelector('.modal-intro');
    if (intro) intro.insertAdjacentHTML('afterend', html); else cuerpo.insertAdjacentHTML('afterbegin', html);
  }

  /**
   * Número y costo de la etiqueta:
   *  - El número de una etiqueta nueva es correlativo (00001, 00002…) y no se escribe a mano. Al abrir el formulario se
   *    reserva el siguiente para quien lo abrió durante 5 minutos (nadie más lo recibe). Si no guarda a tiempo, la reserva
   *    vence y al guardar se le asigna el siguiente libre. La subetiqueta toma el número de la principal (00001-1…).
   *  - «Costo acordado con el cliente»: el total en USD que la asesora le dio al cliente. Llena la factura y la comisión.
   */
  const reservaEtq = { timer: null, activa: false };
  function soltarReserva() {
    clearInterval(reservaEtq.timer);
    reservaEtq.timer = null;
    if (!reservaEtq.activa) return;
    reservaEtq.activa = false;
    api('/api/etiquetas/reservar-numero', { method: 'DELETE' }).catch(() => {});
  }
  const cerrarOriginal = window.closeModal;
  window.closeModal = function () { soltarReserva(); return cerrarOriginal.apply(this, arguments); };

  async function reservarNumero() {
    const numero = $('mNumber'), aviso = $('fxReservaEtq');
    if (!numero || !aviso) return;
    clearInterval(reservaEtq.timer);
    aviso.innerHTML = 'Reservando el número…';
    let r;
    try { r = await api('/api/etiquetas/reservar-numero', { method: 'POST' }); } catch (e) {
      if ($('mNumber') !== numero) return;
      numero.value = '';
      aviso.innerHTML = `<span class="fx-muted">No se pudo reservar (${esc(e.message)}): el número se asigna al guardar.</span>`;
      return;
    }
    if ($('mNumber') !== numero) { api('/api/etiquetas/reservar-numero', { method: 'DELETE' }).catch(() => {}); return; }
    reservaEtq.activa = true;
    numero.value = r.number;
    const vence = Date.now() + r.seconds * 1000;
    const pintar = () => {
      if ($('mNumber') !== numero) { soltarReserva(); return; }
      const resta = Math.max(0, Math.round((vence - Date.now()) / 1000));
      if (resta > 0) {
        aviso.innerHTML = `Número <b>${esc(r.number)}</b> reservado para ti · ${Math.floor(resta / 60)}:${String(resta % 60).padStart(2, '0')}`;
        return;
      }
      clearInterval(reservaEtq.timer);
      reservaEtq.activa = false;
      numero.value = '';
      aviso.innerHTML = '<span class="fx-warn">La reserva venció: al guardar se asigna el siguiente número libre.</span> <button type="button" class="btn btn-secondary btn-sm" id="fxReservarOtra">Reservar otra vez</button>';
      $('fxReservarOtra').onclick = reservarNumero;
    };
    pintar();
    reservaEtq.timer = setInterval(pintar, 1000);
  }

  function ponerNumeroYCosto(cuerpo, etq, padreId) {
    const numero = $('mNumber');
    if (numero && !etq) {
      numero.value = '';
      numero.readOnly = true;
      numero.placeholder = 'Se asigna solo al guardar';
      numero.title = 'El número es correlativo: lo pone el sistema.';
      if (!padreId) {
        numero.insertAdjacentHTML('afterend', '<small class="fx-muted" id="fxReservaEtq" style="display:block;margin-top:4px"></small>');
        reservarNumero();
      }
    }
    const html = `<div class="fx-box" id="fxCostoEtq" style="margin:0 0 12px"><div class="fx-grid">${field('mSeaRateLcl', 'Precio de flete LCL (USD por m³)', etq?.seaRateLcl ?? '', 'number', 'min="0.01" max="9999999.99" step="0.01" placeholder="Ej.: 660"')}
        ${isAdmin()?field('mDispatchExtra','Extra de despacho · cargo fijo USD',etq?.dispatchExtraUsd??0,'number','min="0" max="9999999.99" step="0.01"')+field('mMachinery','Maquinaria · cargo fijo USD',etq?.machineryUsd??0,'number','min="0" max="9999999.99" step="0.01"'):''}
        ${field('mClientCost', 'Total cotizado (USD, solo referencia)', etq?.clientCost ?? '', 'number', 'min="0" step="0.01" placeholder="Ej.: 1240"')}
        <div class="field"><label for="mArea">Destino del shipping mark</label><select id="mArea"><option value="">Selecciona el estado de destino</option></select></div></div>
      <small class="fx-muted">La comisión LCL es el 5 % de los m³ recibidos × (precio de venta − $480). Para emitir la nota debes registrar la tarifa. Solo se factura el CBM real recibido a esta tarifa. Los cargos fijos se suman una vez por shipping mark y no forman parte del cálculo de comisión. Si una tarifa anterior ya incluía extras, revísala antes de agregar un cargo fijo.</small></div>`;
    const asesora = $('fxAsesoraEtq');
    if (asesora) asesora.insertAdjacentHTML('afterend', html);
    else (cuerpo.querySelector('.modal-intro') || cuerpo).insertAdjacentHTML(cuerpo.querySelector('.modal-intro') ? 'afterend' : 'afterbegin', html);
    llenarAreas($('mArea'), etq?.destinationState || '');
  }

  /** Áreas de la etiqueta: los 24 estados de Venezuela con su número (1 Distrito Capital…). Se piden una sola vez. */
  let areasPromesa = null;
  window.areasEtiqueta = (forzar = false) => {
    if (!areasPromesa || forzar) areasPromesa = api('/api/ajustes/areas').catch((e) => { areasPromesa = null; throw e; });
    return areasPromesa;
  };
  async function llenarAreas(select, actual) {
    if (!select) return;
    let areas;
    try { areas = await window.areasEtiqueta(); } catch { return; }
    select.insertAdjacentHTML('beforeend', areas.map((a) => `<option value="${esc(a.estado)}" ${a.estado === actual ? 'selected' : ''}>${esc(a.numero)} · ${esc(a.estado)}</option>`).join(''));
  }

  async function cargarAppEtiqueta(etq) {
    const caja = $('fxApp');
    let d;
    try { d = await api(`/api/etiquetas/${encodeURIComponent(etq.id)}/app`); } catch (e) { if (caja) caja.innerHTML = `<h3>Lotes y fotos (app del cliente)</h3><span class="fx-bad">${esc(e.message)}</span>`; return; }
    if (!$('fxApp')) return;
    const lotes = d.lots.map((l) => ({ ...l }));
    // El lector de packing list deja aquí sus lotes (sin guardar: se confirman con «Guardar lotes»).
    $('fxApp')._ponerLotes = (nuevos) => { lotes.splice(0, lotes.length, ...nuevos); pintar(); };
    const nuevaFila = () => ({ name: `Lote ${String.fromCharCode(65 + lotes.length)}`, boxes: '', kgPerBox: '', lengthCm: '', widthCm: '', heightCm: '' });
    const pintar = () => {
      const pesoTotal = r2(lotes.reduce((s, l) => s + num(l.boxes) * num(l.kgPerBox), 0));
      $('fxApp').innerHTML = `<h3>Lotes y fotos (app del cliente)</h3>
        <p class="fx-muted" style="margin:0 0 8px">${d.clientHasAccess ? 'El cliente ya tiene acceso a la app.' : '<span class="fx-warn">El cliente aún no tiene clave de la app (se define en su ficha).</span>'} Lo que cargues aquí lo ve en el detalle de su shipping mark.</p>
        <div class="fx-scroll"><table class="fx-lines"><thead><tr><th>Lote</th><th>Cajas</th><th>kg por caja</th><th>Largo cm</th><th>Ancho cm</th><th>Alto cm</th><th></th></tr></thead><tbody>
          ${lotes.map((l, i) => `<tr>${[['name', 'text', 'fx-desc'], ['boxes', 'number', ''], ['kgPerBox', 'number', ''], ['lengthCm', 'number', ''], ['widthCm', 'number', ''], ['heightCm', 'number', '']].map(([k, t, c]) => `<td><input class="${c}" data-lote="${i}" data-k="${k}" type="${t}" ${t === 'number' ? 'min="0" step="any"' : 'maxlength="80"'} value="${esc(l[k] ?? '')}"></td>`).join('')}<td><button class="btn btn-secondary btn-sm" data-quitar-lote="${i}" type="button" aria-label="Quitar lote">×</button></td></tr>`).join('') || '<tr><td colspan="7"><span class="fx-muted">Sin lotes.</span></td></tr>'}
        </tbody></table></div>
        <div class="row" style="margin-top:8px"><button class="btn btn-secondary btn-sm" id="fxLoteMas" type="button">+ Lote</button><button class="btn btn-primary btn-sm" id="fxLoteGuardar" type="button">Guardar lotes</button><span class="fx-muted">Peso total: <b>${pesoTotal} kg</b></span></div>
        <h3 style="margin-top:14px">Fotos</h3>
        <div class="fx-photos" id="fxFotos">${d.photos.map((f) => `<div class="fx-photo" data-foto="${esc(f.id)}"><button type="button" data-borrar-foto="${esc(f.id)}" aria-label="Eliminar foto">×</button><small>${esc(f.title || f.place || 'Foto')}</small></div>`).join('') || '<span class="fx-muted">Sin fotos.</span>'}</div>
        <div class="fx-grid">${field('fxFotoTitulo', 'Título', '', 'text', 'maxlength="120" placeholder="Cajas en almacén"')}${field('fxFotoLugar', 'Lugar', 'Yiwu', 'text', 'maxlength="120"')}<div class="field"><label>Fotos (JPG o PNG)</label><input id="fxFotoArchivos" type="file" accept="image/jpeg,image/png" multiple></div></div>
        <div class="row" style="margin-top:8px"><button class="btn btn-secondary btn-sm" id="fxFotoSubir" type="button">Subir fotos</button></div>`;
      document.querySelectorAll('#fxApp [data-lote]').forEach((el) => (el.oninput = () => { lotes[+el.dataset.lote][el.dataset.k] = el.value; }));
      document.querySelectorAll('#fxApp [data-quitar-lote]').forEach((b) => (b.onclick = () => { lotes.splice(+b.dataset.quitarLote, 1); pintar(); }));
      $('fxLoteMas').onclick = () => { lotes.push(nuevaFila()); pintar(); };
      $('fxLoteGuardar').onclick = async () => {
        try {
          const r = await api(`/api/etiquetas/${encodeURIComponent(etq.id)}/lotes`, { method: 'PUT', body: JSON.stringify({ lotes: lotes.map((l) => ({ nombre: l.name, cajas: l.boxes, kgPorCaja: l.kgPerBox, largoCm: l.lengthCm, anchoCm: l.widthCm, altoCm: l.heightCm })) }) });
          aviso(`${r.lotes} lote(s) guardados`); pintar();
        } catch (e) { aviso(e.message); }
      };
      $('fxFotoSubir').onclick = async () => {
        const files = $('fxFotoArchivos').files;
        if (!files.length) return aviso('Elige al menos una foto');
        const f = new FormData(); f.append('titulo', $('fxFotoTitulo').value); f.append('lugar', $('fxFotoLugar').value);
        let total = 0;
        for (const x of files) { const c = await comprimirImagen(x); total += c.size; f.append('fotos', c); }
        if (total > 4 * 1024 * 1024) return aviso('Las fotos pesan demasiado juntas (máximo 4 MB por envío). Sube menos fotos a la vez.');
        try { const r = await enviar(`/api/etiquetas/${encodeURIComponent(etq.id)}/fotos`, f); aviso(`${r.guardadas} foto(s) subidas; el cliente recibe el aviso si lo activó`); cargarAppEtiqueta(etq); } catch (e) { aviso(e.message); }
      };
      document.querySelectorAll('#fxApp [data-borrar-foto]').forEach((b) => (b.onclick = async () => {
        if (!confirm('¿Eliminar esta foto?')) return;
        try { await api(`/api/etiquetas/${encodeURIComponent(etq.id)}/fotos/${encodeURIComponent(b.dataset.borrarFoto)}`, { method: 'DELETE' }); cargarAppEtiqueta(etq); } catch (e) { aviso(e.message); }
      }));
      // Miniaturas: las fotos son privadas, se piden con la sesión.
      d.photos.forEach(async (f) => {
        try {
          const url = URL.createObjectURL(await pedirArchivo(`/api/etiquetas/${encodeURIComponent(etq.id)}/fotos/${encodeURIComponent(f.id)}/archivo`));
          const caja2 = document.querySelector(`#fxApp [data-foto="${CSS.escape(f.id)}"]`);
          if (caja2) { const img = new Image(); img.alt = f.title || 'Foto'; img.src = url; caja2.prepend(img); }
        } catch (_) { /* sin miniatura */ }
      });
    };
    pintar();
  }
  window.Facturacion = { ver: facturaDetalle, pdf: descargarPdf, contenedor: notaContenedor };
})();
