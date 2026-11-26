# Adaptar la base a otro proyecto

## Identidad y cuentas

Configura `TENANT_ID`, `TENANT_NAME` y, opcionalmente, `TENANT_WEBSITE_URL`.
El nombre técnico del servidor es `mcp-marketing` y los recursos usan
`marketing://`; la identidad del negocio se obtiene de la configuración.
Cada instalación tiene un `.env` y un conjunto de cuentas propios. El servidor
no selecciona un tenant a partir de argumentos recibidos desde el cliente.
Para varios negocios, utiliza instalaciones separadas.

Los campos vacíos de proveedores no conectan ninguna cuenta. No reutilices un
`.env`, una clave de servicio ni un token de otro proyecto. Puedes mantener
desactivados todos los conectores y usar las herramientas de diagnóstico.

## Google Analytics

`GA4_BOOKING_TOTAL_METRIC` usa `purchaseRevenue` por defecto. El campo de salida
`booking_total` conserva el nombre del contrato de herramientas, pero contiene
esa métrica. Si el proyecto registra el valor comercial en una métrica propia,
indica su nombre, por ejemplo `customEvent:booking_total`. Los ingresos se leen
filtrando por el evento `purchase`; no se suman importes de pasos intermedios.

`GA4_CUSTOM_EVENTS` define los eventos permitidos en `analytics_events`.
`GA4_FUNNEL_EVENTS` define los pasos y su orden en `analytics_funnel`.
Son listas separadas por comas. El embudo muestra recuentos de eventos, sin
afirmar que los usuarios recorrieran los pasos en ese orden.

`analytics_overview` conserva los contadores `open_booking`, `begin_checkout`
y `purchase`. `open_booking` es una extensión opcional: no todos los sitios
la emiten. Para otros modelos de conversión, usa `analytics_events`,
`analytics_segment_report` o adapta ese resumen.

`analytics_sections` es opcional y requiere instrumentar `section_view` con la
dimensión registrada `customEvent:section_index` y la métrica acumulada
`customEvent:time_to_view` en milisegundos. Configura `GA4_SECTION_PATHS` y los
nombres ordenados en `GA4_SECTION_LABELS`; si no hay nombres, se muestra
`Section N`. `page_path` también acepta cualquier ruta que comience por `/`.
La medida es tiempo hasta ver la sección desde la carga, no tiempo de lectura.
Si tu implementación mide otra cosa, adapta esta herramienta antes de usarla.

## Reservas MySQL: integración opcional

Deja `BOOKINGS_DATABASE_URL` vacío si no necesitas reservas. El conector incluido
implementa un contrato SQL concreto; cambiar la URL no adapta automáticamente
las columnas de una aplicación distinta.

Para habilitarlo, adapta `src/connectors/bookings/bookings-connector.ts` o crea
vistas compatibles. `BOOKINGS_TABLE` selecciona la tabla o vista principal;
las tablas auxiliares tienen los nombres que se indican abajo.

| Tabla | Campos esperados |
| --- | --- |
| `BOOKINGS_TABLE` (por defecto `bookings`) | `id`, `uuid`, `reference`, `transactionId`, `bookingDateTime`, `startDateTime`, `language`, `pack`, `bookingOptionId`, `bookingTotal`, `numberOfParticipants`, `source`, `utmSource`, `utmMedium`, `utmCampaign`, `utmContent`, `utmTerm`, `gclid`, `fbclid`, `landingPage`, `referrer`, `cancelled`, `cancelledReason`, `deletedAt` |
| `booking_options` | `id`, `reference` |
| `booking_deposit_payments` | `bookingId`, `paymentIntentId`, `currency`, `paymentStatus`, `deletedAt` |

Los totales excluyen canceladas y filas con `deletedAt` informado. `source` es
el canal comercial y se mantiene separado de `utmSource`. Las fechas se consultan
en UTC. `bookingTotal` debe representar el valor comercial completo; un depósito
o un importe de Stripe puede tener otro significado. Los recuentos usan la clave
primaria, porque una reserva puede carecer de transacción de pago.

No se consultan datos personales del cliente. Mantén esa propiedad si adaptas
el SQL y actualiza las pruebas del conector y de conciliación del almacén.

Para sincronizar reservas, configura además `NODE_ENV=production`,
`BOOKINGS_SYNC_PRODUCTION_SOURCE=true` y `BOOKINGS_EXPECTED_DATABASE` con el
esquema real verificado. El proceso comprueba `SELECT DATABASE()` antes de escribir.

## Publicidad

No hay cuentas, campañas, destinos ni textos de anuncios preseleccionados.
Los borradores requieren un plan explícito y validado. Elige `proximity` o
`geo_target_ids` con identificadores numéricos `geoTargetConstants` obtenidos
de Google Ads; no hay un país fijo. Indica idioma, moneda y presupuesto del proyecto.

`npm run ads:preflight -- --plan=/ruta/plan.json` hace lecturas y validación
remota sin crear recursos. `--campaign-id=ID` añade la lectura de una campaña
existente. El script no contiene un plan publicitario listo para ejecutar.

## Almacén y despliegue

Las migraciones usan `YOUR_PROJECT_ID`, dataset `marketing` y ubicación `EU`.
Si eliges otro dataset o ubicación, cambia los SQL y las variables de entorno
de forma consistente. Usa identidades separadas para consulta, sincronización
y migraciones administrativas.

Los ejemplos de Nginx y systemd usan `mcp.example.com`, `/opt/mcp-marketing`
y usuarios de servicio genéricos. Adapta las rutas, instala el certificado y
crea los usuarios antes de iniciar los servicios. Protege los archivos de entorno
y almacena las credenciales fuera del repositorio.
El temporizador de ejemplo se ejecuta a las 04:15 UTC, con un retraso aleatorio;
adapta la hora y la zona al proyecto.

## Comprobación de cada instalación

Ejecuta `npm run typecheck`, `npm test` y `npm run build`. Arranca el servicio
y usa `npm run smoke -- resources` y `npm run smoke -- health`. Verifica una
lectura conocida de cada conector habilitado: el estado `configured` por sí solo
no demuestra que las credenciales o los permisos sean válidos.
