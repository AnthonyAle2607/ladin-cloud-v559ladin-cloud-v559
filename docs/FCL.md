# Agenciamiento FCL

El panel incorpora **Agenciamiento FCL** con cliente, asesor y código, contenedor, ETA, destino, servicio y observaciones. La operación es independiente de los shipping marks y de su CBM.

## Flujo y permisos

1. Administración u operaciones registra la operación. Al seleccionar cliente se propone su asesor actual; al seleccionar contenedor se propone su ETA. Ambos se confirman en el formulario.
2. El código del asesor se conserva en la operación. Reasignar el cliente a otro asesor no cambia el beneficiario de la comisión FCL.
3. Registrar o editar no genera comisión. El asesor puede consultar sus propias operaciones; almacén no tiene acceso. Operaciones puede preparar/editar, pero solo administración factura.
4. Desde el detalle, **Emitir factura** pide fecha y precio al cliente por cada servicio elegido. Los importes deben ser positivos, con hasta dos decimales. No son el monto de la comisión.
5. Se emite una factura por operación, con una línea por servicio, y una comisión fija pendiente de pago:

| Servicio | Comisión carga | Comisión agenciamiento | Total |
|---|---:|---:|---:|
| Solo carga | $50 | $0 | $50 |
| Agenciamiento | $0 | $100 | $100 |
| Ambos | $50 | $100 | $150 |

La factura aparece en Facturación y conserva los mecanismos existentes de PDF, pagos y saldos. Sigue siendo la factura interna: no se añadió homologación con imprenta/SENIAT ni notas de crédito/débito.

## Reportes e integridad

- Comisiones incluye un desglose de generales, FCL carga y FCL agenciamiento. «Ambos» contribuye $50 por carga y $100 por agenciamiento, sin contar dos veces la factura en los totales por cliente.
- La tabla de detalle indica comisión fija por operación, el CSV separa los conceptos y el recibo PDF incluye el desglose. Los filtros existentes de asesor, estado y período también aplican.
- Las reglas generales y el botón de recalcular pendientes excluyen FCL. La comisión fija se calcula en el servidor; el formulario no puede sobrescribirla.
- Factura, líneas, comisión, vínculo FCL e historial se guardan en una sola transacción. El bloqueo de operación y el índice único de emisión vigente impiden duplicados concurrentes.
- Cada intento de emisión lleva un UUID. Reintentar la misma solicitud devuelve la factura ya creada; reutilizarlo con otros importes, fecha u operación se rechaza.
- Una operación con factura vigente no puede editarse. La emisión guarda una copia de sus datos y precios para preservar la historia.
- Anular una factura sin pagos ni comisión pagada anula su comisión y libera la operación para corregir/reemitir. Las emisiones anteriores siguen en el detalle. Una comisión pagada bloquea la anulación. El pago de comisiones y la anulación comparten bloqueo de factura para evitar carreras.
- No hay borrado de operaciones en esta versión; se conserva la trazabilidad.
- Cobranza aplica actualmente el comportamiento existente para facturas sin shipping marks: ETA de la factura y, si no existe, fecha de factura. No se añadió un nuevo cálculo de mora FCL.

## Puesta en marcha

- Requiere PostgreSQL y el esquema de facturación existente. Aplicar `supabase/migrations/20261204010000_fcl.sql` antes de desplegar backend y panel juntos. La migración es aditiva e idempotente, activa RLS sin políticas públicas y añade el trigger que libera una operación cuando se anula su factura.
- En servidor Node nativo se incluye en `ensureSchema`; en Vercel se aplica mediante el flujo de migraciones, sin ejecutar el seed contra producción. No necesita un cron nuevo.
- Antes del despliegue: respaldo, migración, comprobación con cuentas de administración/operaciones/asesor y una factura de prueba en entorno de pruebas.
- Para revertir la interfaz, conservar las tablas y el trigger. No volver a un backend que recalcule todas las comisiones sin excluir FCL, pues alteraría sus importes fijos.

La corrección de tarifas usa `20261211010000_comisiones_fcl_corregidas.sql`: actualiza solo pendientes de facturas vigentes y preserva pagadas y anuladas. El código interno `nacionalizacion` se mantiene por compatibilidad; su nombre visible es Agenciamiento.

## API y pruebas

- `GET /api/fcl/catalogos`: selectores para administración/operaciones.
- `GET/POST /api/fcl`, `GET/PUT /api/fcl/:id`: listado, alta, detalle y actualización con versión.
- `POST /api/fcl/:id/facturar`: emisión con `version`, `solicitud` UUID, `fecha`, `precioCarga` y/o `precioNacionalizacion`.
- `/api/comisiones` añade `category`, `components` por fila y `byType` al resumen; mantiene los campos anteriores.

Ejecutar `npm run test:fcl` con Docker y Edge disponibles (o `TEST_BROWSER_CHANNEL` para otro canal Playwright). Las pruebas usan un contenedor PostgreSQL efímero, sin leer `data.env` ni iniciar el servidor/seed de producción. Validan tarifas, permisos, atribución histórica, reintentos, concurrencia, recálculo, anulaciones, recibos PDF y el flujo real del navegador. Capturas en `scratch/fcl/`, ignorado por Git.
