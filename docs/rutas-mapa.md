# Mapa de destinos de Rutas

El mapa es una herramienta de estimación **de candidatos por planificar**, no seguimiento de vehículos ni un mapa de todas las entregas. No usa servicios externos en tiempo de ejecución. Seleccionar un estado reutiliza los filtros de contenedor y ciudad, no asigna envíos. El detalle de la ruta sigue separado.

La geometría procede de geoBoundaries, OCHA Venezuela e Instituto Nacional de Estadística, ADM1 VEN-ADM1-42786344, año representado 2020. Fuente: [metadatos geoBoundaries](https://www.geoboundaries.org/api/current/gbOpen/VEN/ADM1/) y [dataset original](https://data.humdata.org/dataset/venezuela-administrative-level-0-1-and-2-boundaries). Licencia [CC BY 3.0 IGO](https://creativecommons.org/licenses/by/3.0/igo/). No implica aval de las organizaciones ni pronunciamiento territorial. Límites referenciales para navegación operativa, no para navegación geográfica precisa.

Descarga fijada (no se solicita en el navegador): https://www.geoboundaries.org/data/snapshots/1c423398df24ddf6e730b116567d2181c9782778d0459c3f3b76ca2f9f12b6bc/gbOpen/VEN/ADM1/geoBoundaries-VEN-ADM1_simplified.geojson

SHA-256 del archivo fuente: `8f2587d0ff62b8a93c97947c36e299fe9740012b7558e18eb71a72426e2f7943`.

El archivo SVG-path JS derivado se calcula localmente con `python scripts/generate-venezuela-map.py ven-adm1.geojson public/rutas-mapa-geo.js`: proyección equirectangular ajustada a 7° de latitud, simplificación de líneas y cuantización a 0,1 unidades SVG. 24 áreas operativas con controles de texto equivalentes; Dependencias Federales se muestra como referencia geográfica no seleccionable (no es un destino configurado en Catay). Las etiquetas históricas Caracas y Vargas se reconocen como Distrito Capital y La Guaira sin modificar registros ni claves originales de bloques. Otros estados sin geometría siguen accesibles en la lista, y sin estado siguen incluidos en Todos.

El volumen de planificación usa CBM confirmado cuando está disponible y, en caso contrario, previsto, con precisión de cuatro decimales. Cero válido no equivale a desconocido. Las tarjetas inferiores pueden mostrar solo las etiquetas seleccionadas; el mapa avisa de esa diferencia. No se trazan recorridos por carretera ni origen/destino inventados.
