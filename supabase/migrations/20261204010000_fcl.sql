CREATE TABLE IF NOT EXISTS fcl_operaciones (
 id SERIAL PRIMARY KEY,
 cliente_id INTEGER NOT NULL REFERENCES clientes(id),
 asesora_id INTEGER NOT NULL REFERENCES usuarios(id),
 codigo_asesora VARCHAR(30) NOT NULL,
 contenedor_id INTEGER NOT NULL REFERENCES contenedores(id),
 eta DATE NOT NULL, destino VARCHAR(250) NOT NULL,
 tipo VARCHAR(20) NOT NULL CHECK(tipo IN ('carga','nacionalizacion','ambos')),
 notas TEXT NOT NULL DEFAULT '', version INTEGER NOT NULL DEFAULT 1,
 creado_por INTEGER NOT NULL REFERENCES usuarios(id),
 creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
 actualizado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS fcl_emisiones (
 factura_id INTEGER PRIMARY KEY REFERENCES facturas(id) ON DELETE RESTRICT,
 operacion_id INTEGER NOT NULL REFERENCES fcl_operaciones(id),
 solicitud UUID NOT NULL UNIQUE, vigente BOOLEAN NOT NULL DEFAULT TRUE,
 datos JSONB NOT NULL,
 comision_carga NUMERIC(12,2) NOT NULL CHECK(comision_carga IN (0,100)),
 comision_nacionalizacion NUMERIC(12,2) NOT NULL CHECK(comision_nacionalizacion IN (0,50)),
 creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX IF NOT EXISTS fcl_emision_vigente ON fcl_emisiones(operacion_id) WHERE vigente=TRUE;
CREATE INDEX IF NOT EXISTS fcl_operaciones_asesora ON fcl_operaciones(asesora_id);
CREATE TABLE IF NOT EXISTS fcl_historial (
 id SERIAL PRIMARY KEY, operacion_id INTEGER NOT NULL REFERENCES fcl_operaciones(id),
 usuario_id INTEGER NOT NULL REFERENCES usuarios(id), accion VARCHAR(50) NOT NULL, detalle TEXT NOT NULL,
 creado_en TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
);
ALTER TABLE fcl_operaciones ENABLE ROW LEVEL SECURITY;
ALTER TABLE fcl_emisiones ENABLE ROW LEVEL SECURITY;
ALTER TABLE fcl_historial ENABLE ROW LEVEL SECURITY;
CREATE OR REPLACE FUNCTION fcl_anulacion_factura() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.estado='anulada' AND OLD.estado IS DISTINCT FROM NEW.estado THEN
  UPDATE fcl_emisiones SET vigente=FALSE WHERE factura_id=NEW.id;
 END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS fcl_anulacion_factura_trigger ON facturas;
CREATE TRIGGER fcl_anulacion_factura_trigger AFTER UPDATE OF estado ON facturas
 FOR EACH ROW EXECUTE FUNCTION fcl_anulacion_factura();
