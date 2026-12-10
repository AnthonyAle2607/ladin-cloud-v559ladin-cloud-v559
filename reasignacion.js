'use strict';

/** Mueve cartera, etiquetas y comisiones LCL sin pagar como una sola operación. */
function registrar(app, { db, auth, intId }) {
  app.post('/api/admin/reassign-clients', auth, async (req, res) => {
    if (req.user.rol !== 'admin') return res.status(403).json({ error: 'Solo el administrador puede reasignar carteras' });
    const sourceId = intId(req.body?.sourceAdvisorId);
    const rawClients = req.body?.clientIds;
    const rawTargets = req.body?.targetAdvisorIds ?? [];
    const sync = req.body?.syncExisting === true;
    const ids = (raw) => [...new Set(raw.map(intId))];

    if (!sourceId) return res.status(400).json({ error: 'Debes indicar la asesora de origen' });
    if (!Array.isArray(rawTargets) || (rawClients !== undefined && !Array.isArray(rawClients))) {
      return res.status(400).json({ error: 'La selección de clientes o asesoras no es válida' });
    }
    const requestedIds = ids(rawClients ?? []);
    const dest = ids(rawTargets);
    if (requestedIds.includes(null) || dest.includes(null) || (rawClients !== undefined && !requestedIds.length)) {
      return res.status(400).json({ error: 'La selección de clientes o asesoras no es válida' });
    }
    if (sync ? !requestedIds.length || dest.length > 0 : !dest.length || dest.includes(sourceId)) {
      return res.status(400).json({ error: sync ? 'Selecciona los clientes que quieres sincronizar' : 'Selecciona otra asesora como destino' });
    }

    let tx;
    try {
      tx = await db.connect();
      await tx.query('BEGIN');
      const abort = async (status, error) => {
        await tx.query('ROLLBACK');
        return res.status(status).json({ error });
      };

      const source = (await tx.query('SELECT id,nombre,rol FROM usuarios WHERE id=$1', [sourceId])).rows[0];
      if (!source || !['asesora', 'admin'].includes(source.rol)) return await abort(400, 'La asesora de origen no es válida');
      const targets = sync ? [source] : (await tx.query(
        "SELECT id,nombre FROM usuarios WHERE id=ANY($1::int[]) AND rol='asesora' AND activo=TRUE ORDER BY id",
        [dest]
      )).rows;
      if (!sync && targets.length !== dest.length) return await abort(400, 'Todas las asesoras destino deben estar activas');

      const filtro = requestedIds.length ? ' AND id=ANY($2::int[])' : '';
      const clientes = (await tx.query(
        `SELECT id,codigo_cliente FROM clientes WHERE asesora_id=$1${filtro} ORDER BY id FOR UPDATE`,
        requestedIds.length ? [sourceId, requestedIds] : [sourceId]
      )).rows;
      if (requestedIds.length && clientes.length !== requestedIds.length) {
        return await abort(409, 'La cartera cambió. Recarga la página y vuelve a seleccionar los clientes.');
      }
      if (!clientes.length) return await abort(400, 'No hay clientes seleccionados para reasignar');

      let labels = 0, commissions = 0;
      const distribution = {};
      for (const [i, cliente] of clientes.entries()) {
        const target = targets[i % targets.length];
        if (!sync) {
          await tx.query('UPDATE clientes SET asesora_id=$1,fecha_actualizacion=CURRENT_TIMESTAMP WHERE id=$2', [target.id, cliente.id]);
        }
        const recibidas = (await tx.query("SELECT count(*)::int AS n FROM comisiones m JOIN etiquetas e ON e.id=m.etiqueta_id WHERE e.cliente_id=$1 AND m.origen='almacen' AND m.estado='pendiente' AND m.asesora_id IS DISTINCT FROM $2", [cliente.id,target.id])).rows[0].n;
        // Incluye tanto la etiqueta principal como las secundarias por su cliente común.
        const e = await tx.query(`UPDATE etiquetas SET asesora_id=$1,fecha_actualizacion=CURRENT_TIMESTAMP
          WHERE cliente_id=$2 AND asesora_id IS DISTINCT FROM $1 RETURNING id`, [target.id, cliente.id]);
        await tx.query("UPDATE comisiones m SET asesora_id=$1 FROM etiquetas e WHERE e.id=m.etiqueta_id AND e.cliente_id=$2 AND m.origen='almacen' AND m.estado='pendiente' AND m.asesora_id IS DISTINCT FROM $1", [target.id,cliente.id]);
        // Tras bloquear las etiquetas, también se ven las facturas que terminaron de emitirse mientras esperábamos.
        // No mover FCL, comisiones liquidadas, anuladas ni comisiones históricas que no son por etiqueta.
        const m = await tx.query(`UPDATE comisiones m SET asesora_id=$1
          FROM factura_items i JOIN etiquetas e ON e.id=i.etiqueta_id JOIN facturas f ON f.id=i.factura_id
          WHERE e.cliente_id=$2 AND f.cliente_id=$2 AND m.cliente_id=$2 AND m.factura_item_id=i.id AND m.factura_id=f.id
            AND f.estado='emitida' AND m.estado='pendiente' AND m.regla='lcl_etiqueta'
            AND m.asesora_id IS DISTINCT FROM $1
          RETURNING m.id`, [target.id, cliente.id]);
        labels += e.rows.length;
        commissions += m.rows.length + recibidas;
        distribution[target.id] = (distribution[target.id] || 0) + 1;
        if (!sync || e.rows.length || m.rows.length || recibidas) {
          const codigo = cliente.codigo_cliente || cliente.id;
          await tx.query('INSERT INTO historial(usuario_id,accion,tabla_afectada,registro_id,descripcion) VALUES($1,$2,$3,$4,$5)', [
            req.user.id, sync ? `Etiquetas sincronizadas: ${codigo}` : `Cliente ${codigo} reasignado a ${target.nombre}`,
            'clientes', cliente.id,
            `${sync ? 'Asesora actual: '+target.nombre : source.nombre+' → '+target.nombre}. Etiquetas reasignadas: ${e.rows.length}; comisiones LCL pendientes: ${m.rows.length + recibidas}.`
          ]);
        }
      }
      await tx.query('COMMIT');
      return res.json({ ok: true, moved: sync ? 0 : clientes.length, synced: sync ? clientes.length : 0, labels, commissions, distribution });
    } catch (error) {
      if (tx) await tx.query('ROLLBACK').catch(() => {});
      console.error(error);
      return res.status(500).json({ error: 'No se pudo actualizar la cartera. No se guardaron cambios.' });
    } finally {
      tx?.release?.();
    }
  });
}

module.exports = { registrar };
