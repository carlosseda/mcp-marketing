# Marketing MCP

Base reutilizable en TypeScript para conectar un asistente con datos de marketing,
analítica, publicidad, pagos y reservas. Cada instalación configura su identidad,
sus cuentas y sus credenciales mediante variables de entorno.

No incluye cuentas conectadas, credenciales ni datos de clientes. Todos los
conectores son opcionales; si falta configuración, responden `not_configured`.

Para implantarlo en un negocio con estadísticas, SEO y campañas, sigue la
[guía paso a paso para una IA](docs/IMPLEMENTACION-EN-UN-NEGOCIO.md).

## Instalación rápida

Requiere Node.js 20 o posterior y npm.

```powershell
npm ci
Copy-Item .env.example .env
# Edita .env: identidad del proyecto y un MCP_BEARER_TOKEN aleatorio.
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
npm run dev
```

En Linux/macOS, usa `cp .env.example .env`. Copia el token generado en
`MCP_BEARER_TOKEN`; no lo reutilices entre proyectos. El archivo de ejemplo
contiene un marcador, no una credencial de producción.

El endpoint local es `http://127.0.0.1:3000/mcp`. Las sondas son `/healthz`
y `/readyz`. Para una prueba local sin autenticación, configura `AUTH_MODE=none`
y mantén `HOST=127.0.0.1`; esa opción está bloqueada en producción.

## Configurar un proyecto

1. Cambia `TENANT_ID` y `TENANT_NAME`. `TENANT_WEBSITE_URL` es opcional.
2. Completa solo las integraciones necesarias en `.env`; deja las demás vacías.
3. Revisa los eventos de GA4 y el contrato opcional de reservas en
   [docs/ADAPTING.md](docs/ADAPTING.md).
4. Ejecuta las comprobaciones y verifica una lectura real de cada cuenta.
5. Para producción, adapta dominio, certificados y rutas de `deploy/`.

Una instalación corresponde a un proyecto. Para varios negocios, utiliza procesos,
configuraciones y credenciales separados.

### Qué puedes conectar

