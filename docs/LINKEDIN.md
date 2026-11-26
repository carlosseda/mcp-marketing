# LinkedIn: conectar la página de empresa

El conector consulta Community Management API con GET: organizaciones administradas,
metadatos de la página, publicaciones, estadísticas orgánicas de contenido,
seguidores y visitas. No publica, comenta, modifica páginas ni consulta informes
de campañas. Las ideas se elaboran en el asistente a partir de estos datos.

## Autorizar

1. En la app aprobada, Auth, registrar exactamente:
   `http://localhost:8788/linkedin/callback`.
2. En el archivo privado `.env` de esta instalación, guardar los valores de
   **esa misma app**. No compartir secretos ni tokens:
   ```dotenv
   LINKEDIN_APP_ID=ID_NUMERICO_DE_LA_APP
   LINKEDIN_CLIENT_ID=CLIENT_ID_DE_LA_APP
   LINKEDIN_CLIENT_SECRET=SECRETO_DE_LA_APP_APROBADA
   LINKEDIN_API_VERSION=202610
   LINKEDIN_MAX_ROWS=100
   LINKEDIN_TIMEOUT_MS=30000
   ```
3. Desde la carpeta del proyecto:
   ```powershell
   npm run linkedin -- oauth
   ```
   Abrir el enlace en el mismo ordenador. Autorizar con el perfil personal que
   administra la página del negocio. El comando solicita `rw_organization_admin` y
   `r_organization_social`; el primero también permite gestión en LinkedIn,
   pero el MCP solo registra herramientas de lectura.
   La app y sus permisos deben estar aprobados; el ID de app es una referencia
   local, no una prueba automática de que el Client ID pertenece a ella.
4. Al completar el intercambio, el token y su caducidad se guardan en `.env`
   sin imprimirse. Se vacía la selección anterior de organización.
5. Descubrir las páginas autorizadas:
   ```powershell
   npm run linkedin -- discover
   ```
6. Elegir el ID numérico de la organización confirmada en la respuesta:
   ```powershell
   npm run linkedin -- select --organization-id=ID_NUMERICO
   ```
   Este ID no es el ID de la app. El comando comprueba el rol ADMINISTRATOR
   aprobado y lee sus metadatos antes de guardar la selección.

Si el puerto está ocupado, usar `oauth --port=8789` y registrar el nuevo callback
exacto en Auth. Si LinkedIn rechaza HTTP local, revisar las políticas del portal
para esa app antes de continuar; el helper local no proporciona un callback HTTPS.
No usar el token de Conversions API de Campaign Manager.

## Verificar

Reiniciar el MCP con su método habitual; en otra terminal:

```powershell
npm run smoke -- call linkedin_organization
npm run smoke -- call linkedin_posts max_rows=10
npm run smoke -- call linkedin_content_statistics from=AAAA-MM-DD to=AAAA-MM-DD
npm run smoke -- call linkedin_followers_statistics from=AAAA-MM-DD to=AAAA-MM-DD
npm run smoke -- call linkedin_page_statistics
```

Los informes usan días UTC. En contenido y seguidores, `to` se convierte al
inicio del día siguiente, exclusivo. Page Statistics documenta el inicio
exclusivo y el final inclusivo: la respuesta incluye `date_boundary_note`,
y no afirma equivalencia exacta con fechas inclusivas de la interfaz.
Omitir ambas fechas solicita el histórico que el proveedor conserve;
Share Statistics conserva una ventana móvil de 12 meses. No hay garantía de
histórico completo. No sumar alcance único ni facetas demográficas.
Las estadísticas de contenido excluyen actividad patrocinada.
Las publicaciones pueden contener texto patrocinado, pero no informes de Ads.
Los límites generan `truncated=true`; no tratar resultados truncados como totales.

Un 401 requiere renovar la autorización. Un 403 puede indicar scopes, aprobación
o rol de página insuficientes. Un 429 requiere esperar; no reintentar en bucle.
El helper no promete renovación automática ni tokens permanentes.

## Referencias

- https://learn.microsoft.com/en-us/linkedin/shared/authentication/authorization-code-flow
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/organization-access-control-by-role
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/shares/posts-api
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/share-statistics
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/follower-statistics
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/organizations/page-statistics

## Perfil personal y empresa: autorización conjunta

El conector personal consulta exclusivamente al miembro autenticado mediante:
- `linkedin_member_profile`: identidad básica y comprobación del perfil esperado.
- `linkedin_member_post_statistics`: analítica agregada de sus publicaciones.
- `linkedin_member_followers_statistics`: seguidores históricos o por fechas.

Requiere que la aplicación tenga disponibles `r_basicprofile`,
`r_member_postAnalytics` y `r_member_profileAnalytics`. La lista de permisos de la
app no equivale al consentimiento del usuario. LinkedIn invalida tokens anteriores al cambiar los scopes; para usar el mismo perfil y app con la empresa, autorizar conjuntamente.

Usa el identificador del perfil que administra la organización. El callback
debe estar registrado en la app:
```powershell
npm run linkedin -- member-oauth --expected-vanity=IDENTIFICADOR_DEL_PERFIL --with-organization
```
Abrir el enlace en este ordenador y entrar con ese perfil personal. Antes de
guardar, el helper consulta `/v2/me` y exige que su `vanityName` coincida.
Si no coincide o LinkedIn no devuelve la identidad, no almacena el token nuevo.
Con --with-organization comprueba también el rol ADMINISTRATOR aprobado sobre la
organización ya seleccionada y lee sus metadatos. Solo después guarda el token
conjunto en las variables personales y de empresa; conserva la selección de
organización. Los dos conectores usan los mismos permisos consentidos sin
alternar scopes. No ejecutar OAuth con scopes distintos para renovar solo uno.

El resultado queda en el `.env` privado:
```dotenv
LINKEDIN_MEMBER_ACCESS_TOKEN=
LINKEDIN_MEMBER_TOKEN_EXPIRES_AT=
LINKEDIN_MEMBER_ID=
LINKEDIN_MEMBER_EXPECTED_VANITY=
```
Reiniciar el MCP y verificar:
```powershell
npm run smoke -- call linkedin_member_profile
npm run smoke -- call linkedin_member_post_statistics metric=IMPRESSION aggregation=TOTAL from=AAAA-MM-DD to=AAAA-MM-DD
npm run smoke -- call linkedin_member_followers_statistics
```

Los informes convierten fechas UTC inclusivas a un final exclusivo del día
siguiente. Los informes diarios exigen un intervalo de como máximo
`LINKEDIN_MAX_ROWS` días. Algunas métricas solo admiten TOTAL. Las respuestas
truncadas se indican y la paginación incompleta genera error. No sumar recuentos
diarios de seguidores ni alcance único. El histórico depende de la retención del
proveedor. El conector ofrece identidad y estadísticas de miembro, con permisos
de lectura para estos datos.

Referencias del perfil:
- https://learn.microsoft.com/en-us/linkedin/shared/integrations/people/profile-api
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/post-statistics
- https://learn.microsoft.com/en-us/linkedin/marketing/community-management/members/follower-statistics
