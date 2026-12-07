-- Aplicar antes de publicar el código. No recalcula ni modifica registros históricos.
begin;
alter table public.comisiones add column if not exists factura_item_id integer
  references public.factura_items(id) on delete cascade;
alter table public.comisiones drop constraint if exists comisiones_factura_id_key;
create unique index if not exists idx_comisiones_factura_sin_detalle
  on public.comisiones(factura_id) where factura_item_id is null;
create unique index if not exists idx_comisiones_detalle
  on public.comisiones(factura_item_id) where factura_item_id is not null;
create index if not exists idx_comisiones_factura on public.comisiones(factura_id);
commit;
