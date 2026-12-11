-- Agenciamiento $100, carga $50, ambos $150. Conserva los códigos internos y pagos históricos.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE public.fcl_emisiones DROP CONSTRAINT IF EXISTS fcl_emisiones_comision_carga_check;
ALTER TABLE public.fcl_emisiones DROP CONSTRAINT IF EXISTS fcl_emisiones_comision_nacionalizacion_check;
-- Se admiten los importes anteriores para conservar las emisiones pagadas o anuladas.
ALTER TABLE public.fcl_emisiones ADD CONSTRAINT fcl_emisiones_comision_carga_check CHECK(comision_carga IN (0,50,100));
ALTER TABLE public.fcl_emisiones ADD CONSTRAINT fcl_emisiones_comision_nacionalizacion_check CHECK(comision_nacionalizacion IN (0,50,100));
UPDATE public.fcl_emisiones e SET
 comision_carga=CASE WHEN m.regla='fcl_nacionalizacion' THEN 0 ELSE 50 END,
 comision_nacionalizacion=CASE WHEN m.regla='fcl_carga' THEN 0 ELSE 100 END
FROM public.comisiones m JOIN public.facturas f ON f.id=m.factura_id
WHERE e.factura_id=m.factura_id AND e.vigente=TRUE AND f.estado='emitida'
 AND m.estado='pendiente' AND m.regla IN ('fcl_carga','fcl_nacionalizacion','fcl_ambos');
UPDATE public.comisiones m SET tasa=CASE m.regla WHEN 'fcl_carga' THEN 50 WHEN 'fcl_nacionalizacion' THEN 100 ELSE 150 END,
 monto=CASE m.regla WHEN 'fcl_carga' THEN 50 WHEN 'fcl_nacionalizacion' THEN 100 ELSE 150 END
FROM public.facturas f WHERE f.id=m.factura_id AND f.estado='emitida' AND m.estado='pendiente'
 AND m.regla IN ('fcl_carga','fcl_nacionalizacion','fcl_ambos');
COMMIT;
