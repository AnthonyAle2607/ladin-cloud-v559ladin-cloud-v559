/**
 * Etiqueta PNG con el formato del almacén de Yiwu: la imagen que la asesora le manda al cliente para que su proveedor
 * la pegue en las cajas.
 *
 *  - Área (区域): el estado de destino de la etiqueta con su número (1 Distrito Capital…; ver areas.js).
 *  - Datos fijos (responsables y teléfonos, dirección): GET /api/ajustes/etiqueta-almacen; el administrador los
 *    cambia con PUT desde el mismo modal.
 *  - Datos de la etiqueta: 客服编号 = código del asesor, 客户编号 = código del cliente, 单据编号 = número de etiqueta,
 *    箱数 = cajas, 名称 = mercancía. Cajas y mercancía se pueden ajustar antes de descargar.
 *
 * Aparece como botón «Etiqueta PNG» en el detalle de la etiqueta y al editarla.
 */
(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const FUENTE = '"Microsoft YaHei","PingFang SC","Noto Sans SC","Noto Sans CJK SC","Source Han Sans SC","SimHei","Heiti SC",Arial,sans-serif';
  const esAdmin = () => me()?.role === 'admin';
  let fijos = null;
  const LOGO = new Image();
  LOGO.src = 'img/marca/logo-horizontal.png';

  async function datosFijos(forzar = false) {
    if (!fijos || forzar) fijos = await api('/api/ajustes/etiqueta-almacen');
    return fijos;
  }

  /** Datos variables de la etiqueta, sacados de lo que ya tiene el panel. */
  function datosEtiqueta(l) {
    const cliente = db.clients.find((c) => String(c.id) === String(l.clientId)) || {};
    const asesorId = l.advisorId || cliente.advisorId;
    const asesor = db.users.find((u) => String(u.id) === String(asesorId)) || {};
    const cajas = l.parentLabelId ? l.boxesPacking : (l.boxesChina || l.boxesPacking);
    return {
      asesor: asesor.advisorCode || '',
      cliente: cliente.code || '',
      numero: l.number || '',
      cajas: cajas == null ? '' : String(cajas),
      mercancia: l.cargoType || '',
      // Área: el estado de destino de la etiqueta; si no tiene, el estado del cliente.
      estado: l.destinationState || '',
    };
  }

  /** Parte un texto en líneas que caben en `ancho` (carácter a carácter: sirve para chino y para español). */
  function lineas(ctx, texto, ancho) {
    const out = [];
    for (const parrafo of String(texto || '').split('\n')) {
      let linea = '';
      for (const ch of parrafo) {
        if (ctx.measureText(linea + ch).width > ancho && linea) { out.push(linea); linea = ch.trim() ? ch : ''; } else linea += ch;
      }
      out.push(linea);
    }
    return out;
  }

  /** Escribe `texto` dentro de la caja, achicando la letra hasta que quepa (máx. `lineasMax` líneas). */
  function textoEnCaja(ctx, texto, x, y, w, h, { tam = 44, min = 18, peso = '700', lineasMax = 3, centro = true } = {}) {
    let t = tam, ls;
    for (; t >= min; t -= 2) {
      ctx.font = `${peso} ${t}px ${FUENTE}`;
      ls = lineas(ctx, texto, w - 24);
      if (ls.length <= lineasMax && ls.length * t * 1.25 <= h - 10) break;
    }
    t = Math.max(t, min);
    ctx.font = `${peso} ${t}px ${FUENTE}`;
    ls = lineas(ctx, texto, w - 24).slice(0, lineasMax);
    const alto = ls.length * t * 1.25;
    ctx.textAlign = centro ? 'center' : 'left';
    ctx.textBaseline = 'middle';
    ls.forEach((l, i) => ctx.fillText(l, centro ? x + w / 2 : x + 12, y + (h - alto) / 2 + t * 1.25 * (i + 0.5)));
  }

  /** Dibuja la etiqueta en un canvas de 1240 × 1754 (A6 vertical a ~300 ppp, proporción de hoja). */
  function dibujar(canvas, f, v) {
    const W = 1240, H = 1754, M = 40;
    canvas.width = W; canvas.height = H;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = '#000'; ctx.strokeStyle = '#000';

    const filas = [];
    const resp = (f.responsables || []).map((r) => `${r.nombre} ${r.telefono}`.trim()).join('\n');
    filas.push({ k: '收货人\nRecibe', v: resp || '—', h: Math.max(150, 70 * Math.max(1, (f.responsables || []).length)), tam: 46, lineas: 6 });
    filas.push({ k: '地址\nDirección', v: f.direccion || '—', h: 200, tam: 40, lineas: 4 });
    filas.push({ k: '客服编号\nCód. asesor', v: v.asesor || '—', h: 150, tam: 84 });
    filas.push({ k: '客户编号\nCód. cliente', v: v.cliente || '—', h: 150, tam: 84 });
    filas.push({ k: '单据编号\nN.º shipping mark', v: v.numero || '—', h: 170, tam: 110 });
    filas.push({ k: '箱数\nCajas', v: v.cajas ? `${v.cajas} 箱` : '—', h: 150, tam: 84 });
    filas.push({ k: '名称\nMercancía', v: v.mercancia || '—', h: 170, tam: 60, lineas: 2 });
    filas.push({ k: '区域\nÁrea', v: v.area || '—', h: 150, tam: 72 });

    // Encabezado: logotipo horizontal oficial (proporción intacta); si no cargó, el nombre en texto.
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    if (LOGO.complete && LOGO.naturalWidth) {
      const ancho = 470, alto = Math.round(ancho * LOGO.naturalHeight / LOGO.naturalWidth);
      ctx.drawImage(LOGO, (W - ancho) / 2, M, ancho, alto);
    } else {
      ctx.font = `800 64px ${FUENTE}`;
      ctx.fillText('CATAY CARGO', W / 2, M + 50);
    }
    ctx.font = `600 34px ${FUENTE}`;
    // Ciudad del almacén tomada de la dirección («…江门市恩平市…» → 恩平仓库)
    const ciudad = (String(f.direccion || '').match(/([^省市县区镇]{2,4})市(?!.*市)/) || [])[1];
    ctx.fillText(`${ciudad || '中国'}仓库 · 委内瑞拉 (VE)${f.guias ? `   ·   票数 ${f.guias}` : ''}`, W / 2, M + 125);

    // Tabla
    const x0 = M, ancho = W - 2 * M, kw = 300;
    let y = M + 160;
    ctx.lineWidth = 5;
    const yTabla = y;
    for (const fila of filas) {
      ctx.lineWidth = 3;
      ctx.strokeRect(x0, y, kw, fila.h); ctx.strokeRect(x0 + kw, y, ancho - kw, fila.h);
      textoEnCaja(ctx, fila.k, x0, y, kw, fila.h, { tam: 36, peso: '700', lineasMax: 2 });
      textoEnCaja(ctx, fila.v, x0 + kw, y, ancho - kw, fila.h, { tam: fila.tam, lineasMax: fila.lineas || 1 });
      y += fila.h;
    }
    ctx.lineWidth = 6; ctx.strokeRect(x0, yTabla, ancho, y - yTabla);

    // Nota del almacén
    if (f.nota) {
      ctx.fillStyle = '#000';
      textoEnCaja(ctx, f.nota, x0, y + 16, ancho, H - y - 16 - M, { tam: 34, min: 20, peso: '500', lineasMax: 5 });
    }
  }

  const nombreArchivo = (v) => `shipping mark-${String(v.numero || 'sin-numero').replace(/[^\w.-]+/g, '_')}${v.cliente ? `-${String(v.cliente).replace(/[^\w.-]+/g, '_')}` : ''}.png`;
  const aBlob = (canvas) => new Promise((ok, mal) => canvas.toBlob((b) => (b ? ok(b) : mal(new Error('No se pudo generar la imagen'))), 'image/png'));

  async function abrir(l) {
    if (!l || l.parentLabelId) return toast('La shipping mark PNG se genera solo desde la shipping mark principal');
    let f, areas;
    try { [f, areas] = await Promise.all([datosFijos(), window.areasEtiqueta()]); } catch (e) { return toast(e.message || 'No se pudieron leer los datos del almacén'); }
    const v = datosEtiqueta(l);
    const textoArea = (estado) => { const a = areas.find((x) => x.estado === estado); return a ? `${a.numero} · ${a.estado}` : ''; };
    const falta = [!v.asesor && 'código del asesor', !v.cliente && 'código del cliente', !textoArea(v.estado) && 'estado de destino (área)'].filter(Boolean);
    openModal(`Shipping mark PNG · ${esc(v.numero)}`, `
      <p class="fx-muted" style="margin-top:0">Imagen para mandarle al cliente: su proveedor la imprime y la pega en cada caja.${falta.length ? ` <b>Falta el ${falta.join(' y el ')}</b>: complétalo en el asesor, cliente o destino del shipping mark, según corresponda.` : ''}</p>
      <div class="fx-grid">
        <div class="field"><label for="epCajas">箱数 · Cajas</label><input id="epCajas" type="number" min="0" step="1" value="${esc(v.cajas)}"></div>
        <div class="field"><label for="epMerc">名称 · Mercancía</label><input id="epMerc" maxlength="80" value="${esc(v.mercancia)}" placeholder="Ej.: 衣服 / Ropa"></div>
        <div class="field"><label for="epArea">区域 · Área (estado de destino)</label><select id="epArea"><option value="">Elegir estado…</option>${areas.map((a) => `<option value="${esc(a.estado)}" ${a.estado === v.estado ? 'selected' : ''}>${esc(a.numero)} · ${esc(a.estado)}</option>`).join('')}</select></div>
      </div>
      <div style="text-align:center;margin-top:10px"><canvas id="epLienzo" style="max-width:100%;max-height:60vh;border:1px solid #ccc;background:#fff"></canvas></div>
      ${esAdmin() ? '<div class="row" style="margin-top:8px"><button class="btn btn-secondary btn-sm" id="epFijos" type="button">Datos fijos del almacén…</button><button class="btn btn-secondary btn-sm" id="epAreas" type="button">Números de las áreas…</button></div>' : ''}`,
      `<button class="btn btn-secondary" id="modalCancel">Cerrar</button>${navigator.canShare ? '<button class="btn btn-secondary" id="epCompartir">Compartir</button>' : ''}<button class="btn btn-primary" id="epBajar">Descargar PNG</button>`);
    $('modalCancel').onclick = closeModal;
    const pintar = () => { v.cajas = $('epCajas').value.trim(); v.mercancia = $('epMerc').value.trim(); v.area = textoArea($('epArea').value); dibujar($('epLienzo'), f, v); };
    $('epCajas').oninput = pintar; $('epMerc').oninput = pintar; $('epArea').onchange = pintar;
    if (document.fonts?.ready) await document.fonts.ready;
    try { await LOGO.decode(); } catch { /* sin logo: se dibuja el nombre */ }
    pintar();
    $('epBajar').onclick = async () => {
      try {
        const url = URL.createObjectURL(await aBlob($('epLienzo')));
        const a = document.createElement('a'); a.href = url; a.download = nombreArchivo(v);
        document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 5000);
      } catch (e) { toast(e.message); }
    };
    $('epCompartir')?.addEventListener('click', async () => {
      try {
        const archivo = new File([await aBlob($('epLienzo'))], nombreArchivo(v), { type: 'image/png' });
        if (!navigator.canShare({ files: [archivo] })) return toast('Este navegador no permite compartir imágenes; usa «Descargar PNG».');
        await navigator.share({ files: [archivo], title: `Shipping mark ${v.numero}` });
      } catch (e) { if (e.name !== 'AbortError') toast(e.message); }
    });
    $('epFijos')?.addEventListener('click', () => editarFijos(l));
    $('epAreas')?.addEventListener('click', () => editarAreas(l, areas));
  }

  /** Administrador: número de cada estado (casilla 区域). Una línea por estado: «1 = Distrito Capital». */
  function editarAreas(l, areas) {
    openModal('Números de las áreas (estados de destino)', `
      <p class="fx-muted" style="margin-top:0">Una línea por estado: <b>número = estado</b>. Son los 24 estados de Venezuela; solo cambia el número.</p>
      <div class="field"><label for="eaLista">Áreas</label><textarea id="eaLista" rows="14">${esc(areas.map((a) => `${a.numero} = ${a.estado}`).join('\n'))}</textarea></div>`,
      '<button class="btn btn-secondary" id="modalCancel">Volver</button><button class="btn btn-primary" id="eaGuardar">Guardar</button>');
    $('modalCancel').onclick = () => abrir(l);
    $('eaGuardar').onclick = async () => {
      const lista = $('eaLista').value.split('\n').map((x) => x.trim()).filter(Boolean).map((x) => { const [numero, ...resto] = x.split('='); return { numero: numero.trim(), estado: resto.join('=').trim() }; });
      try {
        await api('/api/ajustes/areas', { method: 'PUT', body: JSON.stringify({ areas: lista }) });
        await window.areasEtiqueta(true);
        toast('Números de las áreas guardados');
        abrir(l);
      } catch (e) { toast(e.message); }
    };
  }

  function editarFijos(l) {
    const f = fijos || {};
    const resp = (f.responsables || []).map((r) => `${r.nombre} ${r.telefono}`.trim()).join('\n');
    openModal('Datos fijos de la shipping mark del almacén', `
      <p class="fx-muted" style="margin-top:0">Salen en todas las shipping marks PNG.</p>
      <div class="field"><label for="efResp">收货人 · Responsables (uno por línea: nombre y teléfono)</label><textarea id="efResp" rows="4">${esc(resp)}</textarea></div>
      <div class="field"><label for="efDir">地址 · Dirección del almacén</label><textarea id="efDir" rows="2" maxlength="300">${esc(f.direccion || '')}</textarea></div>
      <div class="fx-grid">
        <div class="field"><label for="efGuias">票数 · Guías</label><input id="efGuias" maxlength="10" value="${esc(f.guias || '')}"></div>
      </div>
      <div class="field"><label for="efNota">Nota al pie</label><textarea id="efNota" rows="3" maxlength="400">${esc(f.nota || '')}</textarea></div>`,
      '<button class="btn btn-secondary" id="modalCancel">Volver</button><button class="btn btn-primary" id="efGuardar">Guardar</button>');
    $('modalCancel').onclick = () => abrir(l);
    $('efGuardar').onclick = async () => {
      const responsables = $('efResp').value.split('\n').map((x) => x.trim()).filter(Boolean).map((x) => {
        const m = x.match(/^(.*?)[\s:：,，]*([+\d][\d\s-]{5,})$/);
        return m ? { nombre: m[1].trim(), telefono: m[2].replace(/\s+/g, '') } : { nombre: x, telefono: '' };
      });
      try {
        fijos = await api('/api/ajustes/etiqueta-almacen', { method: 'PUT', body: JSON.stringify({ responsables, direccion: $('efDir').value, guias: $('efGuias').value, nota: $('efNota').value }) });
        toast('Datos del almacén guardados');
        abrir(l);
      } catch (e) { toast(e.message); }
    };
  }

  function botonEn(l) {
    const pie = document.querySelector('#modal .modal-foot');
    // Solo etiquetas principales: las subetiquetas no llevan su propia etiqueta PNG.
    if (!pie || !l || l.parentLabelId || $('epAbrir')) return;
    pie.insertAdjacentHTML('afterbegin', '<button class="btn btn-secondary" id="epAbrir" type="button">Shipping mark PNG</button>');
    $('epAbrir').onclick = () => abrir(l);
  }

  // Detalle de la etiqueta
  const accionOriginal = window.handleAction;
  window.handleAction = function (action, id) {
    const r = accionOriginal.apply(this, arguments);
    if (action === 'label-view') botonEn(db.labels.find((x) => x.id === id));
    return r;
  };
  // Editar etiqueta
  const modalOriginal = window.labelModal;
  window.labelModal = function (existing = null) {
    const r = modalOriginal.apply(this, arguments);
    if (existing) botonEn(existing);
    return r;
  };

  window.EtiquetaPNG = { abrir, dibujar };
})();
