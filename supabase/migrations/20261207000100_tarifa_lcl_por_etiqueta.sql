-- La tarifa LCL es por etiqueta y se aplica al CBM real recibido.
-- Sin valor por defecto: el total cotizado no permite inferir la tarifa.
ALTER TABLE public.etiquetas
  ADD COLUMN IF NOT EXISTS tarifa_lcl_usd_cbm NUMERIC(10,2)
  CHECK (tarifa_lcl_usd_cbm > 0 AND tarifa_lcl_usd_cbm < 10000000);
