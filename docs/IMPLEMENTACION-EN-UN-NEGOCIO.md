# Implantar Marketing MCP en un negocio: guía para una IA

Última revisión: 25 de octubre de 2026.

## Objetivo y orden de trabajo

Dejar una instalación propia del negocio que permita consultar estadísticas,
analizar posicionamiento orgánico y evaluar campañas. La gestión de campañas
se habilita después de verificar cuentas, medición y permisos.

Ruta inicial: **inventario del negocio → medición web → GA4 → Search Console →
lectura de publicidad → verificación → despliegue → campañas autorizadas**.
Business Profile, Meta, reservas, pagos y BigQuery se añaden según necesidad.
BigQuery no es requisito para consultar directamente GA4, SEO o publicidad.

Lee primero estos archivos del proyecto:

- [README](../README.md): instalación, herramientas y arquitectura.
- [Variables de entorno](../.env.example): configuración disponible.
- [Adaptación](ADAPTING.md): eventos, ingresos y contrato de reservas.
- [Campañas de Google Ads](../deploy/ADS-CAMPAIGN-CREATION.md): borradores y creación.
- [Validación de configuración](../src/config/env.ts): requisitos que aplica el código.

Revisa sus versiones antes de ejecutar comandos. Las consolas y requisitos de
los proveedores cambian; vuelve a consultar sus documentos oficiales al implantar.
Los ejemplos de este documento son ficticios y deben adaptarse al negocio.

## 1. Recoger el contexto y definir el resultado

Consulta la información disponible y pide al responsable únicamente lo que falte.
Completa esta ficha antes de conectar cuentas:

| Dato | Qué debe quedar definido |
| --- | --- |
| Identidad | Nombre, identificador interno y dominio del negocio |
| Oferta | Productos o servicios, ubicación, idiomas y mercados atendidos |
| Objetivo | Venta, reserva, solicitud de presupuesto, contacto o visita al local |
| Conversión principal | Acción concreta que cuenta como resultado y cómo se verifica |
| Valor comercial | Importe vendido, depósito cobrado, lead o ingreso confirmado; distinguirlos |
| Métricas | Sesiones, conversiones, contactos, ventas, ingresos, coste y resultado por canal |
| Publicidad | Canales, cuentas, moneda, presupuesto autorizado, fechas y responsable |
| Entorno | Web/CMS, acceso al código o gestor de etiquetas, servidor, dominio MCP y cliente de IA |
| Comparabilidad | Zona horaria y moneda de cada fuente; periodo de referencia |
| Responsables | Dueño de cuentas, persona que autoriza gasto y persona que mantiene el servidor |

**Entregable:** crea `docs/IMPLANTACION-ESTADO.md` en la copia del negocio con
la ficha, fases y estado de cada integración. Usa `pendiente`, `en curso`,
`verificado`, `no aplica` o `bloqueado`, y anota la evidencia o el requisito que falta.
Guarda ahí identificadores y referencias a la ubicación de secretos, nunca los secretos.

## 2. Inventariar cuentas y capacidades necesarias

| Necesidad | Integración | Acceso que debe facilitar el negocio |
| --- | --- | --- |
| Estadísticas web y conversiones | GA4 | Propiedad correcta y permiso de lectura |
| Tráfico y posicionamiento orgánico | Search Console | Propiedad verificada y acceso a sus datos |
| Búsquedas y acciones de un local | Google Business Profile, opcional | Cuenta autorizada sobre la ubicación |
| Rendimiento y gestión de anuncios en Google | Google Ads | Cuenta publicitaria y autorización OAuth |
| Rendimiento de anuncios en Instagram/Facebook | Meta Ads, opcional | Cuenta publicitaria y token con acceso a ella |
| Estadísticas sociales orgánicas | Meta social, opcional | Facebook Page y/o Instagram profesional autorizados |
| Reservas e ingresos comerciales | MySQL, opcional | Usuario SELECT y adaptación del esquema |
| Cobros | Stripe, opcional | Clave restringida para leer Payment Intents |
| Histórico propio y consultas SQL | BigQuery, opcional | Proyecto, dataset y permisos separados de lectura/escritura |