| Integración | Qué puedes consultar | Configuración principal |
| --- | --- | --- |
| Google Analytics 4 | Tráfico, adquisición, eventos, conversiones y embudos | `GA4_PROPERTY_ID` y credenciales con acceso a la propiedad |
| Google Search Console | Consultas, páginas, clics, impresiones y posición en Google | `SEARCH_CONSOLE_SITE_URL` exacto y credenciales con acceso a la propiedad |
| Google Ads | Campañas, palabras clave, términos de búsqueda y rendimiento | `GOOGLE_ADS_CUSTOMER_ID` y OAuth; cuenta administradora opcional |
| Google Business Profile | Datos, métricas, reseñas y búsquedas de la ficha del negocio | Cuenta, ubicación y OAuth en `GOOGLE_BUSINESS_*` |
| Instagram profesional | Publicaciones, rendimiento y estadísticas de audiencia | `META_ACCESS_TOKEN` y `META_INSTAGRAM_ACCOUNT_ID` |
| Página de Facebook | Datos básicos de la página y publicaciones con texto, fecha y enlace | `META_ACCESS_TOKEN` y `META_FACEBOOK_PAGE_ID` |
| Meta Ads | Cuenta, campañas, conjuntos de anuncios, anuncios y rendimiento | `META_ADS_ACCESS_TOKEN` y `META_ADS_ACCOUNT_ID` |
| LinkedIn empresa | Publicaciones y estadísticas orgánicas de la página | `LINKEDIN_ACCESS_TOKEN` y `LINKEDIN_ORGANIZATION_ID` según la [guía de LinkedIn](docs/LINKEDIN.md) |
| LinkedIn personal | Identidad, seguidores y analítica de publicaciones del perfil autorizado | OAuth de miembro según la [guía de LinkedIn](docs/LINKEDIN.md#perfil-personal-y-empresa-autorización-conjunta) |
| Stripe | Pagos y totales por moneda | `STRIPE_RESTRICTED_KEY` con permiso de lectura de Payment Intents |
| MySQL | Reservas y datos de atribución del sistema de reservas | `BOOKINGS_DATABASE_URL` y adaptación al [contrato SQL](docs/ADAPTING.md) |
| BigQuery | Consultas SQL de lectura para analizar y cruzar datos del almacén | `GOOGLE_CLOUD_PROJECT`, `BIGQUERY_DATASET`, credenciales y datasets permitidos |
| Google Cloud | Estado de las APIs del proyecto, habilitadas o deshabilitadas | `GOOGLE_CLOUD_PROJECT`, `GOOGLE_CLOUD_PROJECT_NUMBER` y [permiso de lectura de Service Usage](#google-cloud-consulta-del-estado-de-apis) |
| Google Sheets | Pestañas y rangos de la hoja configurada. El proyecto también ofrece exportación manual de informes | `GOOGLE_SHEETS_SPREADSHEET_ID` y [credenciales para Sheets](#google-sheets-lectura-del-mcp-e-informe-exportable) |
| Correo IMAP | Fecha de recepción, remitente, asunto y estado de lectura de INBOX | `EMAIL_IMAP_HOST`, `EMAIL_IMAP_USER` y `EMAIL_IMAP_PASSWORD` con [IMAP sobre TLS](#correo-y-seguimiento-operativo) |

El archivo [.env.example](.env.example) contiene las variables, límites y flags
completos. Los tokens y contraseñas nunca se publican como recursos MCP.

## Comprobación local

### Panel local de conexiones y calendario opcional

Con el MCP iniciado, ejecuta `npm run status:panel` y abre
`output/status/index.html` en el navegador. El panel prueba lecturas reales de
Meta, LinkedIn y los servicios Google configurados; distingue accesos verificados,
respuestas parciales, errores y conectores sin configurar. BigQuery se comprueba con SELECT 1, sin leer tablas. Google Ads,
reservas y Stripe quedan sin prueba de lectura en este panel. Las fechas de
caducidad conocidas de LinkedIn generan avisos cuando quedan 14 días o menos.
No detecta por sí mismo una revocación futura ni programa notificaciones.

La página es una instantánea local; vuelve a ejecutar el comando para actualizarla.
Necesita el token MCP local y admite `MCP_SMOKE_URL`. No guarda tokens ni errores
brutos de proveedores. `output/status/` y los respaldos `data/social-reports/`
están excluidos de Git. Si el MCP no responde, genera un panel sin comprobaciones
y termina con código 1.

El encabezado usa `TENANT_NAME` y las fechas del diagnóstico se muestran en UTC.
Para incluir borradores del negocio, configura `STATUS_CALENDAR_FILE` con la ruta
de un JSON privado, por ejemplo `data/calendario.json`. El archivo contiene
`title`, `note` y una lista `entries`. Cada entrada usa texto en los
campos `date` (`AAAA-MM-DD`), `channel`, `topic`, `format`,
`copy`, `asset`, `cta`, `metric` y `companion`. Con la variable
vacía se muestra solo el diagnóstico. Si el archivo indicado no se puede leer
o validar, el diagnóstico se genera y el comando termina con código 1.

### Comandos de verificación

```powershell
npm run typecheck
npm test
npm run build
npm start
```

Con el servicio arrancado, en otra terminal:

```powershell
npm run smoke -- tools
npm run smoke -- resources
npm run smoke -- health
npm run smoke -- call analytics_overview start_date=2026-10-01 end_date=2026-10-07
```

La última llamada necesita GA4 configurado. `smoke` usa un cliente MCP real sobre
HTTP. Acepta argumentos `clave=valor` o un objeto JSON. Para un servidor remoto,
configura `MCP_SMOKE_URL`. Las pruebas automatizadas usan adaptadores ficticios;
no verifican cuentas externas.

## Herramientas y recursos

El servidor implementa MCP sobre Streamable HTTP sin estado, con una instancia
por petición, autenticación, listas de hosts/orígenes y auditoría con hash de
argumentos. Las herramientas de lectura no modifican proveedores.

| Área | Herramientas destacadas |
| --- | --- |
| Diagnóstico | `marketing_data_health` |
| Google Cloud | `google_cloud_apis`, `google_cloud_api`: estado de las APIs del proyecto, solo lectura |
| Analítica | `analytics_overview`, `analytics_events`, `analytics_funnel`, `analytics_acquisition`, `analytics_sections` |
| Segmentación | `analytics_segment_report`, `analytics_audiences_list`, `analytics_audience_get`, `analytics_audience_create` |
| SEO | `seo_performance`, `seo_queries`, `seo_pages`, `seo_opportunities`, `seo_compare_periods` |
| Almacén | `bigquery_query`, `marketing_analysis_dataset` |
| Reservas | `bookings_overview`, `booking_detail`, `booking_attribution` |
| Pagos | `stripe_payment_intent`, `stripe_payments_overview` |
| Meta | `meta_account_overview`, `meta_content`, `meta_content_performance`, `meta_audience`, `meta_referral_traffic` |
| Facebook | `facebook_posts`: texto, fecha y enlace de publicaciones propias de la página; sin contadores de interacción |
| Meta Ads | `meta_ads_account`, `meta_ads_campaigns`, `meta_ads_adsets`, `meta_ads_ads`, `meta_ads_insights` |
| LinkedIn empresa | `linkedin_organization`, `linkedin_posts`, `linkedin_content_statistics`, `linkedin_followers_statistics`, `linkedin_page_statistics` |
| LinkedIn personal | `linkedin_member_profile`, `linkedin_member_post_statistics`, `linkedin_member_followers_statistics` |
| Business Profile | `business_profile_overview`, `business_profile_performance`, `business_profile_reviews`, `business_profile_searches` |
| Google Ads | Informes, `ads_query`, `ads_api_request` y flujo opcional de borradores de campañas |
| Google Sheets | `google_sheets_info`, `google_sheets_read` |
| Correo IMAP | `email_messages` |

Los recursos usan el esquema genérico `marketing://`:

- `marketing://marketing/accounts`
- `marketing://analytics/config`
- `marketing://warehouse/config`
- `marketing://seo/properties`
- `marketing://bookings/config`
- `marketing://meta/accounts`
- `marketing://business/profiles`
- `marketing://ads/accounts`
- `marketing://security/tool-permissions`

Para revisar los accesos Google existentes, ejecuta `npm run google-discover`.
Lista propiedades de Analytics, sitios de Search Console, datasets visibles del
proyecto de la cuenta técnica y cuentas de Business Profile con su OAuth separado.
No habilita servicios, crea datasets, ejecuta SQL ni cambia `.env`. Guarda un
resumen privado en `data/integration-discovery/google-latest.json`. Una lista de
datasets vacía solo indica que esa identidad no ve datasets en ese proyecto.
Los errores se resumen sin serializar encabezados OAuth ni credenciales.

## GA4 y reservas

La métrica de ingresos predeterminada es `purchaseRevenue`, filtrada por
`purchase`. Puedes usar una métrica registrada mediante `GA4_BOOKING_TOTAL_METRIC`.
Los eventos, pasos del embudo, rutas y etiquetas de secciones son configurables.
Los informes agregados del embudo cuentan eventos; no reconstruyen recorridos
individuales de usuarios. Las audiencias requieren Analytics Admin API;
crearlas exige además `GA4_WRITE_ENABLED=true` y permisos de edición.

El conector MySQL es opcional y presupone un contrato de tablas y columnas.
Para otra aplicación, adapta el SQL o crea vistas compatibles antes de activarlo.
[La guía de adaptación](docs/ADAPTING.md) describe ese contrato y los eventos
opcionales de sección. El valor comercial de una reserva y un pago o depósito
no deben asumirse equivalentes.

## Credenciales de proveedores

Google usa Application Default Credentials o `GOOGLE_APPLICATION_CREDENTIALS`
para GA4, Search Console y BigQuery. Concede acceso a la propiedad de Analytics
y a la propiedad exacta de Search Console. Una propiedad `sc-domain:example.com`
es distinta de `https://example.com/`. BigQuery debe disponer de permisos de
consulta sobre el proyecto y de lectura solo en los datasets autorizados.

Los helpers OAuth de Ads y Business Profile utilizan las variables del conector:

```powershell
npm run oauth -- ads --write
npm run oauth -- business --write
npm run business-discover
npm run business-discover -- --write --location-id=LOCATION_ID
npm run meta-token -- exchange SHORT_LIVED_TOKEN --write
npm run meta-token -- discover --write
```

Antes del OAuth de Google, configura `GOOGLE_OAUTH_EXPECTED_EMAIL` con la cuenta
que debe autorizar el proyecto. El callback local predeterminado es
`http://127.0.0.1:8787/oauth2callback`; el cliente OAuth debe admitirlo.
`--write` guarda los valores en el `.env` local. Business Profile también puede
requerir autorización del proyecto y cuota de API.

En Stripe se aceptan claves restringidas `rk_test_*` o `rk_live_*`; no claves
`sk_*`. Los informes de pagos usan unidades menores y no representan ingresos
netos, devoluciones ni liquidaciones. Los permisos y versiones de API se deben
verificar al conectar cada proveedor.

## Publicidad y escrituras opcionales

`GOOGLE_ADS_WRITE_ENABLED=false` y `GA4_WRITE_ENABLED=false` inicialmente.
La escritura de Ads exige autenticación; en OAuth requiere `marketing:write`.

`ads_api_request` permite las operaciones expuestas por la API de Google Ads en
la versión configurada. No aplica las confirmaciones ni los límites de los
borradores. Usa `validateOnly` cuando el endpoint lo admita y reconcilia cualquier
resultado ambiguo antes de repetir una escritura.

El flujo `ads_prepare_campaign` / `ads_create_campaign` valida un plan explícito,
lo vincula al cliente y exige una confirmación de uso único con caducidad. Las
campañas creadas por ese flujo empiezan en PAUSED. El targeting usa `proximity`
o `geo_target_ids` explícitos; ningún país está fijado en el código.
Consulta [deploy/ADS-CAMPAIGN-CREATION.md](deploy/ADS-CAMPAIGN-CREATION.md).

## BigQuery y sincronización

El dataset predeterminado es `marketing`, en `EU`. Las migraciones de
[src/warehouse/schemas](src/warehouse/schemas/README.md) usan `YOUR_PROJECT_ID`;
adapta también dataset y ubicación si cambias sus variables de entorno.
Las migraciones se aplican con una identidad administrativa separada.

El MCP solo ejecuta consultas de lectura, con dry run, datasets permitidos,
parámetros, límite de bytes, timeout y límite de filas. La identidad de consulta
necesita `roles/bigquery.jobUser` y acceso de lectura al dataset. El proceso de
sincronización usa otra identidad con permiso de escritura.

```powershell
# Solo después de configurar el proyecto, sus tablas y credenciales de escritura:
# WAREHOUSE_SYNC_ENABLED=true
npm run sync -- --provider=all
npm run sync -- --provider=ga4 --from=2026-10-01 --to=2026-10-07
```

`WAREHOUSE_WRITE_MODE=load` utiliza archivos NDJSON y trabajos de carga por
lotes, compatibles con BigQuery sandbox. Cada día se repone mediante su partición;
los días sin filas se vacían usando la API de particiones. Una carga parcial no
avanza el cursor y se puede repetir sin duplicar filas. El registro `sync_log`
guarda eventos de inicio y fin como filas separadas con el mismo `sync_id`;
para conocer el estado de una ejecución, usa el último evento. Las lecturas del
cursor siguen considerando únicamente eventos terminados con éxito.
`WAREHOUSE_WRITE_MODE=dml` conserva el escritor con transacciones SQL y requiere
facturación habilitada. Los límites y la caducidad del sandbox siguen aplicándose
al modo `load`; este modo no habilita facturación ni cambia la retención.

`WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS` permite indicar la identidad del
escritor. Los proveedores analíticos retoman el cursor de `sync_log` con un
solapamiento configurable. Las reservas concilian todo el histórico disponible
para recoger cancelaciones y cambios. La sincronización falla ante ventanas
truncadas; ajusta fechas o límites para completar cada carga.

Reservas requiere además `NODE_ENV=production`,
`BOOKINGS_SYNC_PRODUCTION_SOURCE=true` y `BOOKINGS_EXPECTED_DATABASE` explícito.
Comprueba el origen antes de habilitarlo. La sincronización queda desactivada
por defecto y nunca se ejecuta desde una herramienta MCP de lectura.

### LinkedIn en el almacén

La sincronización admite `--provider=linkedin` para la página de empresa y
`--provider=linkedin_member` para el perfil personal. La migración aditiva
`003_linkedin_social.sql` crea sus cuatro tablas; aplica el proyecto correcto
con la identidad de escritura. Ambas cargas admiten `WAREHOUSE_WRITE_MODE=load`.

- `linkedin_company_daily`: respuestas diarias de contenido orgánico, altas de
  seguidores y estadísticas de página. `payload_json` conserva los campos
  originales; usa `JSON_VALUE` para consultarlos. Los días omitidos no son ceros.
- `linkedin_company_posts`: captura diaria de las publicaciones recuperables,
  con su URN y fechas originales. `snapshot_date` es la fecha de observación,
  no la de publicación. Un post puede aparecer en varias capturas.
- `linkedin_member_daily`: impresiones, reacciones, comentarios, republicaciones
  y la serie de seguidores tal como la informa el proveedor. No se suman los
  conteos de seguidores entre días. Los datos ausentes permanecen nulos.
- `linkedin_member_snapshots`: seguidores actuales capturados en la fecha real
  de consulta. No se rellenan retrospectivamente días anteriores.

La carga valida fechas UTC, identidad de empresa, métricas y respuestas completas
antes de reponer particiones. No lista publicaciones personales ni transforma
el alcance único de un periodo en una suma de valores diarios. Las publicaciones
de empresa se obtienen hasta el límite configurado; si se truncan, la ejecución
falla y conserva su cursor para reintentar. No se publica contenido en LinkedIn.

### Facebook y Meta Ads en el almacén

`--provider=facebook` guarda la página configurada y las publicaciones que su API
permite recuperar en `facebook_page_snapshots` y `facebook_posts_snapshots`.
Ambas tablas usan la fecha real de observación (`snapshot_date`); la publicación
conserva su `published_at`. Se consulta el histórico recuperable y se rechaza una
captura truncada. Los campos de interacción no disponibles no se convierten en cero.
No se consulta Page Insights ni contenido de comentarios.

`--provider=meta_ads` usa el token publicitario separado. Guarda el estado actual
en `meta_ads_account_snapshots`, las campañas recuperables (incluidas las no
activas) en `meta_ads_campaign_snapshots`, y los informes diarios por campaña y
plataforma en `meta_ads_daily`. La migración aditiva `004_facebook_meta_ads.sql`
crea estas cinco tablas. Las fuentes admiten el modo gratuito de cargas por lotes.

La captura de cuenta registra la ventana solicitada y el número de campañas y
filas de informe devueltas. Una respuesta vacía deja vacías las tablas de campañas
y resultados; no crea días de gasto cero. Los importes se conservan como decimales
exactos en la moneda declarada por la API y los días publicitarios usan la zona
horaria de la cuenta. Los presupuestos de campaña permanecen en su JSON original
(unidades menores, según el proveedor). No se deben sumar alcances únicos entre
días o plataformas como si fueran usuarios distintos. Las identidades, fechas,
monedas y claves únicas se validan antes de reponer particiones. Una respuesta
truncada o un fallo de permisos hace fallar la carga sin avanzar su cursor.

## Despliegue

`Dockerfile` compila y arranca el servidor como usuario sin privilegios.
Proporciona su entorno propio y monta las credenciales fuera del repositorio.
Si el proxy está en el host, publica el puerto del contenedor en loopback.

Los ejemplos incluidos utilizan estos nombres genéricos:

- Nginx: `deploy/nginx/mcp.conf`, dominio `mcp.example.com`.
- Servicio: `deploy/systemd/mcp-marketing.service`, ruta `/opt/mcp-marketing`.
- Sincronización: `mcp-marketing-sync.service` y `mcp-marketing-sync.timer`.
- MySQL: `deploy/mysql/001-readonly-user.sql`, sustituye `YOUR_DATABASE` y contraseña.

Crea los usuarios y directorios indicados por las unidades, instala certificados
y adapta dominio, puertos, rutas y `ALLOWED_HOSTS`. Los borradores publicitarios
usan un directorio persistente protegido. El temporizador diario solo debe
habilitarse tras verificar la configuración del escritor.

`AUTH_MODE=bearer` requiere un token propio de al menos 32 caracteres.
`AUTH_MODE=oauth` valida tokens RS256 y exige `MCP_OAUTH_ISSUER`,
`MCP_OAUTH_AUDIENCE` y `MCP_OAUTH_ALLOWED_SUBJECTS`; el issuer debe terminar en `/`
y el audience debe ser un origen HTTPS sin `/` final. Configura el proveedor OAuth
y el cliente antes de activar ese modo. Nginx incluye la ruta de descubrimiento
`/.well-known/oauth-protected-resource`.


## Google Cloud: consulta del estado de APIs

Configura `GOOGLE_CLOUD_PROJECT` y `GOOGLE_CLOUD_PROJECT_NUMBER` con el mismo
proyecto. Las herramientas `google_cloud_apis` y `google_cloud_api` reutilizan la
identidad de lectura de `GOOGLE_APPLICATION_CREDENTIALS` o ADC. Para consultar
Service Usage, concede a esa identidad `roles/serviceusage.serviceUsageViewer`
en el proyecto. No necesita permisos para habilitar servicios ni cambiar cuotas.

Las respuestas devuelven únicamente nombre, título y estado del servicio; no
incluyen configuración interna, credenciales ni cabeceras. La paginación declara
truncamiento. Los nombres y el proyecto se validan antes de devolver resultados.
Que una API figure ENABLED no concede acceso a las propiedades de Analytics, sitios
de Search Console ni aprobación de Business Profile: esos accesos se verifican
mediante sus conectores respectivos.

## Informe privado de redes y cargas

Con el MCP iniciado, ejecuta `npm run report:warehouse`. Genera
`output/status/warehouse-report.html` y su JSON privado, excluidos de Git.
Consulta BigQuery mediante la herramienta READ existente, con los mismos controles
de tablas y presupuesto. Requiere BigQuery Job User en el proyecto y lectura del
dataset para la identidad del MCP. Prepara las tablas con los esquemas
`001`, `003` y `004` de [BigQuery](src/warehouse/schemas/README.md).
Las tablas de las fuentes que no uses pueden quedar vacías.

Incluye el último estado y último éxito de las cinco cargas sociales, agregados
de los siete días UTC completos anteriores y capturas con su fecha real.
Deduplica los eventos de inicio/final por ejecución antes de seleccionar la última
carga; conserva los errores recientes aunque exista un éxito anterior. Marca
ejecuciones abiertas hace más de una hora y cargas atrasadas. Una respuesta
publicitaria vacía no se interpreta como gasto cero. Las consultas fallidas se
indican como no disponibles y el comando termina con código distinto de cero.
El informe se genera bajo demanda. Su encabezado usa `TENANT_NAME` y el
control de cargas evalúa la vigencia con respecto al último día UTC completo.

La comparación incluye cuatro ventanas consecutivas de siete días UTC para
Instagram y los dos conectores de LinkedIn. Cada total indica sus días con valor;
compara periodos completos (7/7), sin rellenar ausencias con cero. Las capturas de
seguidores conservan su fecha de observación. El informe muestra además las
caducidades registradas de LinkedIn y avisos a 14 días; las fechas desconocidas
no se presentan como accesos sin vencimiento.

Para recuperar un intervalo histórico usa una fuente concreta y fechas explícitas,
por ejemplo `npm run sync -- --provider=meta --from=AAAA-MM-DD --to=AAAA-MM-DD`.
Comprueba el resultado antes de ejecutar la siguiente fuente (`linkedin` o
`linkedin_member`). Los intervalos deben respetar la disponibilidad de cada API y
la retención de particiones configurada en el almacén. La escritura
por lotes reemplaza las particiones del intervalo y permite repetir una carga
incompleta sin añadir duplicados. Una carga histórica no reconstruye capturas
antiguas de seguidores ni convierte las interacciones actuales de una publicación
en interacciones ocurridas el día de publicación.

## Google Sheets: lectura del MCP e informe exportable

Activa `sheets.googleapis.com` en el proyecto de las credenciales. Crea una hoja
desde tu cuenta de Google y comparte únicamente ese archivo con la cuenta técnica
que usará Sheets (Editor para exportar, Lector si solo se consulta).
Configura `GOOGLE_SHEETS_SPREADSHEET_ID` con el identificador del enlace
`https://docs.google.com/spreadsheets/d/ID/edit`. Usa `GOOGLE_SHEETS_CREDENTIALS`
para la clave privada local; si se omite, se reutiliza la cuenta escritora de
`WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS`, sin cambiar la identidad lectora de
BigQuery. No se necesitan permisos sobre la web o el dominio, ni Drive API.

Tras reiniciar, `google_sheets_info` lista las pestañas y `google_sheets_read`
consulta una pestaña por su título, `start_row` y `max_rows` (máximo 200 filas,
columnas A:Z). Ambas herramientas usan scope de solo lectura y un único archivo
configurado; no aceptan identificadores de archivos alternativos.

Para exportar el informe, activa `GOOGLE_SHEETS_EXPORT_ENABLED=true`, ejecuta
`npm run report:warehouse` y después `npm run report:sheets`. El exportador
requiere un informe completo generado hace menos de 15 minutos y una hoja
compartida como Editor con su cuenta técnica. Crea la pestaña `MCP_REDES` si no
existe y reemplaza exclusivamente `A1:L500` de esa pestaña, incluidos los valores
antiguos sobrantes. No guardes datos manuales en ese rango. Las demás pestañas se
conservan. Los valores se envían como RAW para no ejecutar fórmulas procedentes
del contenido. Las escrituras solo se realizan con este comando local; el MCP no
expone herramientas de escritura o de cambio de permisos de Sheets.

La exportación también crea o actualiza `MCP_PANEL`: cuatro indicadores calculados
mediante fórmulas vinculadas al informe, dos líneas con puntos y un anillo de
reparto semanal de las visualizaciones de Instagram. Las métricas se almacenan
como números; las fórmulas evitan separadores regionales. Los gráficos se vinculan
a las celdas del informe y actualizan los mismos identificadores al repetir la
exportación. Cada indicador necesita cuatro semanas consecutivas con siete días
con valor. Si faltan datos, ese indicador figura como no disponible y se omite
su gráfico. Si el total de visualizaciones es cero, se omite el anillo.
Las pestañas gestionadas se pueden restaurar ejecutando de nuevo los comandos
del informe y la exportación. Las pestañas ajenas al informe se conservan.

## Correo y seguimiento operativo

`email_messages` consulta únicamente metadatos de INBOX: recepción UTC, remitente,
asunto y estado leído. Configura `EMAIL_IMAP_HOST`, `EMAIL_IMAP_PORT=993`,
`EMAIL_IMAP_USER` y `EMAIL_IMAP_PASSWORD` en el entorno privado. La contraseña
debe guardarse localmente, nunca en Git ni en el chat. El adaptador exige TLS con
certificado válido, abre el buzón en modo EXAMINE y no solicita cuerpos o adjuntos,
ni marca, mueve, elimina o envía mensajes. Las herramientas registran hashes de
argumentos y recuentos, no contenidos del correo ni credenciales.

Cada consulta admite hasta 31 días y 200 filas de salida. Se examinan como máximo
los 1.000 UID más recientes de la búsqueda; la respuesta declara los límites y
deja el recuento total sin dato cuando el escaneo es parcial. Las referencias
combinan UIDVALIDITY y UID. No leído no significa sin responder; las coincidencias
de asuntos con palabras de formularios no prueban errores de entrega.

`report:warehouse` incorpora opcionalmente los últimos siete días de correo,
incluido el día actual UTC, sin bloquear el informe de redes si el correo falla.
Las redes siguen usando los siete días completos anteriores. La hoja muestra
por separado los periodos y la cobertura.

La exportación incluye estas secciones:

- `MCP_GESTION`: comparaciones semanales con referencias al informe,
  diferencias, porcentajes con base válida, clics/CTR disponibles, publicidad y
  cobertura de la lectura de correo.
- `MCP_CORREO`: metadatos de la lectura actual; indica expresamente si es parcial
  o falla. Si falla una actualización, conserva los datos anteriores y muestra
  que no se han actualizado. No almacena los cuerpos o adjuntos.
- `MCP_CONSULTAS`: registro editable de hasta 500 asuntos, con canal, tipo,
  prioridad, estado, responsable, próximo paso y fechas. Los contadores indican
  registros, pendientes, vencidos y resueltos de esta tabla; no cuentan el buzón.
  Los datos manuales desde la fila 10 se conservan al exportar de nuevo. Solo las
  cabeceras y contadores se regeneran. El filtro y los desplegables se crean al
  inicializar la pestaña.

Si reutilizas una hoja con un registro de consultas anterior, copia sus registros
a partir de la fila 10 de `MCP_CONSULTAS` tras inicializarla. Usa las pestañas
`MCP_*` exclusivamente para este informe y su registro de consultas.
