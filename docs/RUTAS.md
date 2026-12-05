# Rutas de entrega

El módulo está en **Operaciones → Rutas de entrega**. Usa PostgreSQL; SQLite continúa disponible para el sistema anterior, pero el módulo responde 503 en ese motor. No modifica las reglas de facturación/comisiones ni publica cambios en la app móvil.

## Puesta en marcha

1. Respaldar la base y aplicar `supabase/migrations/20261204000000_rutas.sql` con la conexión administrativa de PostgreSQL. La migración es aditiva e idempotente. En el servidor nativo se incluye en `ensureSchema`; en Vercel aplicar la migración antes de desplegar.
2. Publicar backend y archivos de `public/` juntos. No hace falta cambiar los clientes móviles.
3. En Usuarios, crear cuentas con rol **Operaciones** o **Almacén**. Administradores conservan acceso completo; asesoras no acceden a rutas. Almacén solo tiene acceso a las API de rutas y a un bootstrap mínimo de su propia cuenta. Operaciones también puede preparar operaciones FCL, sin emitir facturas.
4. En Plantillas y almacenes, crear los almacenes de Venezuela y vincular cada usuario de almacén con el suyo. Un usuario sin asignación no ve rutas. Crear plantillas con nombre y estados atendidos.
5. Crear una salida con plantilla, almacén, fecha y hora de salida y plazo de entrega. El nombre vacío genera `Miranda 1`, `Miranda 2`, etc. También admite nombres por fecha. Las horas de la interfaz son de Venezuela, almacenadas como instantes con zona horaria.
6. Filtrar candidatos por mes/año de ETA, estado y ciudad. Completar destino por shipping mark, seleccionar envíos y asignarlos. El manifiesto se puede exportar a CSV.
7. Confirmar el CBM real recibido en el almacén Venezuela de la ruta antes de registrar carga o salida. La recepción es explícita: no se copia el packing list ni se deduce de la llegada del contenedor.

## Ejecución e integridad

- Cada shipping mark tiene una sola asignación activa. Los principales con secundarios no son candidatos: se planifican sus envíos individuales, evitando doble conteo.
- La planificación puede hacerse antes de recibir. Las rutas que ya iniciaron ejecución no admiten más asignaciones; crear otra salida.
- Estados: pendiente, cargada, retirada, en camino, no llegó, extraviada, con novedad/daño y entregada. Retirada indica retiro del almacén; entregada es el cierre final.
- Las incidencias requieren explicación. La entrega registra responsable y fecha en el historial, cierra la asignación y resuelve sus alertas. La ruta figura completada cuando todos sus envíos no desasignados están entregados.
- Solo operaciones/administración puede desasignar envíos pendientes, reprogramar plazos o resolver alertas. Se conserva el historial; no se borra la asignación anterior.
- Un plazo individual se conserva al cambiar el plazo de la ruta. La opción de heredar permite volver al plazo común. Reprogramar resuelve las alertas de vencimiento anterior, no la incidencia manual «no llegó».
- Una recepción confirmada no se sobrescribe desde esta primera versión. Los envíos recibidos solo pueden reasignarse a salidas de su mismo almacén. Traslados entre almacenes y correcciones de recepción requieren un flujo posterior auditado.
- Un trigger protege identidad, cliente, destino y estructura familiar de envíos asignados o entregados, incluso frente a los formularios/importaciones anteriores. Para cambiar un envío pendiente primero se desasigna; los entregados conservan sus datos.
- Todos los cambios del módulo se hacen en transacciones. El índice parcial evita dobles asignaciones; las actualizaciones de estado usan versión para rechazar pantallas desactualizadas.

## Alarmas sin el panel abierto

- «No llegó» crea una alerta inmediatamente. El vencimiento crea otra alerta por plazo incumplido, sin cambiar automáticamente el estado a extraviada/no llegó.
- En proceso Node nativo, el servidor revisa al iniciar y cada cinco minutos. En producción Vercel Hobby, Supabase ejecuta directamente la revisión con `pg_cron`: aplicar `supabase/migrations/20261204020000_rutas_cron_supabase.sql`. La tarea se llama `catay-rutas-vencimientos` y corre cada cinco minutos; no necesita un secreto HTTP. Se retiró el cron de Vercel porque Hobby solo admite una ejecución diaria.
- Como alternativa al cron de Vercel, un programador externo puede llamar al mismo endpoint con `Authorization: Bearer <CRON_SECRET>` cada cinco minutos. No poner el secreto en URL ni código fuente. No habilitar ambos programadores innecesariamente, aunque el procesamiento es idempotente.
- Verificar una respuesta 200 del endpoint y la aparición de una alerta de prueba vencida. Una respuesta 401 indica credenciales ausentes o incorrectas. Los reintentos no duplican la misma alerta.
- Las consultas del panel también revisan vencimientos como respaldo, pero no sustituyen al programador. El panel refresca cada minuto fuera de formularios/selecciones.

## API y datos

- `/api/rutas/config`, `/almacenes`, `/usuarios/:id/almacen`, `/plantillas`: configuración con permisos por rol.
- `/api/rutas/candidatos?eta=YYYY-MM`, `/destinos/:id`: planificación y destino individual.
- `/api/rutas`, `/:id`, `/:id/asignaciones`, `/:id/plazo`: salidas, manifiesto, asignación y reprogramación.
- `/api/rutas/items/:id`, `/:id/recepcion`, `/:id/estado`, `/:id/plazo`: desasignación y ejecución; el cambio de estado requiere la versión leída.
- `/api/rutas/alertas/:id/resolver`: resolución con motivo e historial.
- Tablas nuevas `rutas_*` con RLS sin políticas públicas. El backend usa la conexión de servidor. Las recepciones en `rutas_recepciones` aún no habilitan CBM en el módulo financiero: esa integración es la siguiente etapa del plan.

## Validación

Ejecutar `npm run test:rutas` con Docker disponible y la imagen `postgres:16-alpine`. Las pruebas crean y eliminan su propio contenedor con puerto local aleatorio; no leen `data.env`, no arrancan `server.js` ni tocan bases existentes.

La prueba de navegador usa Playwright con Edge en Windows; `TEST_BROWSER_CHANNEL` permite elegir otro canal instalado, por ejemplo `chrome`. Cubre crear plantilla y salida, asignar, recibir, cargar, trasladar, entregar, vista móvil y acceso de un almacén sin rutas. Las capturas se guardan en `scratch/rutas/` (ignorado por Git).

Antes de producción: respaldo, migración, pruebas de acceso con cuentas reales de ambos roles y revisión de cron. Para retirar la interfaz volver al despliegue anterior, conservando las tablas y la auditoría; no borrar datos logísticos. El trigger seguirá protegiendo los envíos ya asignados.
