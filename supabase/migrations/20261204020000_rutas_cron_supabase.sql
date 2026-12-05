-- Supabase: revisión cada cinco minutos, independiente del panel y de Vercel.
-- Ejecutar después de 20261204000000_rutas.sql.
CREATE EXTENSION IF NOT EXISTS pg_cron WITH SCHEMA pg_catalog;
GRANT USAGE ON SCHEMA cron TO postgres;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA cron TO postgres;
SELECT cron.schedule(
 'catay-rutas-vencimientos',
 '*/5 * * * *',
 $job$
 WITH vencidos AS (
  SELECT id,plazo FROM public.rutas_items
  WHERE activo=TRUE AND plazo<CURRENT_TIMESTAMP
  FOR UPDATE SKIP LOCKED
 )
 INSERT INTO public.rutas_alertas(item_id,tipo,clave)
 SELECT id,'vencimiento',plazo::text FROM vencidos
 ON CONFLICT(item_id,tipo,clave) DO NOTHING;
 $job$
);
