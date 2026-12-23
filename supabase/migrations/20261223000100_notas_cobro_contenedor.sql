-- Notas de cobro: las facturas existentes conservan sus totales y tipo original.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
ALTER TABLE public.etiquetas ADD COLUMN IF NOT EXISTS maquinaria_usd NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK(maquinaria_usd>=0);
ALTER TABLE public.factura_items ADD COLUMN IF NOT EXISTS maquinaria_usd NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK(maquinaria_usd>=0);
ALTER TABLE public.facturas ADD COLUMN IF NOT EXISTS contenedor_id INTEGER REFERENCES public.contenedores(id) ON DELETE RESTRICT;
ALTER TABLE public.facturas ADD COLUMN IF NOT EXISTS contenedor_numero VARCHAR(100);
ALTER TABLE public.facturas ADD COLUMN IF NOT EXISTS nota_sent_at TIMESTAMP;
ALTER TABLE public.factura_pagos ADD COLUMN IF NOT EXISTS comprobante_tipo VARCHAR(50);
ALTER TABLE public.factura_pagos ADD COLUMN IF NOT EXISTS comprobante BYTEA;
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ck_nota_comprobante' AND conrelid='public.factura_pagos'::regclass) THEN
 ALTER TABLE public.factura_pagos ADD CONSTRAINT ck_nota_comprobante CHECK ((comprobante IS NULL AND comprobante_tipo IS NULL) OR (comprobante IS NOT NULL AND comprobante_tipo IS NOT NULL AND comprobante_tipo IN ('application/pdf','image/jpeg','image/png') AND octet_length(comprobante) BETWEEN 1 AND 2097152));
 END IF;
END $$;
ALTER TABLE public.facturas ADD COLUMN IF NOT EXISTS nota_pdf BYTEA;
ALTER TABLE public.facturas ADD COLUMN IF NOT EXISTS nota_minimo_original NUMERIC(12,2);
ALTER TABLE public.facturas ADD COLUMN IF NOT EXISTS nota_minimo_motivo TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_nota_cliente_contenedor ON public.facturas(cliente_id,contenedor_id) WHERE contenedor_id IS NOT NULL AND estado <> 'anulada';
DO $$ BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ck_etiquetas_maquinaria_usd' AND conrelid='public.etiquetas'::regclass) THEN
 ALTER TABLE public.etiquetas ADD CONSTRAINT ck_etiquetas_maquinaria_usd CHECK (maquinaria_usd>=0);
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='ck_factura_items_maquinaria_usd' AND conrelid='public.factura_items'::regclass) THEN
 ALTER TABLE public.factura_items ADD CONSTRAINT ck_factura_items_maquinaria_usd CHECK (maquinaria_usd>=0);
 END IF;
END $$;
-- Se mantiene la convención histórica de tres decimales en comisiones mientras se acuerda su precisión futura.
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
 flete := ROUND(ROUND(COALESCE(NEW.cbm_real_china,0),3)*tarifa,2);
 margen := ROUND(COALESCE(NEW.cbm_real_china,0),3)*GREATEST(tarifa-480,0);
 IF NEW.cbm_real_china>0 AND tarifa>0 AND flete>0 AND asesor IS NOT NULL THEN
  INSERT INTO comisiones(origen,etiqueta_id,etiqueta_numero,asesora_id,cliente_id,cbm_recibido,tarifa_cbm,
    base,regla,tasa,monto,estado,fecha_devengo,costo_base_cbm)
  VALUES('almacen',NEW.id,NEW.numero,asesor,NEW.cliente_id,ROUND(NEW.cbm_real_china,3),tarifa,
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


DO $$ BEGIN
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='etiquetas' AND column_name='cbm_real_china' AND numeric_scale<4) THEN
  DROP TRIGGER IF EXISTS comision_recepcion_etiqueta_trigger ON public.etiquetas;
  ALTER TABLE public.etiquetas ALTER COLUMN cbm_real_china TYPE NUMERIC(13,4);
  CREATE TRIGGER comision_recepcion_etiqueta_trigger AFTER INSERT OR UPDATE OF cbm_real_china,tarifa_lcl_usd_cbm,asesora_id,cliente_id,numero ON public.etiquetas FOR EACH ROW EXECUTE FUNCTION public.comision_recepcion_etiqueta();
 END IF;
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='etiquetas' AND column_name='cbm_packing_list' AND numeric_scale<4) THEN
  ALTER TABLE public.etiquetas ALTER COLUMN cbm_packing_list TYPE NUMERIC(13,4);
 END IF;
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='factura_items' AND column_name='cbm' AND numeric_scale<4) THEN
  ALTER TABLE public.factura_items ALTER COLUMN cbm TYPE NUMERIC(13,4);
 END IF;
END $$;
COMMIT;
