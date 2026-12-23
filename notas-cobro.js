// Cálculos de nota por cliente/contenedor. Los centavos y diezmilésimas se suman como enteros.
const dinero = v => Math.round((Number(v) + Number.EPSILON) * 100);
const volumen = v => Math.round((Number(v) + Number.EPSILON) * 10000);
function notaImportes(items, excepcion = null) {
  const cbm = items.reduce((s, i) => s + volumen(i.cbm), 0);
  const flete = items.reduce((s, i) => s + dinero(i.fleteRecibido ?? i.cbm * i.tarifaMaritima), 0);
  const monto = items.reduce((s, i) => s + dinero(i.monto), 0);
  const ajuste = cbm < 1250 ? Math.max(0, 10000 - flete) : 0;
  let minimo = ajuste;
  if (excepcion != null) {
    if (!String(excepcion.motivo || '').trim() || !Number.isFinite(excepcion.ajuste) || excepcion.ajuste < 0 || dinero(excepcion.ajuste) > ajuste)
      throw new Error('El ajuste excepcional debe estar entre cero y el mínimo calculado y requiere motivo');
    minimo = dinero(excepcion.ajuste);
  }
  return {cbm: cbm / 10000, flete: flete / 100, minimo: minimo / 100, minimoOriginal: ajuste / 100, total: (monto + minimo) / 100};
}
const salidaConfirmada = (c, hoy) => Boolean(c?.fecha_salida && c.fecha_salida <= hoy && ['transit','ve','done','closed'].includes(c.estado));
module.exports = {notaImportes, salidaConfirmada};