Comprueba qué existe antes de crear propiedades o cuentas duplicadas. Verifica
que cada ID corresponde al negocio y distingue cuentas de prueba y producción.

**Límites actuales del MCP:**

- Las herramientas SEO leen datos; no editan páginas, títulos, sitemaps ni robots.txt.
- Business Profile permite lectura; no actualiza la ficha ni responde reseñas.
- Meta Ads permite lectura; no crea, modifica ni activa campañas de Meta.
- Google Ads permite informes y operaciones de escritura opcionales.
- Conectar el MCP no instala etiquetas, eventos, píxeles ni medición de conversiones.
- No hay un panel web de informes incluido. Los resultados se consultan desde un
  cliente MCP; un panel adicional sería otro desarrollo.

**Comprobación:** el responsable conoce qué áreas podrá consultar y cuáles requieren
otra herramienta, acceso al CMS o una ampliación del código.

## 3. Preparar una copia e instalar el servidor local

Usa una copia o repositorio propio para el negocio. No reutilices el `.env`,
credenciales ni datos de otra instalación. Una instalación atiende a un negocio;
`TENANT_ID` identifica esa instalación, no implementa aislamiento multiempresa.

Desde la raíz de la copia, con Node.js y npm instalados:

```powershell
npm ci
if (-not (Test-Path -LiteralPath '.env')) {
    Copy-Item -LiteralPath '.env.example' -Destination '.env'
}
```

Configura en `.env` la identidad real y conserva las escrituras desactivadas:

```dotenv
NODE_ENV=development
HOST=127.0.0.1
PORT=3000
MCP_PATH=/mcp
AUTH_MODE=bearer
TENANT_ID=mi-negocio
TENANT_NAME="Mi negocio"
TENANT_WEBSITE_URL=https://example.com
ALLOWED_HOSTS=localhost,127.0.0.1
GA4_WRITE_ENABLED=false
GOOGLE_ADS_WRITE_ENABLED=false
WAREHOUSE_SYNC_ENABLED=false
```

Genera un token propio en la terminal local y guárdalo como `MCP_BEARER_TOKEN`:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

El marcador de `.env.example` debe sustituirse. Guarda los archivos de credenciales
fuera del repositorio y configura sus rutas absolutas en el entorno del servicio.
No pegues tokens en el chat ni en los documentos de entrega.

```powershell
npm run typecheck
npm test
npm run build
npm run dev
```

**Comprobación:** el servidor arranca y `/healthz` responde. Las pruebas de código
no demuestran todavía acceso a ninguna cuenta externa.

## 4. Definir e instrumentar la medición del negocio

Revisa la web y el seguimiento existente. Documenta para cada conversión: evento,
disparador, parámetros, fuente de verdad y forma de evitar duplicados.

| Modelo | Ejemplo de eventos del negocio | Qué validar |
| --- | --- | --- |
| Comercio electrónico | `view_item`, `add_to_cart`, `begin_checkout`, `purchase` | Compra confirmada, ID de transacción, moneda e importe |
| Servicios con contactos | `page_view`, `generate_lead`, `sign_up` si procede | Contacto enviado con éxito; distinguirlo de un simple clic |
| Reservas | Eventos de selección y checkout del sitio, más `purchase` si hay venta | Reserva confirmada, cancelaciones, valor total y depósito |

