-- Additive planning fields; keep existing routes, receipts, and template links.
ALTER TABLE rutas ALTER COLUMN plantilla_id DROP NOT NULL;
ALTER TABLE rutas ALTER COLUMN almacen_id DROP NOT NULL;
ALTER TABLE rutas ALTER COLUMN salida DROP NOT NULL;
ALTER TABLE rutas ALTER COLUMN plazo DROP NOT NULL;
ALTER TABLE rutas_items ALTER COLUMN plazo DROP NOT NULL;
ALTER TABLE rutas ADD COLUMN IF NOT EXISTS dias_ruta INTEGER CHECK (dias_ruta BETWEEN 1 AND 365);
ALTER TABLE rutas ADD COLUMN IF NOT EXISTS bloque_cbm NUMERIC(14,4) NOT NULL DEFAULT 5 CHECK (bloque_cbm > 0);
ALTER TABLE rutas ADD COLUMN IF NOT EXISTS tipo_camion VARCHAR(8) CHECK (tipo_camion IN ('NPR','750','600'));
ALTER TABLE rutas ADD COLUMN IF NOT EXISTS cantidad_camiones INTEGER CHECK (cantidad_camiones BETWEEN 1 AND 1000);
