const {test}=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('playwright');

test('etiquetas por asesor: asignación, grupos, filtros, CSV y permisos',async()=>{
 const app=express();app.use(express.static(path.join(__dirname,'../public')));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 let browser;
 try{
  browser=await chromium.launch({channel:process.env.TEST_BROWSER_CHANNEL||'msedge',headless:true});
  const page=await browser.newPage({viewport:{width:1440,height:1000}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const fixture={users:[{id:'u1',name:'Admin',role:'admin',active:true},...['Anterior','Actual','Inactivo','Sin etiquetas'].map((name,i)=>({id:'u'+(i+2),name,role:'asesora',active:i!==2}))],clients:[{id:'c1',name:'Cliente reasignado',advisorId:'u3'},{id:'c2',name:'Sin asesor',advisorId:''}],labels:[
   {id:'l1',number:'MARCA-001',advisorId:'u2'},
   {id:'l2',number:'MARCA-001-1',advisorId:'u3',parentLabelId:'l1'},
   {id:'l3',number:'MARCA-001-2',advisorId:'u2',parentLabelId:'l1'},
   {id:'l4',number:'MARCA-004',advisorId:'',status:'transit'},
   {id:'l5',number:'MARCA-005',advisorId:'u4'},
   {id:'l6',number:'MARCA-006',advisorId:'',clientId:'c2'}
  ].map(l=>({clientId:'c1',status:'prep',boxesPacking:1,boxesChina:1,cbmChina:1,createdAt:'2026-12-01',...l})),containers:[],history:[],complaints:[],teamNotes:[],reminders:[]};
  await page.route('**/api/**',route=>{
   const pathname=new URL(route.request().url()).pathname;
   const data=pathname==='/api/bootstrap'?fixture:pathname==='/api/comisiones'?{items:[],totals:{generated:0,pending:0,paid:0},byClient:[],byAdvisor:[],byType:[]}:pathname==='/api/comisiones/reglas'?{global:{type:'porcentaje_flete',value:10},advisors:[]}:[];
   return route.fulfill({json:data});
  });
  await page.goto('http://127.0.0.1:'+server.address().port);
  await page.evaluate(async()=>{session={userId:'u1',token:'fixture'};await loadRemote();mount();currentView='labels';renderView()});
  assert.equal(await page.locator('[data-label-advisor="u2"]').innerText(),'Anterior · 2');
  assert.equal(await page.locator('[data-label-advisor="u3"]').innerText(),'Actual · 2');
  assert.equal(await page.locator('[data-label-advisor="u4"]').innerText(),'Inactivo (inactivo) · 1');
  assert.equal(await page.locator('[data-label-advisor="u5"]').innerText(),'Sin etiquetas · 0');
  assert.equal(await page.locator('[data-label-advisor="unassigned"]').innerText(),'Sin asesor asignado · 1');
  await page.locator('[data-label-advisor="u3"]').click();
  assert.equal(await page.locator('#labelAdvisorFilter').inputValue(),'u3');
  assert(await page.locator('#labelGroupByAdvisor').isChecked());
  let content=await page.locator('#labelSearchResults').innerText();
  assert(content.includes('MARCA-001-1'));assert(content.includes('MARCA-004'));assert(!content.includes('MARCA-001-2'));
  await page.locator('[data-lf="transit"]').click();
  assert.equal(await page.locator('#labelSearchResults .cx-label').count(),1);
  const [download]=await Promise.all([page.waitForEvent('download'),page.locator('[data-export="labels"]').click()]);
  const csv=fs.readFileSync(await download.path(),'utf8');assert(csv.includes('MARCA-004'));assert(!csv.includes('MARCA-001'));
  await page.locator('[data-lf="all"]').click();
  await page.locator('#labelPageSearch').fill('001-1');
  assert.equal(await page.locator('#labelSearchResults .cx-label').count(),1);
  assert.match(await page.locator('#cxEyebrow').innerText(),/^1 shipping marks/i);
  await page.locator('#labelPageSearch').fill('');
  await page.locator('#labelAdvisorFilter').selectOption('');
  assert.equal(await page.locator('#labelSearchResults section').count(),4);
  assert.equal(await page.locator('#labelSearchResults [data-action="label-view"]').count(),6);
  await page.locator('#labelGroupByAdvisor').uncheck();
  assert.equal(await page.locator('#labelSearchResults section').count(),0);
  await page.locator('#labelAdvisorFilter').selectOption('u5');
  assert.match(await page.locator('#labelSearchResults').innerText(),/No hay shipping marks/);
  await page.locator('#labelAdvisorFilter').selectOption('');
  await page.locator('#labelGroupByAdvisor').check();
  await page.setViewportSize({width:390,height:844});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'sin desbordamiento móvil');
  const dir=path.join(__dirname,'../scratch/etiquetas-asesor');fs.mkdirSync(dir,{recursive:true});
  await page.screenshot({path:path.join(dir,'movil.png'),fullPage:true});
  await page.setViewportSize({width:1440,height:1000});
  await page.screenshot({path:path.join(dir,'escritorio.png'),fullPage:true});
  await page.evaluate(()=>{currentView='commissions';renderView()});
  await page.waitForSelector('#comExport');
  assert.match(await page.locator('#page').innerText(),/LCL genera una comisión al registrar m³ reales recibidos/);
  await page.evaluate(()=>{session.userId='u3';currentView='labels';mount()});
  assert.equal(await page.locator('#labelAdvisorFilter').count(),0);
  assert.equal(await page.locator('#labelGroupByAdvisor').count(),0);
  assert.equal(await page.locator('#labelSearchResults section').count(),0);
  assert.deepEqual(errors,[]);
 }finally{if(browser)await browser.close();await new Promise(resolve=>server.close(resolve));}
});