La instalación de etiquetas y eventos se hace en la web o su gestor de etiquetas.
Valida los eventos en el modo de depuración de GA4 y después en informes.
Para compras, verifica `transaction_id`, `value`, `currency` y los artículos que
correspondan. Referencia: [medición de comercio electrónico de GA4](https://developers.google.com/analytics/devguides/collection/ga4/ecommerce).

Define una nomenclatura UTM consistente para enlaces publicitarios, por ejemplo:

```text
https://example.com/servicio?utm_source=google&utm_medium=cpc&utm_campaign=servicio_zona
```

Comprueba que redirecciones, formularios y checkout conservan la atribución
necesaria. Si el negocio registra ventas en su base de datos, verifica la captura
de UTM y de identificadores de clic como `gclid` cuando estén disponibles.
Revisa la configuración de consentimiento del sitio con el responsable del negocio.

**Comprobación:** una acción de prueba autorizada se registra una vez, en la
propiedad correcta y con el significado esperado. Si no hay medición fiable,
documenta ese bloqueo antes de evaluar rentabilidad o ampliar inversión.

## 5. Conectar GA4 para las estadísticas

1. Identifica la propiedad numérica y el flujo web del negocio.
2. En el proyecto Google Cloud de las credenciales, habilita Analytics Data API.
3. Usa una identidad de servicio con acceso de lectura a la propiedad o ADC
   de usuario para pruebas locales. El acceso IAM al proyecto Cloud por sí solo
   no concede acceso a los datos de la propiedad.
4. Configura `GA4_PROPERTY_ID`; `GA4_MEASUREMENT_ID` es el identificador `G-...`
   del flujo, informativo para este servidor. No son intercambiables.
5. Si usas archivo de servicio, indica su ruta en `GOOGLE_APPLICATION_CREDENTIALS`.

Referencia de acceso y primera consulta:
[Google Analytics Data API](https://developers.google.com/analytics/devguides/reporting/data/v1/quickstart).

Si eliges ADC de usuario para pruebas locales y tienes Google Cloud CLI,
autoriza los scopes de las lecturas que vas a usar. Este ejemplo cubre GA4 y
Search Console; deja `GOOGLE_APPLICATION_CREDENTIALS` vacío para utilizar ADC:

```powershell
gcloud auth application-default login --scopes="https://www.googleapis.com/auth/cloud-platform,https://www.googleapis.com/auth/analytics.readonly,https://www.googleapis.com/auth/webmasters.readonly"
```

Después concede a ese mismo usuario acceso a ambas propiedades. En producción,
documenta la identidad elegida y evita depender de una sesión personal local.

Adapta los eventos permitidos y el embudo a lo que realmente mide el sitio:

```dotenv
# Ejemplo para un negocio que capta contactos:
GA4_CUSTOM_EVENTS=page_view,generate_lead,sign_up
GA4_FUNNEL_EVENTS=page_view,generate_lead
```

`GA4_BOOKING_TOTAL_METRIC` usa `purchaseRevenue` por defecto. Los informes de
ingresos filtran `purchase`. Configurar un embudo de leads no cambia ese cálculo.
Para un negocio sin ventas medidas, usa contactos como resultado y no presentes
ingresos o ROAS como si estuvieran verificados. `analytics_overview` conserva
contadores específicos de compras/reservas; usa `analytics_events` o
`analytics_segment_report` para otros modelos.

Las secciones del sitio son opcionales: requieren la instrumentación descrita
en [ADAPTING.md](ADAPTING.md). Crear audiencias requiere Analytics Admin API,
permisos adicionales y habilitar explícitamente `GA4_WRITE_ENABLED`; no es
necesario para las estadísticas iniciales.

**Comprobación:** compara una consulta MCP y un informe GA4 con las mismas
fechas, filtros y métricas. Documenta zona horaria y diferencias de alcance.

## 6. Conectar Search Console para posicionamiento

1. Localiza la propiedad verificada del negocio y concede acceso a la identidad
   de consulta. Habilita Search Console API en su proyecto de credenciales.
2. Configura `SEARCH_CONSOLE_SITE_URL` exactamente como está registrada:
   `sc-domain:example.com` o una propiedad de prefijo como `https://example.com/`.
3. Verifica que la autorización incluye `webmasters.readonly`.
4. Prueba `seo_performance`, `seo_queries` y `seo_pages` sobre un periodo con datos.
5. Registra una línea base por consultas, páginas, dispositivos y mercados relevantes.

La API devuelve las filas principales y no garantiza todas las combinaciones.
Respeta `limited_to_top_rows`; la posición es una métrica del informe, no una
promesa de ranking. Referencias: [autorización](https://developers.google.com/webmaster-tools/v1/how-tos/authorizing?hl=en)
y [consultas Search Analytics](https://developers.google.com/webmaster-tools/v1/searchanalytics/query).

Prepara una lista de acciones SEO con evidencia: página afectada, consulta,
medición observada, cambio propuesto y métrica que permitirá evaluarlo.
La ejecución de cambios técnicos o de contenido requiere acceso al sitio y se
gestiona por separado; el MCP SEO incluido solo consulta datos.

**Comprobación:** una página y una consulta conocidas aparecen en el informe
esperado. La falta de datos recientes no se interpreta automáticamente como fallo.

## 7. Conectar Business Profile si hay un local

1. Verifica que el negocio tiene una ubicación administrada por la cuenta elegida.
2. Revisa acceso y APIs requeridas, incluidas Account Management, Business
   Information, Performance y el servicio de reseñas que usa el conector.
3. Configura `GOOGLE_BUSINESS_OAUTH_CLIENT_ID`,
   `GOOGLE_BUSINESS_OAUTH_CLIENT_SECRET` y `GOOGLE_OAUTH_EXPECTED_EMAIL`.
4. Autoriza y descubre los identificadores:

```powershell
npm run oauth -- business --write
npm run business-discover
# Sustituye LOCATION_ID por el ID confirmado; añade --account-id si hace falta.
npm run business-discover -- --write --location-id=LOCATION_ID
```

Reinicia el servidor y consulta `business_profile_overview` y rendimiento.
Si la primera llamada falla por cuota, comprueba acceso del proyecto y cuota
antes de repetir OAuth. Consulta los [requisitos oficiales de Business Profile](https://developers.google.com/my-business/content/prereqs).

**Comprobación:** nombre y ubicación correctos, lectura real y limitaciones
registradas. Las reseñas o acciones de la ficha no equivalen a ventas confirmadas.

## 8. Conectar Google Ads inicialmente para lectura

1. Confirma la cuenta anunciante y su ID de diez dígitos sin guiones.
2. Habilita Google Ads API y verifica el nivel de acceso del proyecto Cloud
   que contiene el cliente OAuth. Debe permitir consultar la cuenta elegida.
3. Configura `GOOGLE_ADS_CUSTOMER_ID`. Usa `GOOGLE_ADS_LOGIN_CUSTOMER_ID`
   solo cuando el acceso pase por una cuenta administradora.
4. Crea o reutiliza un cliente OAuth autorizado para esta instalación y configura
   `GOOGLE_ADS_OAUTH_CLIENT_ID`, `GOOGLE_ADS_OAUTH_CLIENT_SECRET` y
   `GOOGLE_OAUTH_EXPECTED_EMAIL`.
5. Usa el flujo implementado en este repositorio:

```powershell
npm run oauth -- ads --write
```

El callback local es `http://127.0.0.1:8787/oauth2callback`; el cliente debe
admitirlo. El helper comprueba la cuenta elegida y almacena el refresh token.
Habilitar `--write` aquí guarda credenciales en `.env`; no activa escrituras de anuncios.
El conector Ads incluido usa OAuth de usuario, aunque Google soporte otros flujos.

A fecha de revisión, Google gestiona el acceso a Ads API por proyecto Cloud tras
la retirada de developer tokens del 9 de septiembre de 2026. No sigas guías
antiguas sin comprobarlas. `GOOGLE_ADS_DEVELOPER_TOKEN` permanece opcional en
este código. Referencia: [cambios de acceso a Google Ads API](https://developers.google.com/google-ads/api/docs/api-policy/developer-token).

Conserva `GOOGLE_ADS_WRITE_ENABLED=false`, reinicia el servicio y consulta
`ads_overview`, `ads_campaigns`, `ads_keywords` y `ads_search_terms`.
Comprueba cuenta, moneda, fechas y gasto contra la consola. Usa `ads_query`
si necesitas campos de configuración no incluidos en los informes resumidos.

**Comprobación:** la lectura funciona sobre la cuenta correcta. Los valores de
conversión atribuidos por Google no se presentan automáticamente como ventas reales.

## 9. Conectar Meta Ads y redes sociales si se utilizan

Para publicidad, configura `META_ADS_ACCOUNT_ID` y un
`META_ADS_ACCESS_TOKEN` de usuario o sistema con `ads_read` y acceso a esa cuenta.
Verifica los permisos y vigencia del token con el administrador de Meta.
Este conector no utiliza el token de la Page como sustituto del publicitario.
Antes de obtenerlo, revisa la [autorización oficial de Marketing API](https://developers.facebook.com/docs/marketing-api/get-started/authorization/)
para el modelo de aplicación y activos del negocio.

Consulta `meta_ads_account`, campañas e insights. Para investigar actividad
histórica, no te limites al listado de campañas actualmente activas:

```powershell
npm run smoke -- call meta_ads_campaigns active_only=false
npm run smoke -- call meta_ads_insights from=2026-10-01 to=2026-10-07 platform=all daily=true
```

Sustituye las fechas por un periodo cerrado conocido. El gasto de insights usa
unidades monetarias principales; los presupuestos de entidades usan unidades
menores. Las fechas siguen la zona de la cuenta. No sumes alcance como si fueran
personas únicas entre filas ni equipares valores atribuidos a ingresos comerciales.

Para actividad orgánica, configura por separado `META_ACCESS_TOKEN` y los IDs
de Instagram profesional o Facebook Page. Revisa los helpers `meta-token` del
README. La medición de conversiones mediante píxel o integración del sitio se
implanta fuera de este MCP.

**Comprobación:** cuenta, moneda y plataforma correctas y una lectura comparable
con la consola. Crear o gestionar campañas de Meta requiere otra integración;
no prometas esa capacidad con las herramientas actuales.

## 10. Añadir ingresos comerciales y BigQuery cuando sean necesarios

### Reservas y pagos

Si existe un sistema de reservas, adapta el conector o crea vistas compatibles
antes de configurar `BOOKINGS_DATABASE_URL`. Sigue el contrato exacto de
[ADAPTING.md](ADAPTING.md). Usa un usuario MySQL de lectura y verifica importes,
fechas, cancelaciones y atribución contra un caso conocido.

Stripe es opcional y se consulta con clave restringida mediante
`STRIPE_RESTRICTED_KEY`. Los cobros, los depósitos y el valor total de una venta
son medidas distintas. El CRM de leads o una tienda con otro esquema necesita
un adaptador adicional para aportar sus resultados comerciales.

`ads_conversion_performance` calcula resultados comerciales con el conector
de reservas incluido. Si falta, hay atribución incompleta o el negocio usa otro
CRM, registra la limitación; no inventes CPA o ROAS comercial.

### Histórico en BigQuery

1. Configura proyecto, facturación cuando corresponda, ubicación y dataset.
2. Adapta `YOUR_PROJECT_ID`, dataset y ubicación en las migraciones de
   [schemas](../src/warehouse/schemas/README.md) y aplícalas con identidad administrativa.
3. Concede a la identidad del MCP `roles/bigquery.jobUser` y lectura del dataset.
4. Usa una identidad distinta para sincronización, con permiso de escritura;
   configúrala en `WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS`.
5. Habilita `WAREHOUSE_SYNC_ENABLED=true` únicamente en el proceso escritor,
   ejecuta un intervalo pequeño de un proveedor y concilia los resultados.
6. Después programa el temporizador y verifica sus ejecuciones y errores.

En este código, declarar `GOOGLE_CLOUD_PROJECT` configura también el conector
BigQuery. No lo rellenes solo para identificar un proyecto OAuth si no vas a
usar BigQuery. Dataset, allowlist y ubicación deben coincidir en SQL y entorno.

```powershell
# Solo con esquema, permisos y proceso escritor preparados:
npm run sync -- --provider=ga4 --from=2026-10-01 --to=2026-10-07
```

La sincronización implementada incluye `ga4`, `search_console`, `google_ads`,
`google_business`, `meta` y `bookings`. No incluye Stripe ni Meta Ads.
Las reservas exigen además `NODE_ENV=production`,
`BOOKINGS_SYNC_PRODUCTION_SOURCE=true` y `BOOKINGS_EXPECTED_DATABASE` explícito.
Las ventanas truncadas requieren reducir el periodo o revisar límites.

La vista inicial `marketing_attribution`, usada por `marketing_analysis_dataset`,
se basa en reservas. No une automáticamente todas las fuentes. Para un informe
multicanal, diseña consultas o vistas adicionales con claves, granularidad,
moneda y atribución definidas. Los agregados GA4 sincronizados tampoco sustituyen
una exportación nativa de eventos para recorridos individuales.

**Comprobación:** carga conocida conciliada con su fuente, sin duplicados ni
mezcla de negocios. El histórico se declara disponible desde la fecha verificada.

## 11. Verificar el conjunto antes del despliegue

Con el servidor local arrancado, usa otra terminal. Cambia las fechas por un
periodo con datos ya procesados y ejecuta solo las fuentes habilitadas:

```powershell
$fechaInicio = '2026-10-01'
$fechaFin = '2026-10-07'
npm run smoke -- tools
npm run smoke -- resources
npm run smoke -- health
npm run smoke -- call analytics_overview start_date=$fechaInicio end_date=$fechaFin
npm run smoke -- call seo_performance start_date=$fechaInicio end_date=$fechaFin
npm run smoke -- call ads_overview from=$fechaInicio to=$fechaFin
npm run smoke -- call business_profile_overview
npm run smoke -- call meta_ads_account
```

Registra en el documento de estado qué llamada se hizo, fecha, ID de cuenta,
periodo, resultado y limitaciones. No vuelques respuestas completas con datos
sensibles. Revisa `partial`, `truncated`, avisos y paginación antes de concluir.

Ten en cuenta el comportamiento actual:

- `/healthz` confirma que el proceso responde.
- `/readyz` informa cuántos conectores aparecen configurados; no prueba sus permisos.
- `configured` no garantiza por sí solo una lectura real satisfactoria.
- `marketing_data_health` puede devolver `degraded` por integraciones opcionales
  no configuradas. Evalúa los componentes requeridos para este negocio.
- `not_configured` significa falta de integración, no cero actividad.

**Comprobación:** cada integración requerida tiene al menos una lectura real
contrastada. Las diferencias de zona horaria, moneda, atribución, filtros o
frescura quedan identificadas; no se exige igualdad entre métricas distintas.

## 12. Desplegar y conectar la IA

1. Elige servidor y un dominio propio, por ejemplo `mcp.example.com`.
2. Instala dependencias, compila y configura `NODE_ENV=production`.
3. Despliega con Docker o adapta las unidades de `deploy/systemd/` y Nginx.
   Crea usuarios y directorios y sitúa las credenciales donde el servicio pueda
   leerlas con sus restricciones de filesystem.
4. Configura HTTPS, certificados, dominio en `ALLOWED_HOSTS` y orígenes reales
   del cliente en `ALLOWED_ORIGINS`. Mantén el proceso en loopback cuando el
   proxy esté en el mismo host y desactiva buffering para MCP.
5. Elige autenticación que admita el cliente: bearer para clientes compatibles
   u OAuth con issuer, audience y sujetos permitidos. `AUTH_MODE=none` no es
   válido en producción. OAuth de los proveedores y OAuth de acceso al MCP
   son configuraciones diferentes.
6. Configura el cliente de IA con la URL HTTPS terminada en `/mcp` y su método
   de autenticación. Este servidor exige MCP `2026-07-28`; comprueba compatibilidad.
7. Lista herramientas y recursos y realiza una lectura conocida desde ese cliente.

Para verificar un endpoint remoto en modo bearer, `smoke` admite
`MCP_SMOKE_URL`. El helper no implementa el login o la renovación OAuth del
cliente: valida ese flujo desde un cliente compatible. El Nginx de ejemplo
incluye `/healthz`, `/mcp` y descubrimiento OAuth; `/readyz` se comprueba localmente
salvo que añadas una ruta de proxy deliberadamente.

Mantén separados el entorno del servidor MCP y el del escritor del almacén.
El temporizador de ejemplo ejecuta la sincronización a las 04:15 UTC con retraso
aleatorio; adáptalo a la disponibilidad de datos y operación del negocio.

**Comprobación:** el cliente autorizado accede y una llamada MCP sin autenticación
válida se rechaza. Reiniciar el servicio conserva configuración e integración.

## 13. Preparar y gestionar campañas con autorización

Primero entrega un plan concreto: objetivo, cuenta, mercado, idioma, fechas,
landing, medición, textos, palabras clave, segmentación, puja, moneda y presupuesto.
Identifica si la conversión mide venta, lead o una acción intermedia.

Para el flujo de borradores de Google Ads:

1. Confirma que las lecturas y la medición funcionan y que existe autorización
   para habilitar la gestión de campañas de esa cuenta.
2. Habilita `GOOGLE_ADS_WRITE_ENABLED=true`. Con OAuth, configura y obtén
   `marketing:write` mediante `MCP_OAUTH_REQUIRED_SCOPE` y el proveedor de identidad.
   Con bearer, mantén un token válido y restringe su distribución.
3. Ajusta los límites `GOOGLE_ADS_MAX_DAILY_BUDGET` y
   `GOOGLE_ADS_MAX_TOTAL_BUDGET` al alcance aprobado. Los valores de ejemplo
   no son una recomendación de inversión para el negocio.
4. Prepara JSON conforme a `campaignPlanSchema` en
   `src/tools/ads/campaign-drafts.ts`: presupuesto diario o total, moneda, idiomas,
   puja, segmentación `proximity` o `geo_target_ids`, grupos, palabras y anuncios.
   Los presupuestos totales exigen inicio y fin.
5. Puedes verificar el plan sin crear recursos con:

```powershell
npm run ads:preflight -- --plan=/ruta/plan-revisado.json
```

6. Llama a `ads_prepare_campaign`, muestra el plan completo devuelto y recoge
   aprobación explícita del responsable para esa creación.
7. Llama a `ads_create_campaign` con el `draft_id` y la confirmación exactos.
   El borrador vence a los 30 minutos y se utiliza una vez; la campaña nace PAUSED.
8. Verifica configuración e IDs creados y registra el resultado. La activación
   que pueda generar gasto debe estar cubierta por la autorización del responsable.

`ads_api_request` permite también modificar, activar o eliminar recursos y no
aplica la confirmación ni los límites presupuestarios de los borradores. No lo
trates como una API acotada por esos límites. Revisa el endpoint, usa `validateOnly`
cuando corresponda y verifica la respuesta, incluidos errores parciales.
Ante timeout o resultado ambiguo de una escritura, consulta la cuenta antes de
repetirla para evitar duplicar operaciones.

El límite diario es un presupuesto medio, no un techo absoluto de cobro diario.
La creación PAUSED y las validaciones tampoco prueban aprobación de anuncios.
Los detalles del flujo están en [la documentación de campañas](../deploy/ADS-CAMPAIGN-CREATION.md).

**Comprobación:** configuración verificada, autorización registrada, campaña en
el estado aprobado y plan de seguimiento. Para Meta, gestiona la ejecución por
su herramienta autorizada hasta disponer de una integración de escritura propia.

## 14. Establecer informes y seguimiento

Acuerda frecuencia, responsables y umbrales del negocio; no inventes objetivos
de rentabilidad. Un esquema de trabajo que se puede adaptar:

| Frecuencia | Revisión | Entrega |
| --- | --- | --- |
| Tras instalar o cambiar medición | Eventos, cuentas y lecturas de muestra | Evidencia de medición y configuración verificadas |
| Diaria mientras haya campañas | Gasto, entrega, conversiones y fallos de medición | Incidencias y acciones dentro del alcance autorizado |
| Semanal | Adquisición, páginas y consultas SEO, campañas y embudo | Informe comparado con periodo equivalente y lista de acciones |
| Mensual | Resultados comerciales, coste, estacionalidad y calidad de datos | Evaluación de objetivos y propuesta de próximos cambios |

Cada informe debe indicar fechas, fuente, cuenta, moneda, zona horaria y límites.
Muestra CPL para leads medidos; CPA comercial o ROAS solo cuando sus resultados
e ingresos estén verificados. Los ingresos atribuidos por distintas plataformas
pueden solaparse: no los sumes como ventas incrementales demostradas.

Programar informes o alertas es una tarea adicional: este repositorio incluye
el temporizador de sincronización, no una automatización completa de informes.
Define canal, destinatarios y autorización antes de añadir envíos automáticos.

## 15. Entregar el estado para la siguiente IA

Completa `docs/IMPLANTACION-ESTADO.md` con esta estructura, sin secretos:

```markdown
# Estado de implantación

## Negocio y alcance
- Identidad, dominio, objetivo y conversión principal:
- Moneda y zonas horarias por fuente:
- Integraciones requeridas / no aplicables:

## Entorno
- Repositorio y versión desplegada:
- Endpoint y protocolo MCP:
- Método de autenticación:
- Ubicación de configuración y referencias a secretos, sin sus valores:
- Responsable técnico y responsable de campañas:

## Verificaciones
| Integración | Estado | Cuenta/propiedad | Prueba y fecha | Resultado y límites |
| --- | --- | --- | --- | --- |

## Campañas
- Alcance autorizado y presupuesto:
- IDs y estado de campañas:
- Medición verificada y fecha:
- Cambios aprobados pendientes / cambios que requieren aprobación:

## Operación y pendientes
- Frecuencia de sync, último resultado y responsable:
- Frecuencia y destinatario de informes acordados:
- Bloqueos concretos, acción necesaria y quién debe resolverlos:
- Próximo paso ejecutable:
```

La implantación está lista cuando las fuentes requeridas tienen lecturas
verificadas, la medición corresponde al objetivo del negocio, el cliente MCP
puede usarlas, y los límites y tareas pendientes están documentados. Un proveedor
opcional no disponible no impide entregar el resto con su alcance explícito.

### Instrucción para retomar el trabajo

```text
Implanta o continúa Marketing MCP para este negocio siguiendo
docs/IMPLEMENTACION-EN-UN-NEGOCIO.md y docs/IMPLANTACION-ESTADO.md si existe.
Lee README.md, .env.example y docs/ADAPTING.md y contrástalos con el código actual.
Primero identifica el objetivo, las cuentas y el estado de medición. Reutiliza
el trabajo verificado y pide solo la información o el acceso que falte.
Mantén secretos fuera del chat y de los documentos. Verifica cada conector con
una lectura real y distingue falta de configuración de ausencia de actividad.
No des por autorizada una campaña por el hecho de estar documentada en esta guía.
Prepara los cambios publicitarios para revisión y ejecuta solo el alcance aprobado.
Actualiza el documento de estado con evidencias, límites y el próximo paso.
```
