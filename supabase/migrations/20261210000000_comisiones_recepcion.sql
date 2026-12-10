-- LCL se devenga al registrar volumen real recibido, independientemente de la factura.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE public.comisiones ALTER COLUMN factura_id DROP NOT NULL;
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS origen TEXT NOT NULL DEFAULT 'factura';
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS etiqueta_id INTEGER REFERENCES public.etiquetas(id) ON DELETE SET NULL;
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS etiqueta_numero TEXT;
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS cbm_recibido NUMERIC(12,3);
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS tarifa_cbm NUMERIC(10,2);
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS fecha_devengo DATE;

-- Conserva importes y pagos históricos; enlaza una comisión LCL vigente por etiqueta.
UPDATE public.comisiones m SET origen='almacen',etiqueta_id=i.etiqueta_id,
 etiqueta_numero=e.numero,cbm_recibido=i.cbm,tarifa_cbm=i.tarifa_maritima,fecha_devengo=f.fecha_factura
FROM public.factura_items i JOIN public.etiquetas e ON e.id=i.etiqueta_id
 JOIN public.facturas f ON f.id=i.factura_id
WHERE m.factura_item_id=i.id AND m.regla='lcl_etiqueta' AND m.origen='factura'
 AND m.estado IN ('pendiente','pagada') AND f.estado='emitida';
CREATE UNIQUE INDEX IF NOT EXISTS idx_comisiones_etiqueta ON public.comisiones(etiqueta_id) WHERE etiqueta_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.comision_recepcion_etiqueta() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
 anterior public.comisiones%ROWTYPE;
 asesor INTEGER;
 tarifa NUMERIC;
 flete NUMERIC;
BEGIN
 SELECT * INTO anterior FROM comisiones WHERE etiqueta_id=OLD.id FOR UPDATE;
 IF TG_OP='DELETE' THEN
  UPDATE comisiones SET estado='anulada' WHERE etiqueta_id=OLD.id AND estado='pendiente';
  RETURN OLD;
 END IF;
 tarifa := COALESCE(NEW.tarifa_lcl_usd_cbm,660);
 IF anterior.estado='pagada' THEN
  IF COALESCE(NEW.cbm_real_china,0) IS DISTINCT FROM COALESCE(OLD.cbm_real_china,0)
    OR tarifa IS DISTINCT FROM COALESCE(OLD.tarifa_lcl_usd_cbm,660) THEN
   RAISE EXCEPTION 'Comisiones: esta etiqueta tiene una comisión pagada; no se puede cambiar su volumen recibido o tarifa' USING ERRCODE='23514';
  END IF;
  RETURN NEW;
 END IF;
 SELECT COALESCE(NEW.asesora_id,c.asesora_id) INTO asesor FROM clientes c WHERE c.id=NEW.cliente_id;
 flete := ROUND(COALESCE(NEW.cbm_real_china,0)*tarifa,2);
 IF NEW.cbm_real_china>0 AND tarifa>0 AND flete>0 AND asesor IS NOT NULL THEN
  INSERT INTO comisiones(origen,etiqueta_id,etiqueta_numero,asesora_id,cliente_id,cbm_recibido,tarifa_cbm,
    base,regla,tasa,monto,estado,fecha_devengo)
  VALUES('almacen',NEW.id,NEW.numero,asesor,NEW.cliente_id,NEW.cbm_real_china,tarifa,
    flete,'lcl_etiqueta',5,ROUND(flete*.05,2),'pendiente',
    COALESCE((to_jsonb(NEW)->>'fecha_llegada_china')::date,NEW.fecha_actualizacion::date,NEW.fecha_creacion::date,CURRENT_DATE))
  ON CONFLICT(etiqueta_id) WHERE etiqueta_id IS NOT NULL DO UPDATE SET
    etiqueta_numero=EXCLUDED.etiqueta_numero,asesora_id=EXCLUDED.asesora_id,cliente_id=EXCLUDED.cliente_id,
    cbm_recibido=EXCLUDED.cbm_recibido,tarifa_cbm=EXCLUDED.tarifa_cbm,base=EXCLUDED.base,
    regla=EXCLUDED.regla,tasa=EXCLUDED.tasa,monto=EXCLUDED.monto,estado='pendiente'
  WHERE comisiones.estado<>'pagada';
 ELSE
  UPDATE comisiones SET estado='anulada' WHERE etiqueta_id=NEW.id AND estado='pendiente';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS comision_recepcion_etiqueta_trigger ON public.etiquetas;
CREATE TRIGGER comision_recepcion_etiqueta_trigger AFTER INSERT OR UPDATE OF cbm_real_china,tarifa_lcl_usd_cbm,asesora_id,cliente_id,numero
 ON public.etiquetas FOR EACH ROW EXECUTE FUNCTION public.comision_recepcion_etiqueta();
DROP TRIGGER IF EXISTS comision_borrado_etiqueta_trigger ON public.etiquetas;
CREATE TRIGGER comision_borrado_etiqueta_trigger BEFORE DELETE ON public.etiquetas
 FOR EACH ROW EXECUTE FUNCTION public.comision_recepcion_etiqueta();

-- Durante el despliegue, una instancia anterior no debe volver a generar la misma comisión al facturar.
CREATE OR REPLACE FUNCTION public.evitar_comision_lcl_por_factura() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
BEGIN
 IF NEW.regla='lcl_etiqueta' AND NEW.origen='factura' THEN
  IF EXISTS(SELECT 1 FROM comisiones m JOIN factura_items i ON i.etiqueta_id=m.etiqueta_id
    WHERE i.id=NEW.factura_item_id AND m.origen='almacen') THEN RETURN NULL; END IF;
  RAISE EXCEPTION 'Comisiones: LCL se genera por recepción en almacén, no por factura' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS evitar_comision_lcl_por_factura_trigger ON public.comisiones;
CREATE TRIGGER evitar_comision_lcl_por_factura_trigger BEFORE INSERT ON public.comisiones
 FOR EACH ROW EXECUTE FUNCTION public.evitar_comision_lcl_por_factura();

-- Recupera las recepciones existentes sin cambiar volumen, tarifa, fechas ni pagos.
UPDATE public.etiquetas SET cbm_real_china=cbm_real_china WHERE cbm_real_china>0;
COMMIT;
