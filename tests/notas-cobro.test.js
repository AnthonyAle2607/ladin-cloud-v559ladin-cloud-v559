const {notaImportes,salidaConfirmada}=require('../notas-cobro');
const assert=require('node:assert/strict');
const test=require('node:test');
const linea=(cbm, tarifaMaritima=630, maquinaria=0)=>({cbm,tarifaMaritima,monto:Math.round(cbm*tarifaMaritima*100)/100+maquinaria});
test('mínimo una vez consolidado',()=>{assert.equal(notaImportes(Array.from({length:5},()=>linea(.02))).total,100); assert.equal(notaImportes([linea(.02)]).total,100)});
test('límite exacto, precisión cuatro y maquinaria fija fuera del mínimo',()=>{assert.equal(notaImportes([linea(.125)]).total,78.75); assert.equal(notaImportes([linea(.1234)]).flete,77.74); assert.equal(notaImportes([linea(1,630,1000)]).total,1630); assert.equal(notaImportes([linea(.02,630,1000)]).total,1100)});
test('excepción con motivo',()=>{assert.equal(notaImportes([linea(.02)],{ajuste:0,motivo:'acordado'}).total,12.6); assert.throws(()=>notaImportes([linea(.02)],{ajuste:0,motivo:''})); assert.throws(()=>notaImportes([linea(.02)],{ajuste:110,motivo:'error'}))});
test('salida real no ETA ni futura',()=>{assert.equal(salidaConfirmada({estado:'transit',fecha_salida:'2026-12-22'},'2026-12-23'),true);for (const c of [{estado:'prep',fecha_salida:'2026-12-22'},{estado:'transit',fecha_salida:'2026-12-24'},{estado:'transit',fecha_estimada:'2026-12-22'}]) assert.equal(salidaConfirmada(c,'2026-12-23'),false)});

test('extra fijo y maquinaria se agregan una sola vez por línea y no cubren el mínimo de flete',()=>{const line={...linea(.02,630,1000),extra:45,monto:1057.6}; const imp=notaImportes([line]); assert.equal(imp.flete,12.6); assert.equal(imp.minimo,87.4); assert.equal(imp.total,1145); assert.equal(notaImportes([{...linea(1,630,1000),extra:45,monto:1675}]).total,1675)});
