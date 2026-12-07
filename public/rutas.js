/* Rutas de entrega: consume exclusivamente /api/rutas, con permisos también en servidor. */
(function () {
 'use strict';
 const $ = id => document.getElementById(id);
 const manager = () => ['admin','operaciones'].includes(me()?.role);
 const allowed = () => ['admin','operaciones','almacen'].includes(me()?.role);
 const warehouse = () => me()?.role === 'almacen';
 const names = { pendiente:'Pendiente',cargada:'Cargada',retirada:'Retirada',en_camino:'En camino',no_llego:'No llegó',extraviada:'Extraviada',novedad:'Con novedad / daño',entregada:'Entregada',desasignada:'Desasignada' };
 const next = { pendiente:['cargada','no_llego','extraviada','novedad'],cargada:['retirada','en_camino','no_llego','extraviada','novedad'],retirada:['en_camino','entregada','no_llego','extraviada','novedad'],en_camino:['entregada','no_llego','extraviada','novedad'],no_llego:['cargada','en_camino','entregada','extraviada','novedad'],extraviada:['cargada','en_camino','entregada','novedad'],novedad:['cargada','retirada','en_camino','entregada','no_llego','extraviada'] };
 let config = { almacenes:[],plantillas:[],usuarios:[] }, routes = [], candidates = [], detail = null;
 let routeId = null, month = '', state = '', city = '', selected = new Set(), epoch = 0;
 const num = n => Number(n || 0).toLocaleString('es-VE',{maximumFractionDigits:3});
 const date = v => v ? new Date(v).toLocaleString('es-VE',{timeZone:'America/Caracas',dateStyle:'short',timeStyle:'short'}) : 'Sin fecha';
 const localInput = v => v ? new Date(new Date(v).getTime()-4*3600000).toISOString().slice(0,16) : '';
 const instant = v => { if (!v) throw new Error('Completa la fecha y hora'); return v+':00-04:00'; };
 const options = (rows, value, label, current='') => rows.map(r=>`<option value="${esc(r[value])}" ${String(r[value])===String(current)?'selected':''}>${esc(r[label])}</option>`).join('');
 const pill = s => `<span class="rt-pill ${s==='entregada'?'good':['no_llego','extraviada','novedad'].includes(s)?'bad':''}">${esc(names[s]||s)}</span>`;
 const routeName = id => routes.find(r=>Number(r.id)===Number(id))?.nombre || 'Ruta';
 const send = (url, body, method='POST') => api('/api/rutas'+url,{method,body:JSON.stringify(body)});
 const shell = window.shellHTML;
 window.shellHTML = function () {
  const html = shell(); if (!allowed()) return html;
  const nav = '<div class="nav-group"><div class="nav-divider"><span class="nav-label">Operaciones</span></div><button data-view="routes" title="Rutas de entrega"><span class="nav-label">Rutas de entrega</span></button></div>';
  if (me()?.role==='admin') return html.replace('</nav>',nav+'</nav>');
  return html.replace(/<nav class="nav">[\s\S]*?<\/nav>/,`<nav class="nav">${nav}</nav>`)
   .replace(/<header class="topbar">[\s\S]*?<\/header>/,'<header class="topbar"><b>Catay Cargo · Operaciones</b></header>')
   .replace(/<span class="nav-label">Asesora<\/span>/,`<span class="nav-label">${warehouse()?'Almacén':'Operaciones'}</span>`);
 };
 const render = window.renderView;
 window.renderView = function () {
  if (me()?.role==='almacen'||me()?.role==='operaciones'&&currentView!=='fcl') currentView='routes';
  if (currentView!=='routes') { epoch++; return render(); }
  if (!allowed()) { currentView='dashboard'; return render(); }
  document.querySelectorAll('.nav [data-view]').forEach(b=>b.classList.toggle('active',b.dataset.view==='routes'));
  load();
 };
 async function load() {
  const token=++epoch, userId=me()?.id;
  if ($('page')&&!$('rtRoot')) $('page').innerHTML='<div class="rt-empty">Cargando rutas de entrega…</div>';
  try {
   const [cfg,rs,cs]=await Promise.all([api('/api/rutas/config'),api('/api/rutas'),manager()?api('/api/rutas/candidatos'+(month?'?eta='+encodeURIComponent(month):'')):Promise.resolve([])]);
   if (token!==epoch || currentView!=='routes' || userId!==me()?.id) return;
   config=cfg;routes=rs;candidates=cs;
   selected=new Set([...selected].filter(id=>cs.some(c=>Number(c.id)===id)));
   if (!rs.some(r=>Number(r.id)===Number(routeId))) routeId=rs[0]?.id||null;
   const d=routeId?await api('/api/rutas/'+routeId):null;
   if(token!==epoch||currentView!=='routes'||userId!==me()?.id)return;
   detail=d;paint();
  } catch(e) { if(token===epoch&&currentView==='routes'&&$('page')) $('page').innerHTML=`<div class="rt-error">${esc(e.message)}<p><button class="btn btn-secondary" id="rtRetry">Reintentar</button></p></div>`; $('rtRetry')?.addEventListener('click',load); }
 }
 function filtered() {return candidates.filter(c=>(!state||c.estado===state)&&(!city||String(c.ciudad||'').toLocaleLowerCase('es').includes(city.toLocaleLowerCase('es'))));}
 function summary(rows) {
  const groups=new Map();for(const r of rows){const key=(r.estado||'Sin estado')+' · '+(r.ciudad||'Sin ciudad');const g=groups.get(key)||{n:0,prev:0,real:0};g.n++;g.prev+=Number(r.cbm_previsto||0);g.real+=Number(r.cbm_confirmado||0);groups.set(key,g);}
  return `<div class="rt-summary">${[...groups].map(([k,g])=>`<span><b>${esc(k)}</b><br>${g.n} envíos · ${num(g.prev)} m³ previstos · ${num(g.real)} m³ confirmados</span>`).join('')}</div>`;
 }
 function planner() {
  const rows=filtered();
  const locked=detail?.items.some(i=>!['pendiente','desasignada'].includes(i.estado));
  return `<section class="rt-panel" style="margin-top:20px"><h2>Planificar shipping marks</h2><p class="rt-note">Filtra por ETA del contenedor. Los envíos con secundarios se muestran por separado para no sumar dos veces el volumen. Completa ciudad y dirección antes de asignar.</p>
   <div class="rt-toolbar"><div class="field"><label for="rtMonth">ETA · mes y año</label><input id="rtMonth" type="month" value="${esc(month)}"></div><div class="field"><label for="rtState">Estado de destino</label><select id="rtState"><option value="">Todos los estados</option>${VENEZUELA_STATES.map(s=>`<option ${state===s?'selected':''}>${esc(s)}</option>`).join('')}</select></div><div class="field"><label for="rtCity">Ciudad</label><input id="rtCity" value="${esc(city)}" placeholder="Buscar ciudad"></div><button class="btn btn-secondary" id="rtFilter">Aplicar filtros</button></div>
   ${summary(rows)}<div class="rt-selection"><b>${selected.size} seleccionados</b><span>Ruta: ${esc(routeName(routeId))}${locked?' · ejecución iniciada; selecciona otra salida':''}</span><button class="btn btn-primary" id="rtAssign" ${!routeId||!selected.size||locked?'disabled':''}>Asignar a esta ruta</button><button class="btn btn-secondary" id="rtClear">Limpiar selección</button></div>
   <div class="rt-scroll"><table class="rt-table"><thead><tr><th><input id="rtAll" type="checkbox" aria-label="Seleccionar envíos visibles" ${rows.length&&rows.every(r=>selected.has(Number(r.id)))?'checked':''}></th><th>Shipping mark</th><th>Contenedor / ETA</th><th>Destino</th><th>CBM</th><th></th></tr></thead><tbody>${rows.map(c=>`<tr><td><input data-rt-select="${c.id}" type="checkbox" aria-label="Seleccionar ${esc(c.numero)}" ${selected.has(Number(c.id))?'checked':''}></td><td><b>${esc(c.numero)}</b><small>${esc(c.cliente)}</small></td><td>${esc(c.contenedor||'Sin contenedor')}<small>${c.eta?esc(String(c.eta).slice(0,10)):'Sin ETA'}</small></td><td>${esc(c.estado||'Sin estado')}<small>${esc(c.ciudad||'Ciudad pendiente')}</small><small>${esc(c.direccion||'Dirección pendiente')}</small></td><td>${num(c.cbm_previsto)} previstos<small>${c.cbm_confirmado==null?'Recepción pendiente':num(c.cbm_confirmado)+' confirmados'}</small></td><td><button class="btn btn-secondary btn-sm" data-rt-dest="${c.id}">Destino</button></td></tr>`).join('')||'<tr><td colspan="6"><div class="rt-empty">No hay envíos disponibles con estos filtros.</div></td></tr>'}</tbody></table></div></section>`;
 }
 function routeDetail() {
  if (!detail) return '<div class="rt-empty">Crea una plantilla y una salida para comenzar a planificar.</div>';
  const r=detail.ruta, active=detail.items.filter(i=>i.estado!=='desasignada'), delivered=active.filter(i=>i.estado==='entregada').length;
  const alerts=detail.alertas.filter(a=>!a.resuelta_en);
  return `<div class="rt-head"><div><span class="rt-kicker">Salida #${r.id}</span><h2 style="margin:6px 0">${esc(r.nombre)}</h2><span class="rt-pill ${active.length&&active.length===delivered?'good':''}">${active.length&&active.length===delivered?'Completada':delivered+' / '+active.length+' entregados'}</span></div><div class="rt-actions">${manager()?'<button class="btn btn-secondary btn-sm" id="rtRouteDeadline">Reprogramar plazo</button>':''}<button class="btn btn-secondary btn-sm" id="rtExport">Exportar manifiesto</button></div></div>
   <p class="rt-note">Salida: ${date(r.salida)}<br>Plazo de entrega: ${date(r.plazo)} · hora de Venezuela</p>
   ${alerts.map(a=>`<div class="rt-alert"><b>${a.tipo==='no_llego'?'No llegó':'Entrega vencida'} · ${esc(a.numero)}</b><p>${date(a.creado_en)}</p>${manager()?`<button class="btn btn-secondary btn-sm" data-rt-alert="${a.id}">Resolver alerta</button>`:''}</div>`).join('')}
   ${active.map(i=>`<article class="rt-item"><div class="rt-item-head"><b>${esc(i.numero)} · ${esc(i.cliente)}</b>${pill(i.estado)}</div><p>${esc(i.area_destino||'')} · ${esc(i.ciudad||'')}<br>${esc(i.direccion||'')} ${i.telefono?'<br>Contacto: '+esc(i.telefono):''}</p><p class="rt-note">${i.cbm_confirmado==null?'Recepción en Venezuela pendiente':num(i.cbm_confirmado)+' m³ recibidos en Venezuela'} · plazo ${date(i.plazo)} ${i.plazo_propio?'(individual)':'(de la ruta)'}</p><div class="rt-actions">${i.activo?`${i.cbm_confirmado==null&&['pendiente','no_llego','extraviada','novedad'].includes(i.estado)?`<button class="btn btn-secondary btn-sm" data-rt-receive="${i.id}">Confirmar recepción</button>`:''}<button class="btn btn-primary btn-sm" data-rt-status="${i.id}">Actualizar entrega</button>${manager()?`<button class="btn btn-secondary btn-sm" data-rt-deadline="${i.id}">Plazo individual</button>${i.estado==='pendiente'?`<button class="btn btn-secondary btn-sm" data-rt-remove="${i.id}">Desasignar</button>`:''}`:''}`:''}</div></article>`).join('')||'<div class="rt-empty">Esta salida todavía no tiene shipping marks.</div>'}
   <details style="margin-top:16px"><summary>Historial y alertas resueltas (${detail.historial.length})</summary><div class="rt-history">${detail.historial.map(h=>`<p><b>${esc(names[h.accion]||h.accion.replaceAll('_',' '))}</b> · ${esc(h.usuario||'Sistema')}<br>${esc(h.detalle)}<small class="rt-note"> · ${date(h.creado_en)}</small></p>`).join('')}${detail.alertas.filter(a=>a.resuelta_en).map(a=>`<p>Alerta de ${esc(a.numero)} resuelta: ${esc(a.resolucion)} · ${date(a.resuelta_en)}</p>`).join('')}</div></details>`;
 }
 function paint() {
  if(currentView!=='routes'||!$('page'))return;
  $('page').innerHTML=`<div id="rtRoot"><header class="rt-head"><div><span class="rt-kicker">Logística · Venezuela</span><h1>Rutas de entrega</h1><p>${warehouse()?'Consulta y ejecuta las salidas de tu almacén.':'Organiza los envíos por zona y acompaña cada entrega.'}</p></div><div class="rt-actions"><button class="btn btn-secondary" id="rtRefresh">Actualizar</button>${manager()?'<button class="btn btn-secondary" id="rtConfig">Plantillas y almacenes</button><button class="btn btn-primary" id="rtNew">+ Nueva salida</button>':''}</div></header>
   <div class="rt-metrics"><div class="rt-metric"><strong>${routes.filter(r=>!r.completada).length}</strong><span>Rutas abiertas</span></div><div class="rt-metric"><strong>${routes.reduce((n,r)=>n+Number(r.envios)-Number(r.entregados),0)}</strong><span>Entregas pendientes</span></div><div class="rt-metric"><strong>${routes.reduce((n,r)=>n+Number(r.alertas),0)}</strong><span>Alertas por atender</span></div></div>
   ${warehouse()&&!config.almacenId?'<div class="rt-alert">Tu usuario todavía no tiene un almacén asignado. El administrador puede vincularlo desde Plantillas y almacenes.</div>':''}
   <div class="rt-layout"><aside class="rt-panel"><h2>Salidas programadas</h2><div class="rt-route-list">${routes.map(r=>`<button class="rt-route" data-rt-route="${r.id}" aria-pressed="${Number(r.id)===Number(routeId)}"><strong>${esc(r.nombre)}</strong><small>${esc(r.almacen)} · ${date(r.salida)}</small><small>${r.entregados}/${r.envios} entregados ${Number(r.alertas)?' · '+r.alertas+' alertas':''}</small><span class="rt-pill ${r.completada?'good':''}">${r.completada?'Completada':'Abierta'}</span></button>`).join('')||'<div class="rt-empty">Sin rutas programadas.</div>'}</div></aside><section class="rt-panel">${routeDetail()}</section></div>${manager()?planner():''}</div>`;
  $('rtRefresh').onclick=load;
  $('rtConfig')?.addEventListener('click',configuration);$('rtNew')?.addEventListener('click',newRoute);
  document.querySelectorAll('[data-rt-route]').forEach(b=>b.onclick=()=>{routeId=Number(b.dataset.rtRoute);load();});
  $('rtFilter')?.addEventListener('click',()=>{month=$('rtMonth').value;state=$('rtState').value;city=$('rtCity').value.trim();selected.clear();load();});
  document.querySelectorAll('[data-rt-select]').forEach(el=>el.onchange=()=>{el.checked?selected.add(Number(el.dataset.rtSelect)):selected.delete(Number(el.dataset.rtSelect));paint();});
  $('rtAll')?.addEventListener('change',e=>{filtered().forEach(c=>e.target.checked?selected.add(Number(c.id)):selected.delete(Number(c.id)));paint();});
  $('rtClear')?.addEventListener('click',()=>{selected.clear();paint();});
  $('rtAssign')?.addEventListener('click',async e=>{e.target.disabled=true;try{await send('/'+routeId+'/asignaciones',{etiquetaIds:[...selected]});selected.clear();await load();toast('Shipping marks asignados');}catch(err){toast(err.message);e.target.disabled=false;}});
  document.querySelectorAll('[data-rt-dest]').forEach(b=>b.onclick=()=>destination(candidates.find(c=>Number(c.id)===Number(b.dataset.rtDest))));
  const bindings=[['receive',receive],['status',status],['deadline',i=>deadline(i)],['remove',remove]];
  for(const [attr,fn] of bindings) document.querySelectorAll(`[data-rt-${attr}]`).forEach(b=>b.onclick=()=>fn(detail.items.find(i=>Number(i.id)===Number(b.getAttribute('data-rt-'+attr)))));
  $('rtRouteDeadline')?.addEventListener('click',()=>deadline());
  document.querySelectorAll('[data-rt-alert]').forEach(b=>b.onclick=()=>reasonModal('Resolver alerta',motivo=>send('/alertas/'+b.dataset.rtAlert+'/resolver',{motivo},'PUT')));
  $('rtExport')?.addEventListener('click',()=>downloadCsv('ruta-'+detail.ruta.id+'.csv',[['Shipping mark','Cliente','Teléfono','Estado','Ciudad','Dirección','CBM recibido','Entrega','Plazo Venezuela'],...detail.items.filter(i=>i.estado!=='desasignada').map(i=>[i.numero,i.cliente,i.telefono||'',i.area_destino,i.ciudad,i.direccion,i.cbm_confirmado??'',names[i.estado],date(i.plazo)])]));
 }
 function modal(title,body,save,label='Guardar') {
  openModal(esc(title),body,'<button class="btn btn-secondary" id="modalCancel">Cancelar</button><button class="btn btn-primary" id="rtSave">'+label+'</button>');
  $('modalCancel').onclick=closeModal;
  $('rtSave').onclick=async()=>{const button=$('rtSave');button.disabled=true;try{await save();closeModal();await load();toast('Cambios guardados');}catch(e){toast(e.message);button.disabled=false;}};
 }
 function reasonModal(title,fn) {modal(title,field('rtReason','Motivo / resolución','','text','maxlength="1000"'),()=>fn($('rtReason').value));}
 function destination(c) {
  modal('Destino · '+c.numero,`<p class="rt-note">Este destino pertenece únicamente a este shipping mark.</p><div class="form-grid">${selectField('rtDestState','Estado',[['','Selecciona'],...VENEZUELA_STATES.map(s=>[s,s])],c.estado||'')}${field('rtDestCity','Ciudad',c.ciudad||'','text','maxlength="120"')}${field('rtDestAddress','Dirección de entrega',c.direccion||'','text','maxlength="500"')}</div>`,()=>send('/destinos/'+c.id,{estado:$('rtDestState').value,ciudad:$('rtDestCity').value,direccion:$('rtDestAddress').value},'PUT'));
 }
 function configuration() {
  openModal('Plantillas y almacenes',`<p class="rt-note">Las plantillas definen zonas. Cada salida puede usar un camión distinto y repetir la zona.</p><h3>Plantillas de ruta</h3>${config.plantillas.map(p=>`<p><b>${esc(p.nombre)}</b> · ${esc(p.estados.join(', '))}</p>`).join('')||'<p>Sin plantillas.</p>'}<button class="btn btn-primary" id="rtTemplate">+ Crear plantilla</button><h3>Almacenes Venezuela</h3>${config.almacenes.map(a=>`<p>${esc(a.nombre)}</p>`).join('')||'<p>Sin almacenes.</p>'}${me()?.role==='admin'?'<button class="btn btn-secondary" id="rtWarehouse">+ Crear almacén</button><h3>Asignar usuarios de almacén</h3><p class="rt-note">Crea primero el usuario con rol Almacén desde Usuarios.</p>'+config.usuarios.map(u=>`<p>${esc(u.nombre)} · ${esc(config.almacenes.find(a=>a.id===u.almacen_id)?.nombre||'Sin asignación')} <button class="btn btn-secondary btn-sm" data-rt-user="${u.id}" ${!u.activo?'disabled':''}>Asignar</button></p>`).join(''):''}`,'<button class="btn btn-secondary" id="modalCancel">Cerrar</button>');
  $('modalCancel').onclick=closeModal;
  $('rtTemplate').onclick=()=>modal('Nueva plantilla',`${field('rtTemplateName','Nombre de zona','','text','placeholder="Ej. Miranda" maxlength="120"')}<p>Estados atendidos</p><div class="rt-checks">${VENEZUELA_STATES.map(s=>`<label><input type="checkbox" name="rtZone" value="${esc(s)}">${esc(s)}</label>`).join('')}</div>`,()=>send('/plantillas',{nombre:$('rtTemplateName').value,estados:[...document.querySelectorAll('[name=rtZone]:checked')].map(e=>e.value)}));
  $('rtWarehouse')?.addEventListener('click',()=>modal('Nuevo almacén Venezuela',field('rtWarehouseName','Nombre','','text','maxlength="120"'),()=>send('/almacenes',{nombre:$('rtWarehouseName').value})));
  document.querySelectorAll('[data-rt-user]').forEach(b=>b.onclick=()=>modal('Asignar almacén',`<div class="field"><label for="rtUserWarehouse">Almacén</label><select id="rtUserWarehouse"><option value="">Selecciona</option>${options(config.almacenes,'id','nombre',config.usuarios.find(u=>u.id===Number(b.dataset.rtUser))?.almacen_id)}</select></div>`,()=>send('/usuarios/'+b.dataset.rtUser+'/almacen',{almacenId:$('rtUserWarehouse').value},'PUT')));
 }
 function newRoute() {
  if(!config.plantillas.length||!config.almacenes.length){toast('Crea primero una plantilla y un almacén');configuration();return;}
  modal('Nueva salida de entrega',`<div class="form-grid"><div class="field"><label for="rtTemplateId">Plantilla / zona</label><select id="rtTemplateId">${options(config.plantillas,'id','nombre')}</select></div><div class="field"><label for="rtWarehouseId">Almacén responsable</label><select id="rtWarehouseId">${options(config.almacenes,'id','nombre')}</select></div>${field('rtName','Nombre (opcional)','','text','placeholder="Vacío: Miranda 1, Miranda 2…" maxlength="150"')}${field('rtDeparture','Salida · hora Venezuela','','datetime-local')}${field('rtDue','Plazo de entrega · hora Venezuela','','datetime-local')}</div><p class="rt-note">El plazo se hereda en cada envío y operaciones puede ajustarlo individualmente.</p>`,async()=>{const r=await send('',{plantillaId:$('rtTemplateId').value,almacenId:$('rtWarehouseId').value,nombre:$('rtName').value,salida:instant($('rtDeparture').value),plazo:instant($('rtDue').value)});routeId=r.id;},'Crear salida');
 }
 function receive(i) {modal('Recepción Venezuela · '+i.numero,`<p class="rt-note">Confirma el volumen real recibido en el almacén responsable de esta ruta. No se copia el CBM estimado automáticamente.</p>${field('rtCbm','CBM recibido','','number','min="0" max="1000000" step="0.001"')}`,()=>send('/items/'+i.id+'/recepcion',{cbm:$('rtCbm').value}),'Confirmar recepción');}
 function status(i) {
  modal('Entrega · '+i.numero,`${selectField('rtStatus','Nuevo estado',(next[i.estado]||[]).map(s=>[s,names[s]]),(next[i.estado]||[])[0])}${field('rtStatusNote','Observaciones / incidencia','','text','maxlength="1000"')}<p class="rt-note">Las incidencias requieren una explicación. Para cargar, retirar, trasladar o entregar debes confirmar la recepción en Venezuela.</p>`,()=>send('/items/'+i.id+'/estado',{estado:$('rtStatus').value,nota:$('rtStatusNote').value,version:i.version},'PUT'));
 }
 function deadline(i=null) {
  modal(i?'Plazo individual · '+i.numero:'Reprogramar plazo de la ruta',`${field('rtDue','Fecha y hora límite · Venezuela',localInput(i?i.plazo:detail.ruta.plazo),'datetime-local')}${i?'<label class="check-row"><input type="checkbox" id="rtInherit">Usar nuevamente el plazo de la ruta</label>':'<p class="rt-note">Se actualizan solo los envíos que heredan el plazo; se conservan los ajustes individuales.</p>'}${field('rtReason','Motivo','','text','maxlength="1000"')}`,()=>send(i?'/items/'+i.id+'/plazo':'/'+detail.ruta.id+'/plazo',{plazo:i&&$('rtInherit').checked?null:instant($('rtDue').value),motivo:$('rtReason').value},'PUT'));
 }
 function remove(i) {reasonModal('Desasignar · '+i.numero,motivo=>send('/items/'+i.id,{motivo},'DELETE'));}
 // Solo actualiza fuera de formularios: la tarea del servidor genera alertas aunque el panel esté cerrado.
 setInterval(()=>{if(currentView==='routes'&&session?.token&&document.visibilityState==='visible'&&!$('modal')?.classList.contains('show')&&!selected.size&&!document.activeElement?.closest('#rtRoot input,#rtRoot select'))load();},60000);
})();
