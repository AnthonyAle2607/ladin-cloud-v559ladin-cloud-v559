CREATE TABLE IF NOT EXISTS rutas_almacenes (
 id SERIAL PRIMARY KEY, nombre VARCHAR(120) NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS rutas_almacen_usuarios (
 usuario_id INTEGER PRIMARY KEY REFERENCES usuarios(id),
 almacen_id INTEGER NOT NULL REFERENCES rutas_almacenes(id)
);
CREATE TABLE IF NOT EXISTS rutas_plantillas (
 id SERIAL PRIMARY KEY, nombre VARCHAR(120) NOT NULL UNIQUE,
 estados TEXT NOT NULL, creado_por INTEGER NOT NULL REFERENCES usuarios(id)
);
CREATE TABLE IF NOT EXISTS rutas (
 id SERIAL PRIMARY KEY, nombre VARCHAR(150) NOT NULL,
 plantilla_id INTEGER NOT NULL REFERENCES rutas_plantillas(id),
 almacen_id INTEGER NOT NULL REFERENCES rutas_almacenes(id),
 salida TIMESTAMPTZ NOT NULL, plazo TIMESTAMPTZ NOT NULL,
 creado_por INTEGER NOT NULL REFERENCES usuarios(id), creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 CHECK (plazo >= salida)
);
CREATE TABLE IF NOT EXISTS rutas_destinos (
 etiqueta_id INTEGER PRIMARY KEY REFERENCES etiquetas(id),
 ciudad VARCHAR(120) NOT NULL, direccion VARCHAR(500) NOT NULL
);
CREATE TABLE IF NOT EXISTS rutas_recepciones (
 etiqueta_id INTEGER PRIMARY KEY REFERENCES etiquetas(id),
 almacen_id INTEGER NOT NULL REFERENCES rutas_almacenes(id),
 cbm NUMERIC(14,3) NOT NULL CHECK (cbm >= 0),
 recibido_por INTEGER NOT NULL REFERENCES usuarios(id), recibido_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS rutas_items (
 id SERIAL PRIMARY KEY, ruta_id INTEGER NOT NULL REFERENCES rutas(id),
 etiqueta_id INTEGER NOT NULL REFERENCES etiquetas(id),
 estado VARCHAR(30) NOT NULL DEFAULT 'pendiente' CHECK (estado IN ('pendiente','cargada','retirada','en_camino','no_llego','extraviada','novedad','entregada','desasignada')),
 activo BOOLEAN NOT NULL DEFAULT TRUE, plazo TIMESTAMPTZ NOT NULL,
 plazo_propio BOOLEAN NOT NULL DEFAULT FALSE, version INTEGER NOT NULL DEFAULT 1,
 actualizado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS rutas_item_activo ON rutas_items(etiqueta_id) WHERE activo=TRUE;
CREATE INDEX IF NOT EXISTS rutas_items_ruta ON rutas_items(ruta_id);
CREATE INDEX IF NOT EXISTS rutas_items_vencimiento ON rutas_items(plazo) WHERE activo=TRUE;
CREATE TABLE IF NOT EXISTS rutas_historial (
 id SERIAL PRIMARY KEY, ruta_id INTEGER REFERENCES rutas(id), item_id INTEGER REFERENCES rutas_items(id),
 usuario_id INTEGER REFERENCES usuarios(id), accion VARCHAR(80) NOT NULL, detalle TEXT NOT NULL,
 creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS rutas_alertas (
 id SERIAL PRIMARY KEY, item_id INTEGER NOT NULL REFERENCES rutas_items(id),
 tipo VARCHAR(30) NOT NULL CHECK (tipo IN ('no_llego','vencimiento')), clave TEXT NOT NULL,
 creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 resuelta_en TIMESTAMPTZ, resuelta_por INTEGER REFERENCES usuarios(id), resolucion TEXT,
 UNIQUE(item_id,tipo,clave)
);
ALTER TABLE rutas_almacenes ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_almacen_usuarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_plantillas ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_destinos ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_recepciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_historial ENABLE ROW LEVEL SECURITY;
ALTER TABLE rutas_alertas ENABLE ROW LEVEL SECURITY;

-- Los formularios anteriores también escriben etiquetas. La protección vive en la
-- base para que una edición/importación no cambie el destinatario de un manifiesto.
CREATE OR REPLACE FUNCTION rutas_proteger_envio() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.etiqueta_padre_id IS NOT NULL THEN
  PERFORM id FROM etiquetas WHERE id=NEW.etiqueta_padre_id FOR UPDATE;
  IF EXISTS(SELECT 1 FROM rutas_items WHERE etiqueta_id=NEW.etiqueta_padre_id AND (activo=TRUE OR estado='entregada')) THEN
   RAISE EXCEPTION 'Rutas: no se pueden agregar secundarios a un envío asignado o entregado' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.numero IS DISTINCT FROM OLD.numero OR NEW.cliente_id IS DISTINCT FROM OLD.cliente_id
  OR NEW.area_destino IS DISTINCT FROM OLD.area_destino OR NEW.etiqueta_padre_id IS DISTINCT FROM OLD.etiqueta_padre_id
  OR NEW.tiene_subetiquetas IS DISTINCT FROM OLD.tiene_subetiquetas) THEN
  IF EXISTS(SELECT 1 FROM rutas_items WHERE etiqueta_id=NEW.id AND (activo=TRUE OR estado='entregada')) THEN
   RAISE EXCEPTION 'Rutas: desasigna el envío pendiente antes de cambiar su identidad, familia o destino' USING ERRCODE='23514';
  END IF;
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS rutas_proteger_envio_trigger ON etiquetas;
CREATE TRIGGER rutas_proteger_envio_trigger BEFORE INSERT OR UPDATE ON etiquetas
 FOR EACH ROW EXECUTE FUNCTION rutas_proteger_envio();
