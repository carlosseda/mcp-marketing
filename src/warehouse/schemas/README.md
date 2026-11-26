# BigQuery schemas

These migrations are administrative deployment artifacts. The MCP runtime and its `bigquery_query` tool cannot execute them because DDL is blocked.

Before applying a migration:

1. replace `YOUR_PROJECT_ID` with the Google Cloud project ID;
2. replace `marketing` with your `BIGQUERY_DATASET` if different, and confirm the dataset location (`EU` by default);
3. run it with a separate migration identity that has schema-management permissions;
4. give the MCP runtime only `roles/bigquery.jobUser` and dataset-level `roles/bigquery.dataViewer`;
5. use a separate sync identity with `roles/bigquery.jobUser` and dataset-level `roles/bigquery.dataEditor`.

The API server never imports the warehouse writer. Only `dist/sync.js` can execute DML, and it refuses to start unless `WAREHOUSE_SYNC_ENABLED=true`.

Migrations are additive. Do not edit an already-applied file; add a new numbered migration.


Para usar BigQuery sandbox, selecciona `WAREHOUSE_WRITE_MODE=load`. En ese modo
el escritor usa trabajos de carga, reposición de particiones y eventos de registro
append-only. No necesita DML. La identidad de sincronización sigue separada de la
identidad de consulta. La retención automática del sandbox se mantiene; no apliques
la migración 002 para intentar eludir las limitaciones de una cuenta sandbox.

La migración 003 añade las tablas de las dos identidades de LinkedIn. Las series
históricas usan `date` y las capturas actuales usan `snapshot_date`. Las cuatro
tablas se particionan por su fecha correspondiente y conservan la retención del
dataset. `payload_json` es una cadena JSON del proveedor, consultable con
`JSON_VALUE`; no incluye tokens. Los seguidores actuales y las altas diarias
se guardan por separado y no deben sumarse como si fueran el mismo indicador.

La migración 004 añade las capturas de página/publicaciones de Facebook y de
cuenta/campañas de Meta Ads, además del informe publicitario diario. Los snapshots
se particionan por fecha de consulta; los informes usan la fecha local de la cuenta
publicitaria y conservan su zona horaria y moneda. El gasto usa NUMERIC; los
contadores desconocidos son NULL. Las respuestas publicitarias vacías no generan
filas de rendimiento artificiales. No se amplían permisos ni se crean campañas.
