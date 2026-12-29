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
 let routeId = null, containerId = '', state = '', city = '', selected = new Set(), epoch = 0;
 const num = n => Number(n || 0).toLocaleString('es-VE',{maximumFractionDigits:4});
 const dateFormat=new Intl.DateTimeFormat('es-VE',{timeZone:'America/Caracas',dateStyle:'short',timeStyle:'short'});
 const date = v => v && Number.isFinite(Date.parse(v)) ? dateFormat.format(new Date(v)) : 'Sin fecha';
 const localInput = v => v ? new Date(new Date(v).getTime()-4*3600000).toISOString().slice(0,16) : '';
 const instant = v => { if (!v) throw new Error('Completa la fecha y hora'); return v+':00-04:00'; };
 const options = (rows, value, label, current='') => rows.map(r=>`<option value="${esc(r[value])}" ${String(r[value])===String(current)?'selected':''}>${esc(r[label])}</option>`).join('');
 const pill = s => `<span class="rt-pill ${s==='entregada'?'good':['no_llego','extraviada','novedad'].includes(s)?'bad':''}">${esc(names[s]||s)}</span>`;
 let routeQuery='', routeSearchOwner=null;
 function displayRouteName(r){
  const name=String(r?.nombre||'Ruta de entrega'), template=String(r?.plantilla_nombre||'').trim();
  // Corrige únicamente el sufijo numérico repetido que el contador antiguo añadía a una plantilla numerada.
  // Los nombres originales y los identificadores permanecen intactos.
  const suffix=template.match(/\s(\d+)$/)?.[1];
  return suffix&&name===template+' '+suffix?template:name;
 }
 const routeName = id => displayRouteName(routes.find(r=>Number(r.id)===Number(id)));
 const routeLabel = r => routes.find(x=>Number(x.id)===Number(r.id))||r;
 const routeIcon = type => {
  const paths={route:'<circle cx="6" cy="6" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v4a5 5 0 0 0 5 5h4M12 6h6v6"/>',box:'<path d="m3 7 9-5 9 5v10l-9 5-9-5V7Zm0 0 9 5 9-5M12 12v10"/>',alert:'<path d="M12 3 2 21h20L12 3Zm0 6v5m0 3v1"/>',search:'<circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/>',calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M7 3v4m10-4v4M3 10h18"/>'};
  return `<svg class="rt-route-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths[type]||''}</svg>`;
 };
 function routeRows(){
  const q=stateKey(routeQuery);
  if(/^#\d+$/.test(q))return routes.filter(r=>String(r.id)===q.slice(1));
  return routes.filter(r=>!q||stateKey([displayRouteName(r),r.nombre,r.almacen,r.id,date(r.salida),r.completada?'Completada':'Abierta'].join(' ')).includes(q));
 }
 function routeList(rows=routeRows()){
  return rows.map(r=>`<button type="button" class="rt-route" data-rt-route="${esc(r.id)}" aria-pressed="${Number(r.id)===Number(routeId)}"><div class="rt-route-top"><strong>${esc(displayRouteName(r))}</strong><span class="rt-pill ${r.completada?'good':''}">${r.completada?'Completada':'Abierta'}</span></div><small>${esc(r.almacen||'Sin almacén')} <span class="rt-route-id">· #${esc(r.id)}</span></small><div class="rt-route-meta"><small>${routeIcon('calendar')}${date(r.salida)}</small><small>${esc(r.entregados)}/${esc(r.envios)} entregados${Number(r.alertas)?' · '+esc(r.alertas)+' alertas':''}</small></div></button>`).join('')||`<div class="rt-empty">${routes.length?'No hay salidas con esta búsqueda.':'Sin rutas programadas.'}</div>`;
 }
 function wireRouteList(){
  document.querySelectorAll('[data-rt-route]').forEach(b=>b.onclick=async()=>{const id=Number(b.dataset.rtRoute);routeId=id;await load();if(Number(routeId)===id&&currentView==='routes')document.querySelectorAll('[data-rt-route]').forEach(node=>{if(Number(node.dataset.rtRoute)===id)node.focus?.({preventScroll:true});});});
 }
 function refreshRouteList(){
  const rows=routeRows(),list=$('rtRouteList'),count=$('rtRouteCount');
  if(!list)return;
  list.innerHTML=routeList(rows);list.scrollTop=0;
  if(count)count.textContent=rows.length+' '+(rows.length===1?'ruta':'rutas');
  wireRouteList();
 }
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
   const [cfg,rs,cs]=await Promise.all([api('/api/rutas/config'),api('/api/rutas'),manager()?api('/api/rutas/candidatos'):Promise.resolve([])]);
   if (token!==epoch || currentView!=='routes' || userId!==me()?.id) return;
   if(routeSearchOwner!==userId){routeQuery='';routeSearchOwner=userId;}
   config=cfg;routes=rs;candidates=cs;
   selected=new Set([...selected].filter(id=>cs.some(c=>Number(c.id)===id)));
   if (!rs.some(r=>Number(r.id)===Number(routeId))) routeId=rs[0]?.id||null;
   const d=routeId?await api('/api/rutas/'+routeId):null;
   if(token!==epoch||currentView!=='routes'||userId!==me()?.id)return;
   detail=d;paint();
  } catch(e) { if(token===epoch&&currentView==='routes'&&$('page')) $('page').innerHTML=`<div class="rt-error">${esc(e.message)}<p><button class="btn btn-secondary" id="rtRetry">Reintentar</button></p></div>`; $('rtRetry')?.addEventListener('click',load); }
 }
 const stateKey=v=>String(v??'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
 const officialNames=new Map(VENEZUELA_STATES.map(n=>[stateKey(n),n]));
 function canonicalState(v){
  const key=stateKey(v);
  if(key==='vargas')return 'La Guaira';
  if(key==='caracas')return 'Distrito Capital';
  return officialNames.get(key)||String(v||'').trim();
 }
 function filteredBase(){return candidates.filter(c=>(!containerId||String(c.contenedor_id||'')===containerId)&&(!city||String(c.ciudad||'').toLocaleLowerCase('es').includes(city.toLocaleLowerCase('es'))));}
 function filtered(){return filteredBase().filter(c=>!state||canonicalState(c.estado)===state);}
 let mapOpen=true,arrivalOpen=false;
 // Los bloques se calculan con la misma capacidad, precisión, orden y claves de agrupación.
 let blockDetails = new Map();
 function groupRows(rows,limit=5) {
  const capacity=Math.round(Number(limit||5)*10000),groups=new Map();
  for(const r of rows){
   const key=JSON.stringify([r.contenedor_id||null,r.estado||r.area_destino||'',r.ciudad||'']);
   if(!groups.has(key))groups.set(key,{container:r.contenedor||'',state:r.estado||r.area_destino||'Sin estado',city:r.ciudad||'Sin ciudad',blocks:[],unknown:[]});
   const g=groups.get(key), raw=r.cbm_confirmado??r.cbm_previsto;
   if(raw==null||raw===''||!Number.isFinite(Number(raw))||Number(raw)<0){g.unknown.push(r.numero);continue;}
   const volume=Math.round(Number(raw)*10000);
   let block=g.blocks.at(-1);
   if(!block||block.volume+volume>capacity||block.volume>=capacity){block={volume:0,marks:[]};g.blocks.push(block);}
   block.volume+=volume;block.marks.push({number:r.numero,client:r.cliente,volume,confirmed:r.cbm_confirmado!=null});
  }
  return {capacity,groups};
 }
 function summary(rows,limit=5,context='Estimación de carga') {
  const {capacity,groups}=groupRows(rows,limit);
  if(!groups.size)return '<div class="rt-empty rt-blocks-empty">No hay bloques con estos filtros.</div>';
  return `<div class="rt-blocks"><div class="rt-blocks-heading"><h3>Bloques por destino</h3><span>${esc(context)} · bloques de ${num(capacity/10000)} m³</span></div><div class="rt-block-grid">${[...groups.values()].map(g=>`<article class="rt-block-card"><header class="rt-block-card-head"><div class="rt-block-dest"><strong>${esc(g.state)}</strong><small>${esc(g.city)}</small></div><span class="rt-block-container">${g.container?'Contenedor '+esc(g.container):'Sin contenedor'}</span><span class="rt-block-count">${g.blocks.length} ${g.blocks.length===1?'bloque':'bloques'}</span></header><div class="rt-block-rows">${g.blocks.map((b,i)=>{
   const id=String(blockDetails.size+1),over=b.volume>capacity;
   blockDetails.set(id,{group:g,block:b,index:i+1,capacity,context});
   return `<div class="rt-block-row${over?' rt-block-over':''}"><span class="rt-block-index">B${i+1}</span><button type="button" class="rt-block-volume" data-rt-block="${id}" title="Ver shipping marks del bloque ${i+1}" aria-label="Ver detalle del bloque ${i+1} de ${esc(g.state)}: ${num(b.volume/10000)} metros cúbicos">${num(b.volume/10000)} m³ <span aria-hidden="true">›</span></button><div class="rt-block-codes">${b.marks.map(m=>`<span class="rt-block-code">${esc(m.number)}</span>`).join('')}${over?'<span class="rt-block-warning">Excede capacidad</span>':''}</div></div>`;
  }).join('')}${g.unknown.length?`<div class="rt-block-pending"><b>CBM pendiente:</b> ${g.unknown.map(n=>`<span class="rt-block-code">${esc(n)}</span>`).join('')}</div>`:''}</div></article>`).join('')}</div></div>`;
 }
 function showBlock(id,trigger){
  const item=blockDetails.get(String(id));
  if(!item)return;
  const {group:g,block:b,index,capacity,context}=item;
  const heading='Bloque '+index+' · '+g.state;
  const close=()=>{closeModal();trigger?.focus?.();};
  openModal(esc(heading),`<div class="rt-block-modal"><p class="rt-note">${esc(g.city)} · ${g.container?'Contenedor '+esc(g.container):'Sin contenedor'} · ${esc(context)}</p><div class="rt-block-modal-total"><div><small>Volumen del bloque</small><strong>${num(b.volume/10000)} m³</strong></div><div><small>Shipping marks</small><strong>${b.marks.length}</strong></div></div>${b.volume>capacity?`<p class="rt-alert">Excede capacidad de ${num(capacity/10000)} m³</p>`:''}<div class="rt-scroll"><table class="rt-table rt-block-detail"><thead><tr><th>Shipping mark</th><th>Cliente</th><th>Volumen usado</th><th>Origen del CBM</th></tr></thead><tbody>${b.marks.map(m=>`<tr><td><b>${esc(m.number)}</b></td><td>${esc(m.client||'—')}</td><td>${num(m.volume/10000)} m³</td><td>${m.confirmed?'Confirmado':'Previsto'}</td></tr>`).join('')}</tbody></table></div><p class="rt-note">El volumen mostrado corresponde a esta estimación, no es una asignación ni una confirmación de carga.</p></div>`,'<button type="button" class="btn btn-secondary" id="rtBlockClose">Cerrar</button>');
  $('rtBlockClose')?.addEventListener('click',close);
  if($('closeModal'))$('closeModal').onclick=close;
  $('rtBlockClose')?.focus?.();
 }
 function planningStats(rows,limit){
  const {groups}=groupRows(rows,limit);
  let volume=0,forecast=0,confirmed=0,unknown=0,blocks=0,known=0;
  for(const g of groups.values()){
   unknown+=g.unknown.length;blocks+=g.blocks.length;
   for(const b of g.blocks)for(const m of b.marks){known++;volume+=m.volume;if(m.confirmed)confirmed+=m.volume;else forecast+=m.volume;}
  }
  return {marks:rows.length,volume,forecast,confirmed,unknown,blocks,known};
 }
 function mapPanel(){
  const geo=window.CatayRutaGeo;
  if(!geo?.regions?.length)return ''; // La lista de estados siempre sigue disponible.
  const base=filteredBase(),limit=detail?.ruta.bloque_cbm;
  const rowsByState=new Map();
  for(const c of base){
   const key=canonicalState(c.estado);
   if(!rowsByState.has(key))rowsByState.set(key,[]);
   rowsByState.get(key).push(c);
  }
  const visible=state?rowsByState.get(state)||[]:base;
  const stats=planningStats(visible,limit);
  const knownText=stats.known?num(stats.volume/10000)+' m³':stats.marks?'Sin CBM conocido':'0 m³';
  const unmapped=visible.filter(c=>!officialNames.has(stateKey(canonicalState(c.estado)))).length;
  return `<details class="rt-map-panel" id="rtMapPanel" ${mapOpen?'open':''}><summary><span>Mapa de destinos</span><span class="rt-map-toggle"><span class="rt-map-hide">Ocultar mapa</span><span class="rt-map-show">Mostrar mapa</span></span></summary><div class="rt-map-layout"><div class="rt-map-graphic"><svg class="rt-map-svg" viewBox="${esc(geo.viewBox)}" xmlns="http://www.w3.org/2000/svg" aria-label="Mapa interactivo de estados de Venezuela">
   ${geo.regions.map(region=>{
    const n=region.name, count=rowsByState.get(n)?.length||0, active=state===n;
    const rs=planningStats(rowsByState.get(n)||[],limit);
    const caption=n+' · '+count+' shipping marks por planificar · '+(rs.known?num(rs.volume/10000)+' m³':count?'sin CBM conocido':'0 m³')+(rs.unknown?' · '+rs.unknown+' sin CBM':'');
    return region.filterable?`<path class="rt-map-region${count?' has-data':''}${active?' is-selected':''}" d="${esc(region.path)}" fill-rule="evenodd" vector-effect="non-scaling-stroke" data-rt-map-state="${esc(n)}" role="button" tabindex="0" aria-pressed="${active}" aria-label="${esc(caption)}"><title>${esc(caption)}</title></path>`:`<path class="rt-map-neutral" d="${esc(region.path)}" fill-rule="evenodd" vector-effect="non-scaling-stroke"><title>${esc(n)} · referencia geográfica</title></path>`;
   }).join('')}</svg><div class="rt-map-legend"><span><i class="rt-map-swatch has-data"></i> Con envíos</span><span><i class="rt-map-swatch"></i> Sin envíos</span><span><i class="rt-map-swatch is-selected"></i> Seleccionado</span></div></div><aside class="rt-map-info" aria-live="polite"><small>Envíos por planificar</small><h3>${esc(state||'Todos los estados')}</h3><dl><div><dt>Shipping marks</dt><dd data-rt-map-count>${stats.marks}</dd></div><div><dt>CBM para planificar</dt><dd data-rt-map-volume>${knownText}</dd></div><div><dt>Bloques estimados</dt><dd data-rt-map-blocks>${stats.blocks}</dd></div></dl><div class="rt-map-volume-note"><span>Confirmado: ${num(stats.confirmed/10000)} m³</span><span>Previsto utilizado: ${num(stats.forecast/10000)} m³</span>${stats.unknown?`<span class="rt-map-warning">${stats.unknown} sin CBM conocido</span>`:''}${unmapped?`<span class="rt-map-warning">${unmapped} sin estado cartografiable (consulta la lista)</span>`:''}</div>${selected.size?'<p class="rt-note">El mapa incluye todos los candidatos de este filtro; los bloques inferiores muestran solo tu selección manual.</p>':''}<button type="button" class="btn btn-secondary btn-sm" data-rt-map-reset="">Ver todos los estados</button></aside></div><p class="rt-map-credit">Límites referenciales de operación (2020): <a href="https://www.geoboundaries.org/api/current/gbOpen/VEN/ADM1/" target="_blank" rel="noopener noreferrer">geoBoundaries / OCHA Venezuela / INE</a> · <a href="https://creativecommons.org/licenses/by/3.0/igo/" target="_blank" rel="noopener noreferrer">CC BY 3.0 IGO</a>. Geometría simplificada; no representa trayectos ni seguimiento de vehículos.</p></details>`;
 }
 function stateTabs(){
  const actual=[...new Set(candidates.map(c=>canonicalState(c.estado)).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'es'));
  const all=[...new Set([...actual,...(state?[state]:[]),...VENEZUELA_STATES])];
  return `<div class="rt-state-filter"><b>Estado de destino</b><div class="rt-state-tabs" role="group" aria-label="Filtrar por estado de destino">${['',...all].map(s=>`<button type="button" data-rt-state="${esc(s)}" aria-pressed="${state===s}">${esc(s||'Todos los estados')}</button>`).join('')}</div></div>`;
 }
 function applyFilters(nextState,refresh=false,fromMap=false){
  containerId=$('rtContainer')?.value||'';
  city=$('rtCity')?.value.trim()||'';
  state=canonicalState(nextState);
  selected.clear();pickerPage=1;pickerClient='';pickerMarkPage=1;
  if(refresh)load();else{
   paint();
   const region=fromMap&&state?[...document.querySelectorAll('[data-rt-map-state]')].find(b=>b.dataset.rtMapState===state):null;
   (region||[...document.querySelectorAll('[data-rt-state]')].find(b=>b.dataset.rtState===state))?.focus?.();
  }
 }
 // Sugerencias de una misma ruta: llegada estimada de contenedores distintos en
 // el mismo estado, con un máximo de 10 días de extremo a extremo. No es una asignación.
 const NEAR_ETA_DAYS=10,DAY_MS=86400000;
 function etaDay(value){
  const m=String(value??'').match(/^(\d{4})-(\d{2})-(\d{2})(?:T|$| )/);
  if(!m)return null;
  const ms=Date.UTC(Number(m[1]),Number(m[2])-1,Number(m[3]));
  const iso=new Date(ms).toISOString().slice(0,10);
  return iso===m[1]+'-'+m[2]+'-'+m[3]?{ms,iso}:null;
 }
 const shortEta=iso=>iso.split('-').reverse().join('/');
 function arrivalSuggestions(rows){
  const states=new Map();
  for(const c of rows){
   const destination=canonicalState(c.estado),eta=etaDay(c.eta);
   if(!officialNames.has(stateKey(destination))||!c.contenedor_id||!eta)continue;
   if(!states.has(destination))states.set(destination,new Map());
   const containers=states.get(destination),key=String(c.contenedor_id);
   if(!containers.has(key))containers.set(key,{name:c.contenedor||key,key,eta,count:0,conflict:false});
   const entry=containers.get(key);entry.count++;
   if(entry.eta.iso!==eta.iso)entry.conflict=true;
  }
  const suggestions=[];
  for(const [state,containers] of states){
   const sorted=[...containers.values()].filter(c=>!c.conflict).sort((a,b)=>a.eta.ms-b.eta.ms||a.key.localeCompare(b.key));
   for(let i=0;i<sorted.length;){
    let j=i+1;while(j<sorted.length&&sorted[j].eta.ms-sorted[i].eta.ms<=NEAR_ETA_DAYS*DAY_MS)j++;
    if(j-i>1)suggestions.push({state,containers:sorted.slice(i,j)});
    i=j;
   }
  }
  return suggestions;
 }
 function arrivalPanel(rows){
  const suggestions=arrivalSuggestions(rows);
  if(!suggestions.length)return '';
  return `<details class="rt-arrival-panel" id="rtArrivalPanel" ${arrivalOpen?'open':''}><summary><strong>Llegadas cercanas</strong><span>${suggestions.length} ${suggestions.length===1?'sugerencia':'sugerencias'} · máximo ${NEAR_ETA_DAYS} días</span></summary><p class="rt-note">Mismo estado y llegadas estimadas cercanas. Revisa las ciudades, disponibilidad y dirección antes de planificar una salida conjunta; los bloques siguen separados por contenedor y ciudad.</p><div class="rt-arrival-list">${suggestions.map(g=>`<article class="rt-arrival-group"><header><b>${esc(g.state)}</b><span>${shortEta(g.containers[0].eta.iso)} – ${shortEta(g.containers.at(-1).eta.iso)}</span></header><div>${g.containers.map(c=>`<span class="rt-arrival-chip">Cont. ${esc(c.name)} · ETA ${shortEta(c.eta.iso)} · ${c.count} ${c.count===1?'etiqueta':'etiquetas'}</span>`).join('')}</div></article>`).join('')}</div></details>`;
 }
 // El selector agrupa solo la vista por ID de cliente. Los bloques logísticos conservan
 // exactamente la agrupación por contenedor, estado y ciudad.
 const CLIENT_PAGE_SIZE=15,MARK_PAGE_SIZE=20,ASSIGN_LIMIT=200;
 let pickerQuery='',pickerPage=1,pickerClient='',pickerMarkPage=1;
 const clientKey=c=>c.cliente_id!=null&&String(c.cliente_id).trim()!==''?'client:'+String(c.cliente_id):'mark:'+String(c.id);
 function pickerGroups(){
  const q=stateKey(pickerQuery),groups=new Map();
  for(const c of filtered()){
   if(q&&!stateKey(c.cliente).includes(q)&&!stateKey(c.numero).includes(q))continue;
   const key=clientKey(c);
   if(!groups.has(key))groups.set(key,{key,name:c.cliente||'Sin cliente',rows:[]});
   groups.get(key).rows.push(c);
  }
  return [...groups.values()]; // conservar orden operativo de los candidatos
 }
 function pickerModel(){
  const groups=pickerGroups(),pageCount=Math.max(1,Math.ceil(groups.length/CLIENT_PAGE_SIZE));
  pickerPage=Math.max(1,Math.min(pickerPage,pageCount));
  const page=groups.slice((pickerPage-1)*CLIENT_PAGE_SIZE,pickerPage*CLIENT_PAGE_SIZE);
  if(!page.some(g=>g.key===pickerClient)){pickerClient=page[0]?.key||'';pickerMarkPage=1;}
  const active=page.find(g=>g.key===pickerClient)||null;
  const marks=active?.rows||[],markCount=Math.max(1,Math.ceil(marks.length/MARK_PAGE_SIZE));
  pickerMarkPage=Math.max(1,Math.min(pickerMarkPage,markCount));
  const visibleMarks=marks.slice((pickerMarkPage-1)*MARK_PAGE_SIZE,pickerMarkPage*MARK_PAGE_SIZE);
  return {groups,page,pageCount,active,marks,markCount,visibleMarks};
 }
 function pickerPager(type,page,total,items,size,label){
  const from=items?(page-1)*size+1:0,to=Math.min(page*size,items);
  return `<div class="rt-picker-pager"><small>${from}–${to} de ${items} ${label}</small><div><button type="button" class="btn btn-secondary btn-sm" data-rt-picker-page="${type}" data-page="${page-1}" ${page<=1?'disabled':''} aria-label="Página anterior de ${label}">‹</button><span aria-live="polite">${page} / ${total}</span><button type="button" class="btn btn-secondary btn-sm" data-rt-picker-page="${type}" data-page="${page+1}" ${page>=total?'disabled':''} aria-label="Página siguiente de ${label}">›</button></div></div>`;
 }
 function pickerVolume(rows){
  const stats=planningStats(rows,detail?.ruta.bloque_cbm);
  return stats.known?num(stats.volume/10000)+' m³':stats.marks?'CBM pendiente':'0 m³';
 }
 function cbmField(v){
  return v!=null&&String(v).trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0?num(v)+' m³':'Sin CBM';
 }
 function pickerWorkspace(model=pickerModel()){
  const {groups,page,pageCount,active,marks,markCount,visibleMarks}=model;
  const all=marks.length>0&&marks.every(r=>selected.has(Number(r.id)));
  const activeSelected=marks.filter(r=>selected.has(Number(r.id))).length;
  const outside=selected.size-groups.reduce((n,g)=>n+g.rows.filter(r=>selected.has(Number(r.id))).length,0);
  return `${outside>0?`<p class="rt-picker-outside" role="status">${outside} seleccionadas fuera de los filtros o búsqueda. Se incluirán al asignar.</p>`:''}<div class="rt-picker-grid"><section class="rt-picker-column" aria-label="Clientes disponibles"><div id="rtClientList" class="rt-client-list">${page.map(g=>{
   const n=g.rows.length,checked=g.rows.filter(c=>selected.has(Number(c.id))).length;
   return `<button type="button" class="rt-client-entry" data-rt-client="${esc(g.key)}" aria-pressed="${pickerClient===g.key}"><span class="rt-client-name">${esc(g.name)}<small>${n} ${n===1?'etiqueta':'etiquetas'}${checked?' · '+checked+' seleccionadas':''}</small></span><b>${pickerVolume(g.rows)}</b><span aria-hidden="true">›</span></button>`;
  }).join('')||'<div class="rt-empty">No hay clientes con esta búsqueda.</div>'}</div>${pickerPager('client',pickerPage,pageCount,groups.length,CLIENT_PAGE_SIZE,'clientes')}</section><section class="rt-picker-column rt-picker-detail" aria-label="Detalle del cliente">${active?`<header class="rt-picker-client-header"><small>Detalle del cliente · resultados filtrados</small><h3>${esc(active.name)}</h3><span>${marks.length} shipping marks · ${pickerVolume(marks)} para planificar${activeSelected?' · '+activeSelected+' seleccionadas':''}</span></header><label class="rt-picker-all"><input id="rtAll" type="checkbox" aria-label="Seleccionar las ${marks.length} etiquetas de este cliente en el filtro actual" ${all?'checked':''}> Seleccionar las ${marks.length} etiquetas del cliente</label><div id="rtShipmentList" class="rt-shipment-list">${visibleMarks.map(c=>`<article class="rt-shipment-entry${selected.has(Number(c.id))?' is-selected':''}"><label class="rt-shipment-code"><input data-rt-select="${esc(c.id)}" type="checkbox" aria-label="Seleccionar ${esc(c.numero)}" ${selected.has(Number(c.id))?'checked':''}><span><b>${esc(c.numero)}</b><small class="rt-shipment-container">${esc(c.contenedor?'Cont. '+c.contenedor:'Sin contenedor')}</small>${etaDay(c.eta)?`<small>ETA ${shortEta(etaDay(c.eta).iso)}</small>`:''}</span></label><div class="rt-shipment-dest"><b>${esc(c.estado||'Sin estado')}</b><small class="${c.ciudad?'':'rt-picker-warning'}">${esc(c.ciudad||'Ciudad pendiente')}</small><small class="${c.direccion?'':'rt-picker-warning'}">${esc(c.direccion||'Dirección pendiente')}</small></div><div class="rt-shipment-cbm"><b>${cbmField(c.cbm_confirmado??c.cbm_previsto)}</b><small>${c.cbm_confirmado==null?'Previsto':'Confirmado'}</small><small>${c.cbm_confirmado==null?'Recepción pendiente':'Previsto: '+cbmField(c.cbm_previsto)}</small></div><button type="button" class="btn btn-secondary btn-sm" data-rt-dest="${esc(c.id)}">Destino</button></article>`).join('')}</div>${pickerPager('mark',pickerMarkPage,markCount,marks.length,MARK_PAGE_SIZE,'etiquetas')}`:'<div class="rt-empty">Selecciona un cliente para ver sus shipping marks.</div>'}</section></div>`;
 }
 function pickerPanel(locked){
  return `<section class="rt-picker" id="rtPicker"><header class="rt-selection"><div class="rt-picker-title"><h3>Asignar envíos a una ruta</h3><span>Ruta: ${esc(routeName(routeId))}${locked?' · ejecución iniciada; selecciona otra salida':''}</span><b class="rt-picker-selected">${selected.size} seleccionados</b><small>Máximo ${ASSIGN_LIMIT} etiquetas por asignación</small></div><div class="rt-actions"><button type="button" class="btn btn-secondary" id="rtClear" ${!selected.size?'disabled':''}>Limpiar selección</button><button type="button" class="btn btn-primary" id="rtAssign" ${!routeId||!selected.size||locked||selected.size>ASSIGN_LIMIT?'disabled':''}>Asignar a esta ruta</button></div></header><div class="rt-picker-search"><label for="rtPickerSearch">Buscar cliente o shipping mark</label><input id="rtPickerSearch" type="search" value="${esc(pickerQuery)}" placeholder="Buscar cliente o shipping mark" autocomplete="off"></div><div id="rtPickerWorkspace">${pickerWorkspace()}</div><p class="rt-note rt-picker-help">Abre un cliente para seleccionar sus etiquetas. La selección se mantiene entre clientes y páginas; cambiar estado, contenedor o ciudad la limpia.</p></section>`;
 }
 function pickerScroll(){
  return {client:$('rtClientList')?.scrollTop||0,mark:$('rtShipmentList')?.scrollTop||0,top:$('rtPicker')?.getBoundingClientRect?.().top};
 }
 function restorePickerScroll(pos){
  if($('rtClientList'))$('rtClientList').scrollTop=pos.client||0;
  if($('rtShipmentList'))$('rtShipmentList').scrollTop=pos.mark||0;
 }
 function focusPicker(attr,value){
  [...document.querySelectorAll('['+attr+']')].find(el=>el.getAttribute(attr)===String(value))?.focus?.({preventScroll:true});
 }
 function refreshPicker(pos={client:0,mark:0}){
  const host=$('rtPickerWorkspace');if(!host)return;
  host.innerHTML=pickerWorkspace();bindPickerWorkspace();restorePickerScroll(pos);
 }
 function changeSelection(rows,checked,attr,value){
  const before=pickerScroll(),next=new Set(selected);
  for(const r of rows){const id=Number(r.id);if(checked)next.add(id);else next.delete(id);}
  if(next.size>ASSIGN_LIMIT){toast('Puedes seleccionar hasta '+ASSIGN_LIMIT+' shipping marks por asignación');refreshPicker(before);return;}
  selected=next;paint();restorePickerScroll(before);
  const after=$('rtPicker')?.getBoundingClientRect?.().top;
  if(Number.isFinite(before.top)&&Number.isFinite(after))window.scrollBy?.(0,after-before.top);
  if(attr)focusPicker(attr,value);else $('rtAll')?.focus?.({preventScroll:true});
 }
 function bindPickerWorkspace(){
  document.querySelectorAll('[data-rt-client]').forEach(b=>b.onclick=()=>{
   const pos=pickerScroll();pickerClient=b.dataset.rtClient;pickerMarkPage=1;refreshPicker({client:pos.client,mark:0});focusPicker('data-rt-client',pickerClient);
  });
  document.querySelectorAll('[data-rt-picker-page]').forEach(b=>b.onclick=()=>{
   const pos=pickerScroll();if(b.dataset.rtPickerPage==='client'){pickerPage=Number(b.dataset.page);pickerClient='';pickerMarkPage=1;refreshPicker();}else{pickerMarkPage=Number(b.dataset.page);refreshPicker({client:pos.client,mark:0});}
  });
  const marks=pickerModel().marks,all=$('rtAll');
  if(all){const some=marks.some(c=>selected.has(Number(c.id))),every=marks.length>0&&marks.every(c=>selected.has(Number(c.id)));all.indeterminate=some&&!every;all.addEventListener('change',e=>changeSelection(marks,e.target.checked));}
  document.querySelectorAll('[data-rt-select]').forEach(el=>el.onchange=()=>{const c=candidates.find(c=>Number(c.id)===Number(el.dataset.rtSelect));if(c)changeSelection([c],el.checked,'data-rt-select',el.dataset.rtSelect);});
  document.querySelectorAll('[data-rt-dest]').forEach(b=>b.onclick=()=>destination(candidates.find(c=>Number(c.id)===Number(b.dataset.rtDest))));
 }
 function bindPicker(){
  const input=$('rtPickerSearch');if(input)input.addEventListener('input',()=>{pickerQuery=input.value;pickerPage=1;pickerClient='';pickerMarkPage=1;refreshPicker();});
  bindPickerWorkspace();
 }
 function planner() {
  const rows=filtered();
  const locked=detail?.items.some(i=>!['pendiente','desasignada'].includes(i.estado));
  return `<section class="rt-panel" style="margin-top:20px"><h2>Planificar shipping marks</h2><p class="rt-note">Filtra por contenedor, destino y ciudad. Los envíos con secundarios se muestran por separado para no sumar dos veces el volumen. Completa ciudad y dirección antes de asignar.</p>
   <div class="rt-toolbar rt-planner-toolbar"><div class="field"><label for="rtContainer">Contenedor</label><select id="rtContainer"><option value="">Todos los contenedores</option>${options([...new Map(candidates.filter(c=>c.contenedor_id).map(c=>[c.contenedor_id,c])).values()],'contenedor_id','contenedor',containerId)}</select></div><div class="field"><label for="rtCity">Ciudad</label><input id="rtCity" value="${esc(city)}" placeholder="Buscar ciudad"></div><button class="btn btn-secondary" id="rtFilter">Aplicar filtros</button></div>
   ${mapPanel()}${stateTabs()}${arrivalPanel(rows)}${summary(selected.size?candidates.filter(c=>selected.has(Number(c.id))):rows,detail?.ruta.bloque_cbm,selected.size?'Estimación de los envíos seleccionados':'Estimación de carga')}${pickerPanel(locked)}</section>`;
 }
 function routeDetail() {
  if (!detail) return '<div class="rt-empty">Crea una ruta para comenzar a planificar.</div>';
  const r=detail.ruta, active=detail.items.filter(i=>i.estado!=='desasignada'), delivered=active.filter(i=>i.estado==='entregada').length;
  const alerts=detail.alertas.filter(a=>!a.resuelta_en);
  const planPendiente=!r.salida||!r.plazo, movimientos=['cargada','retirada','en_camino','entregada'];
  const puedeCompletar=active.every(i=>i.estado==='pendiente')||(planPendiente&&!active.some(i=>movimientos.includes(i.estado))&&!detail.historial.some(h=>movimientos.includes(h.accion)));
  const label=routeLabel(r),done=active.length>0&&active.length===delivered,needsTruck=puedeCompletar&&(!r.tipo_camion||!r.cantidad_camiones);
  const canDelete=manager()&&borrable(detail);
  const fields=[['Almacén',label.almacen||config.almacenes.find(a=>Number(a.id)===Number(r.almacen_id))?.nombre||'Sin definir'],['Salida',date(r.salida)],['Tiempo de ruta',r.dias_ruta?num(r.dias_ruta)+' días':'Sin definir'],['Fecha límite',date(r.plazo)],['Camiones',r.cantidad_camiones?[num(r.cantidad_camiones),r.tipo_camion].filter(Boolean).join(' · '):'Sin definir'],['Capacidad de bloque',num(r.bloque_cbm||5)+' m³']];
  return `<header class="rt-detail-head"><div><span class="rt-kicker">Salida #${esc(r.id)}</span><h2>${esc(displayRouteName(label))}</h2><div class="rt-detail-status"><span class="rt-pill ${done?'good':''}">${done?'Completada':'Abierta'}</span><span class="rt-pill">${delivered} / ${active.length} entregados</span></div></div></header>
   <div class="rt-detail-toolbar">${planPendiente||needsTruck?`<span class="rt-plan-badge" role="status">${routeIcon('alert')} Plan de transporte pendiente</span>`:''}<div class="rt-actions">${puedeCompletar?'<button class="btn btn-primary btn-sm" id="rtPlan">Completar plan de transporte</button>':''}${manager()?'<button class="btn btn-secondary btn-sm" id="rtRouteDeadline">Reprogramar plazo</button>':''}<button class="btn btn-secondary btn-sm" id="rtExport">Exportar manifiesto</button>${manager()?`<button type="button" class="btn btn-danger btn-sm" id="rtDeleteRoute" ${canDelete?'':'disabled title="Solo se pueden borrar salidas sin envíos asignados, movimientos ni alertas abiertas"'}>Borrar ruta</button>`:''}</div></div>
   ${manager()&&!canDelete?'<p class="rt-note rt-plan-hint">Solo puedes borrar rutas sin envíos asignados, movimientos ni alertas abiertas. Desasigna primero los envíos pendientes.</p>':''}
   ${planPendiente?'<p class="rt-note rt-plan-hint">Completa la salida y el plazo antes de cargar o iniciar entregas. Puedes confirmar recepción y registrar incidencias.</p>':''}
   <dl class="rt-detail-grid">${fields.map(([name,value])=>`<div><dt>${esc(name)}</dt><dd>${esc(value)}</dd></div>`).join('')}</dl>
   <section class="rt-detail-blocks"><h3>Bloques de entrega</h3>${active.length?summary(active.map(i=>({...i,estado:i.area_destino})),r.bloque_cbm,'Estimación de los envíos asignados'):`<div class="rt-empty rt-detail-empty">${routeIcon('box')}<span>No hay bloques con estos filtros.</span></div>`}</section>
   ${alerts.map(a=>`<div class="rt-alert"><b>${a.tipo==='no_llego'?'No llegó':'Entrega vencida'} · ${esc(a.numero)}</b><p>${date(a.creado_en)}</p>${manager()?`<button class="btn btn-secondary btn-sm" data-rt-alert="${a.id}">Resolver alerta</button>`:''}</div>`).join('')}
   ${active.map(i=>`<article class="rt-item"><div class="rt-item-head"><b>${esc(i.numero)} · ${esc(i.cliente)}</b>${pill(i.estado)}</div><p>${esc(i.area_destino||'')} · ${esc(i.ciudad||'')}<br>Contenedor: ${esc(i.contenedor||'Sin contenedor')}<br>${esc(i.direccion||'')} ${i.telefono?'<br>Contacto: '+esc(i.telefono):''}</p><p class="rt-note">${i.cbm_confirmado==null?'Recepción en Venezuela pendiente':num(i.cbm_confirmado)+' m³ recibidos en Venezuela'} · plazo ${date(i.plazo)} ${i.plazo_propio?'(individual)':'(de la ruta)'}</p><div class="rt-actions">${i.activo?`${i.cbm_confirmado==null&&['pendiente','no_llego','extraviada','novedad'].includes(i.estado)?`<button class="btn btn-secondary btn-sm" data-rt-receive="${i.id}">Confirmar recepción</button>`:''}<button class="btn btn-primary btn-sm" data-rt-status="${i.id}">Actualizar entrega</button>${manager()?`<button class="btn btn-secondary btn-sm" data-rt-deadline="${i.id}">Plazo individual</button>${i.estado==='pendiente'?`<button class="btn btn-secondary btn-sm" data-rt-remove="${i.id}">Desasignar</button>`:''}`:''}`:''}</div></article>`).join('')||''}
   <details style="margin-top:16px"><summary>Historial y alertas resueltas (${detail.historial.length})</summary><div class="rt-history">${detail.historial.map(h=>`<p><b>${esc(names[h.accion]||h.accion.replaceAll('_',' '))}</b> · ${esc(h.usuario||'Sistema')}<br>${esc(h.detalle)}<small class="rt-note"> · ${date(h.creado_en)}</small></p>`).join('')}${detail.alertas.filter(a=>a.resuelta_en).map(a=>`<p>Alerta de ${esc(a.numero)} resuelta: ${esc(a.resolucion)} · ${date(a.resuelta_en)}</p>`).join('')}</div></details>`;
 }
 function paint() {
  if(currentView!=='routes'||!$('page'))return;
  const routeScroll=$('rtRouteList')?.scrollTop||0, visibleRoutes=routeRows();
  blockDetails=new Map();
  $('page').innerHTML=`<div id="rtRoot"><header class="rt-head"><div><span class="rt-kicker">Logística · Venezuela</span><h1>Rutas de entrega</h1><p>${warehouse()?'Consulta y ejecuta las salidas de tu almacén.':'Organiza los envíos por zona y acompaña cada entrega.'}</p></div><div class="rt-actions"><button class="btn btn-secondary" id="rtRefresh">Actualizar</button>${manager()?'<button class="btn btn-secondary" id="rtConfig">Plantillas y almacenes</button><button class="btn btn-primary" id="rtNew">+ Nueva salida</button>':''}</div></header>
   <div class="rt-metrics">${[['route',routes.filter(r=>!r.completada).length,'Rutas abiertas'],['box',routes.reduce((n,r)=>n+Number(r.envios)-Number(r.entregados),0),'Entregas pendientes'],['alert',routes.reduce((n,r)=>n+Number(r.alertas),0),'Alertas por atender']].map(([icon,value,title])=>`<div class="rt-metric">${routeIcon(icon)}<div><strong>${num(value)}</strong><span>${title}</span></div></div>`).join('')}</div>
   ${warehouse()&&!config.almacenId?'<div class="rt-alert">Tu usuario todavía no tiene un almacén asignado. El administrador puede vincularlo desde Plantillas y almacenes.</div>':''}
   <div class="rt-layout"><aside class="rt-panel rt-salidas"><h2>Salidas programadas</h2><div class="rt-route-search"><label>${routeIcon('search')}<input type="search" id="rtRouteSearch" aria-label="Buscar salida" placeholder="Buscar salida…" autocomplete="off" value="${esc(routeQuery)}"></label><span id="rtRouteCount" class="rt-pill" aria-live="polite">${visibleRoutes.length} ${visibleRoutes.length===1?'ruta':'rutas'}</span></div><div class="rt-route-list" id="rtRouteList">${routeList(visibleRoutes)}</div></aside><section class="rt-panel rt-salida-detail">${routeDetail()}</section></div>${manager()?planner():''}</div>`;

  $('rtRefresh').onclick=load;
  $('rtConfig')?.addEventListener('click',configuration);$('rtNew')?.addEventListener('click',newRoute);
  wireRouteList();
  if($('rtRouteList'))$('rtRouteList').scrollTop=routeScroll;
  $('rtRouteSearch')?.addEventListener('input',e=>{routeQuery=e.target.value;refreshRouteList();});
  $('rtFilter')?.addEventListener('click',()=>applyFilters(state,true));
  document.querySelectorAll('[data-rt-state]').forEach(b=>b.onclick=()=>applyFilters(b.dataset.rtState));
  const map=$('rtMapPanel');if(map)map.addEventListener('toggle',()=>{if($('rtMapPanel')===map)mapOpen=map.open;});
  const arrivals=$('rtArrivalPanel');if(arrivals)arrivals.addEventListener('toggle',()=>{if($('rtArrivalPanel')===arrivals)arrivalOpen=arrivals.open;});
  document.querySelectorAll('[data-rt-map-state]').forEach(b=>{
   const choose=()=>applyFilters(b.dataset.rtMapState,false,true);
   b.onclick=choose;
   b.onkeydown=e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();choose();}};
  });
  document.querySelectorAll('[data-rt-map-reset]').forEach(b=>b.onclick=()=>applyFilters('',false,true));
  document.querySelectorAll('[data-rt-block]').forEach(b=>b.onclick=()=>showBlock(b.dataset.rtBlock,b));
  bindPicker();
  $('rtClear')?.addEventListener('click',()=>{const pos=pickerScroll();selected.clear();paint();restorePickerScroll(pos);const after=$('rtPicker')?.getBoundingClientRect?.().top;if(Number.isFinite(pos.top)&&Number.isFinite(after))window.scrollBy?.(0,after-pos.top);});
  $('rtAssign')?.addEventListener('click',async e=>{e.target.disabled=true;try{await send('/'+routeId+'/asignaciones',{etiquetaIds:[...selected]});selected.clear();await load();toast('Shipping marks asignados');}catch(err){toast(err.message);e.target.disabled=false;}});

  const bindings=[['receive',receive],['status',status],['deadline',i=>deadline(i)],['remove',remove]];
  for(const [attr,fn] of bindings) document.querySelectorAll(`[data-rt-${attr}]`).forEach(b=>b.onclick=()=>fn(detail.items.find(i=>Number(i.id)===Number(b.getAttribute('data-rt-'+attr)))));
  $('rtRouteDeadline')?.addEventListener('click',()=>deadline());$('rtPlan')?.addEventListener('click',()=>planRoute());
  document.querySelectorAll('[data-rt-alert]').forEach(b=>b.onclick=()=>reasonModal('Resolver alerta',motivo=>send('/alertas/'+b.dataset.rtAlert+'/resolver',{motivo},'PUT')));
  $('rtDeleteRoute')?.addEventListener('click',deleteRoute);
  $('rtExport')?.addEventListener('click',()=>downloadCsv('ruta-'+detail.ruta.id+'.csv',[['Shipping mark','Contenedor','Cliente','Teléfono','Estado','Ciudad','Dirección','CBM recibido','Entrega','Plazo Venezuela'],...detail.items.filter(i=>i.estado!=='desasignada').map(i=>[i.numero,i.contenedor||'',i.cliente,i.telefono||'',i.area_destino,i.ciudad,i.direccion,i.cbm_confirmado??'',names[i.estado],date(i.plazo)])]));
 }
 function modal(title,body,save,label='Guardar',danger=false) {
  openModal(esc(title),body,'<button class="btn btn-secondary" id="modalCancel">Cancelar</button><button class="btn '+(danger?'btn-danger':'btn-primary')+'" id="rtSave">'+label+'</button>');
  $('modalCancel').onclick=closeModal;
  $('rtSave').onclick=async()=>{const button=$('rtSave');button.disabled=true;try{await save();closeModal();await load();toast(danger?'Ruta borrada':'Cambios guardados');}catch(e){toast(e.message);button.disabled=false;}};
 }
 function borrable(d){
  return !!d&&d.items.every(i=>i.estado==='desasignada'&&!i.activo)&&d.alertas.every(a=>a.resuelta_en)&&!d.historial.some(h=>['cargada','retirada','en_camino','entregada'].includes(h.accion));
 }
 function deleteRoute(){
  if(!manager()||!borrable(detail))return;
  const r=detail.ruta, name=displayRouteName(routeLabel(r));
  modal('Borrar ruta',`<p>¿Borrar la salida <b>#${esc(r.id)} · ${esc(name)}</b>?</p><p class="rt-note">Dejará de aparecer en las salidas programadas. Se conservan las etiquetas, recepciones y el historial de la ruta. Las rutas en ejecución o con entregas no se pueden borrar.</p>${field('rtDeleteReason','Motivo (opcional)','','text','maxlength="1000"')}`,async()=>{
   await send('/'+r.id,{motivo:$('rtDeleteReason')?.value?.trim()||'Borrado desde el panel'},'DELETE');
   if(Number(routeId)===Number(r.id)){routeId=null;routeQuery='';selected.clear();}
  },'Sí, borrar ruta',true);
 }
 function reasonModal(title,fn) {modal(title,field('rtReason','Motivo / resolución','','text','maxlength="1000"'),()=>fn($('rtReason').value));}
 function destination(c) {
  modal('Destino · '+c.numero,`<p class="rt-note">Este destino pertenece únicamente a este shipping mark.</p><div class="form-grid">${selectField('rtDestState','Estado',[['','Selecciona'],...VENEZUELA_STATES.map(s=>[s,s])],c.estado||'')}${field('rtDestCity','Ciudad',c.ciudad||'','text','maxlength="120"')}${field('rtDestAddress','Dirección de entrega',c.direccion||'','text','maxlength="500"')}</div>`,()=>send('/destinos/'+c.id,{estado:$('rtDestState').value,ciudad:$('rtDestCity').value,direccion:$('rtDestAddress').value},'PUT'));
 }
 function configuration() {
  openModal('Plantillas y almacenes',`<p class="rt-note">Las plantillas definen zonas. Cada salida puede usar un camión distinto y repetir la zona.</p><h3>Plantillas de ruta</h3>${config.plantillas.map(p=>`<p><b>${esc(p.nombre)}</b> · ${esc(p.estados.join(', '))} <button class="btn btn-secondary btn-sm" data-rt-template-remove="${p.id}">Borrar</button></p>`).join('')||'<p>Sin plantillas.</p>'}<button class="btn btn-primary" id="rtTemplate">+ Crear plantilla</button><h3>Almacenes Venezuela</h3>${config.almacenes.map(a=>`<p>${esc(a.nombre)}</p>`).join('')||'<p>Sin almacenes.</p>'}${me()?.role==='admin'?'<button class="btn btn-secondary" id="rtWarehouse">+ Crear almacén</button><h3>Asignar usuarios de almacén</h3><p class="rt-note">Crea primero el usuario con rol Almacén desde Usuarios.</p>'+config.usuarios.map(u=>`<p>${esc(u.nombre)} · ${esc(config.almacenes.find(a=>a.id===u.almacen_id)?.nombre||'Sin asignación')} <button class="btn btn-secondary btn-sm" data-rt-user="${u.id}" ${!u.activo?'disabled':''}>Asignar</button></p>`).join(''):''}`,'<button class="btn btn-secondary" id="modalCancel">Cerrar</button>');
  $('modalCancel').onclick=closeModal;
  document.querySelectorAll('[data-rt-template-remove]').forEach(b=>b.onclick=()=>modal('Borrar plantilla','<p>Confirma el borrado de la plantilla no utilizada. Las rutas históricas se conservan.</p>',()=>send('/plantillas/'+b.dataset.rtTemplateRemove,{},'DELETE'),'Borrar'));
  $('rtTemplate').onclick=()=>modal('Nueva plantilla',`${field('rtTemplateName','Nombre de zona','','text','placeholder="Ej. Miranda" maxlength="120"')}<p>Estados atendidos</p><div class="rt-checks">${VENEZUELA_STATES.map(s=>`<label><input type="checkbox" name="rtZone" value="${esc(s)}">${esc(s)}</label>`).join('')}</div>`,()=>send('/plantillas',{nombre:$('rtTemplateName').value,estados:[...document.querySelectorAll('[name=rtZone]:checked')].map(e=>e.value)}));
  $('rtWarehouse')?.addEventListener('click',()=>modal('Nuevo almacén Venezuela',field('rtWarehouseName','Nombre','','text','maxlength="120"'),()=>send('/almacenes',{nombre:$('rtWarehouseName').value})));
  document.querySelectorAll('[data-rt-user]').forEach(b=>b.onclick=()=>modal('Asignar almacén',`<div class="field"><label for="rtUserWarehouse">Almacén</label><select id="rtUserWarehouse"><option value="">Selecciona</option>${options(config.almacenes,'id','nombre',config.usuarios.find(u=>u.id===Number(b.dataset.rtUser))?.almacen_id)}</select></div>`,()=>send('/usuarios/'+b.dataset.rtUser+'/almacen',{almacenId:$('rtUserWarehouse').value},'PUT')));
 }
 function newRoute() {
  modal('Nueva ruta de entrega',`<div class="form-grid"><div class="field"><label for="rtTemplateId">Plantilla / zona (opcional)</label><select id="rtTemplateId"><option value="">Sin plantilla</option>${options(config.plantillas,'id','nombre')}</select></div><div class="field"><label for="rtWarehouseId">Almacén responsable (opcional)</label><select id="rtWarehouseId"><option value="">Automático si existe uno solo</option>${options(config.almacenes,'id','nombre',config.almacenes.length===1?config.almacenes[0].id:'')}</select></div>${field('rtName','Nombre (opcional)','','text','placeholder="Ej. Ruta Andes" maxlength="150"')}${field('rtCapacity','Capacidad de bloque para planificar (m³)','5','number','min="0.0001" step="0.0001"')}</div><div class="rt-alert"><b>Planificación y transporte en dos pasos</b><p>El almacén responsable completará salida, días, plazo, tipo y cantidad de camiones antes de organizar la entrega. Si todavía no hay almacén asignado, la ruta no aparecerá en su panel hasta vincularlo.</p></div><p class="rt-note">Puedes crear el borrador y seleccionar los envíos sin definir todavía el transporte. Los bloques no mezclan contenedores o destinos y permiten restos.</p>`,async()=>{const r=await send('',{plantillaId:$('rtTemplateId').value,almacenId:$('rtWarehouseId').value,nombre:$('rtName').value,bloqueCbm:$('rtCapacity').value});routeId=r.id;routeQuery='';},'Crear ruta');
 }
 function explicitPlanDeadline(r){
  if(!r.plazo)return '';
  const computed=r.salida&&r.dias_ruta?Date.parse(r.salida)+Number(r.dias_ruta)*86400000:null;
  return computed!==null&&computed===Date.parse(r.plazo)?'':localInput(r.plazo);
 }
 function planRoute(){
  const r=detail.ruta;
  modal('Completar plan de transporte',`<p class="rt-note">Registra la información de salida del almacén responsable. Administración puede revisar y ajustar el plan antes de los movimientos.</p><div class="form-grid">${manager()?`<div class="field"><label for="rtPlanWarehouse">Almacén</label><select id="rtPlanWarehouse"><option value="">Sin definir</option>${options(config.almacenes,'id','nombre',r.almacen_id)}</select></div>${field('rtPlanCapacity','Capacidad de bloque (m³)',r.bloque_cbm||5,'number','min="0.0001" step="0.0001"')}`:''}${field('rtPlanDeparture','Salida · hora Venezuela',localInput(r.salida),'datetime-local')}${field('rtPlanDays','Días de ruta',r.dias_ruta??'','number','min="1" max="365"')}${field('rtPlanDeadline','Límite específico (opcional)',explicitPlanDeadline(r),'datetime-local')}${selectField('rtPlanTruck','Tipo de camión',[['','Por definir'],['NPR','NPR'],['750','750'],['600','600']],r.tipo_camion||'')}${field('rtPlanTruckCount','Cantidad de camiones',r.cantidad_camiones??'','number','min="1" max="1000" step="1"')}</div><p class="rt-note">Si indicas un límite específico, se utiliza ese plazo. Si lo dejas vacío y completas salida y días, se calcula automáticamente; si faltan esos datos se conserva el límite previo, si existe. Completa la salida y el plazo antes de cargar o iniciar entregas.</p>`,()=>send('/'+r.id+'/plan',{almacenId:$('rtPlanWarehouse')?.value,salida:$('rtPlanDeparture').value?instant($('rtPlanDeparture').value):null,diasRuta:$('rtPlanDays').value,plazo:$('rtPlanDeadline').value?instant($('rtPlanDeadline').value):null,bloqueCbm:$('rtPlanCapacity')?.value,tipoCamion:$('rtPlanTruck').value,cantidadCamiones:$('rtPlanTruckCount').value},'PUT'),'Guardar plan');
 }
 function receive(i) {modal('Recepción Venezuela · '+i.numero,`<p class="rt-note">Confirma el volumen real recibido en el almacén responsable de esta ruta. No se copia el CBM estimado automáticamente.</p>${field('rtCbm','CBM recibido','','number','min="0" max="1000000" step="0.001"')}`,()=>send('/items/'+i.id+'/recepcion',{cbm:$('rtCbm').value}),'Confirmar recepción');}
 function status(i) {
  modal('Entrega · '+i.numero,`${selectField('rtStatus','Nuevo estado',(next[i.estado]||[]).map(s=>[s,names[s]]),(next[i.estado]||[])[0])}${field('rtStatusNote','Observaciones / incidencia','','text','maxlength="1000"')}<p class="rt-note">Las incidencias requieren una explicación. Para cargar, retirar, trasladar o entregar debes confirmar la recepción en Venezuela y completar la salida y el plazo de la ruta.</p>`,()=>send('/items/'+i.id+'/estado',{estado:$('rtStatus').value,nota:$('rtStatusNote').value,version:i.version},'PUT'));
 }
 function deadline(i=null) {
  modal(i?'Plazo individual · '+i.numero:'Reprogramar plazo de la ruta',`${field('rtDue','Fecha y hora límite · Venezuela',localInput(i?i.plazo:detail.ruta.plazo),'datetime-local')}${i?'<label class="check-row"><input type="checkbox" id="rtInherit">Usar nuevamente el plazo de la ruta</label>':'<p class="rt-note">Se actualizan solo los envíos que heredan el plazo; se conservan los ajustes individuales.</p>'}${field('rtReason','Motivo','','text','maxlength="1000"')}`,()=>send(i?'/items/'+i.id+'/plazo':'/'+detail.ruta.id+'/plazo',{plazo:i&&$('rtInherit').checked?null:instant($('rtDue').value),motivo:$('rtReason').value},'PUT'));
 }
 function remove(i) {reasonModal('Desasignar · '+i.numero,motivo=>send('/items/'+i.id,{motivo},'DELETE'));}
 // Solo actualiza fuera de formularios: la tarea del servidor genera alertas aunque el panel esté cerrado.
 setInterval(()=>{if(currentView==='routes'&&session?.token&&document.visibilityState==='visible'&&!$('modal')?.classList.contains('show')&&!selected.size&&!document.activeElement?.closest('#rtRoot input,#rtRoot select,#rtRoot [data-rt-state],#rtRoot [data-rt-route],#rtRoot [data-rt-block],#rtMapPanel summary,#rtMapPanel [role=button],#rtMapPanel button,#rtPicker button'))load();},60000);
})();
