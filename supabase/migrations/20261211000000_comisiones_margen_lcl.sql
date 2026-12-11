-- LCL: 5 % del margen sobre un costo fijo de $480/m³. No altera pagos ni FCL.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE public.comisiones ADD COLUMN IF NOT EXISTS costo_base_cbm NUMERIC(10,2);
CREATE OR REPLACE FUNCTION public.comision_recepcion_etiqueta() RETURNS trigger
LANGUAGE plpgsql SET search_path=public AS $$
DECLARE
 anterior public.comisiones%ROWTYPE;
 asesor INTEGER;
 tarifa NUMERIC;
 flete NUMERIC;
 margen NUMERIC;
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
 margen := COALESCE(NEW.cbm_real_china,0)*GREATEST(tarifa-480,0);
 IF NEW.cbm_real_china>0 AND tarifa>0 AND flete>0 AND asesor IS NOT NULL THEN
  INSERT INTO comisiones(origen,etiqueta_id,etiqueta_numero,asesora_id,cliente_id,cbm_recibido,tarifa_cbm,
    base,regla,tasa,monto,estado,fecha_devengo,costo_base_cbm)
  VALUES('almacen',NEW.id,NEW.numero,asesor,NEW.cliente_id,NEW.cbm_real_china,tarifa,
    ROUND(margen,3),'lcl_etiqueta',5,ROUND(margen*.05,2),'pendiente',
    COALESCE((to_jsonb(NEW)->>'fecha_llegada_china')::date,NEW.fecha_actualizacion::date,NEW.fecha_creacion::date,CURRENT_DATE),480)
  ON CONFLICT(etiqueta_id) WHERE etiqueta_id IS NOT NULL DO UPDATE SET
    etiqueta_numero=EXCLUDED.etiqueta_numero,asesora_id=EXCLUDED.asesora_id,cliente_id=EXCLUDED.cliente_id,
    cbm_recibido=EXCLUDED.cbm_recibido,tarifa_cbm=EXCLUDED.tarifa_cbm,base=EXCLUDED.base,costo_base_cbm=EXCLUDED.costo_base_cbm,
    regla=EXCLUDED.regla,tasa=EXCLUDED.tasa,monto=EXCLUDED.monto,estado='pendiente'
  WHERE comisiones.estado<>'pagada';
 ELSE
  UPDATE comisiones SET estado='anulada' WHERE etiqueta_id=NEW.id AND estado='pendiente';
 END IF;
 RETURN NEW;
END;
$$;

-- Solo pendientes por recepción: conserva identidad, asesor, fechas y estado.
UPDATE public.comisiones m SET
 cbm_recibido=e.cbm_real_china,tarifa_cbm=COALESCE(e.tarifa_lcl_usd_cbm,660),costo_base_cbm=480,
 base=ROUND(e.cbm_real_china*GREATEST(COALESCE(e.tarifa_lcl_usd_cbm,660)-480,0),3),
 monto=ROUND(e.cbm_real_china*GREATEST(COALESCE(e.tarifa_lcl_usd_cbm,660)-480,0)*.05,2)
FROM public.etiquetas e
WHERE m.etiqueta_id=e.id AND m.origen='almacen' AND m.regla='lcl_etiqueta' AND m.estado='pendiente';
COMMIT;
