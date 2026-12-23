-- El precio por CBM conserva su valor; los cargos históricos no se recalculan.
BEGIN;
SET LOCAL lock_timeout='5s';
ALTER TABLE public.etiquetas ADD COLUMN IF NOT EXISTS extra_despacho_usd NUMERIC(10,2) NOT NULL DEFAULT 0 CHECK(extra_despacho_usd>=0);
COMMIT;
