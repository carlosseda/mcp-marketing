export const socialProviders = ["meta", "linkedin", "linkedin_member", "facebook", "meta_ads"] as const;

export function loadHealth(row: Record<string, unknown>, now: Date): string {
  if (!row.status) return "Sin ejecuciones registradas";
  if (row.status === "error") return "Error en la última carga";
  const started = Date.parse(String(row.started_at ?? ""));
  if (row.status === "running") return !Number.isFinite(started) || now.getTime() - started > 3_600_000
    ? "Revisar: ejecución abierta hace más de una hora" : "En ejecución";
  if (row.status !== "success") return "Revisar estado";
  const yesterday = new Date(now.getTime() - 86_400_000).toISOString().slice(0, 10);
  const finished = Date.parse(String(row.finished_at ?? ""));
  if (!Number.isFinite(finished) || now.getTime() - finished > 36 * 3_600_000 || String(row.cursor_end ?? "") < yesterday)
    return "Pendiente de actualizar";
  return "Al día";
}

export function warehouseQueries(project: string, dataset: string) {
  if (!/^[a-z][a-z0-9-]{4,61}[a-z0-9]$/.test(project) || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(dataset))
    throw new Error("Invalid warehouse identifier");
  const table = (name: string) => `\`${project}.${dataset}.${name}\``;
  return {
    weekly: `WITH periods AS (
      SELECT week_start FROM UNNEST(GENERATE_DATE_ARRAY(DATE_SUB(DATE(@from), INTERVAL 21 DAY), DATE(@from), INTERVAL 7 DAY)) week_start
    ), raw AS (
      SELECT date, 'Instagram' AS source, 'Visualizaciones' AS metric, impressions AS value FROM ${table("meta_account_daily")} WHERE platform = 'instagram'
      UNION ALL SELECT date, 'Instagram', 'Interacciones', engagement FROM ${table("meta_account_daily")} WHERE platform = 'instagram'
      UNION ALL SELECT date, 'LinkedIn personal', metric, value FROM ${table("linkedin_member_daily")} WHERE metric IN ('IMPRESSION','REACTION','COMMENT','RESHARE')
      UNION ALL SELECT date, 'LinkedIn empresa', 'Impresiones orgánicas', SAFE_CAST(JSON_VALUE(payload_json, '$.totalShareStatistics.impressionCount') AS INT64) FROM ${table("linkedin_company_daily")} WHERE statistic = 'content'
      UNION ALL SELECT date, 'LinkedIn empresa', 'Clics', SAFE_CAST(JSON_VALUE(payload_json, '$.totalShareStatistics.clickCount') AS INT64) FROM ${table("linkedin_company_daily")} WHERE statistic = 'content'
    ), metrics AS (
      SELECT 'Instagram' AS source, 'Visualizaciones' AS metric UNION ALL SELECT 'Instagram','Interacciones'
      UNION ALL SELECT 'LinkedIn personal', metric FROM UNNEST(['IMPRESSION','REACTION','COMMENT','RESHARE']) metric
      UNION ALL SELECT 'LinkedIn empresa','Impresiones orgánicas' UNION ALL SELECT 'LinkedIn empresa','Clics'
    ) SELECT m.source AS fuente, m.metric AS metrica, CAST(p.week_start AS STRING) AS desde,
      CAST(DATE_ADD(p.week_start, INTERVAL 6 DAY) AS STRING) AS hasta,
      COUNT(DISTINCT IF(r.value IS NOT NULL, r.date, NULL)) AS dias_con_valor, SUM(r.value) AS total
      FROM periods p CROSS JOIN metrics m LEFT JOIN raw r ON r.source = m.source AND r.metric = m.metric
        AND r.date BETWEEN p.week_start AND DATE_ADD(p.week_start, INTERVAL 6 DAY) AND r.date <= DATE(@to)
      GROUP BY m.source, m.metric, p.week_start ORDER BY fuente, metrica, desde`,
    loads: `WITH events AS (
      SELECT * FROM ${table("sync_log")}
      QUALIFY ROW_NUMBER() OVER (PARTITION BY sync_id ORDER BY COALESCE(finished_at, started_at) DESC,
        IF(status = 'running', 1, 0)) = 1
    ), latest AS (
      SELECT * FROM events QUALIFY ROW_NUMBER() OVER (PARTITION BY provider ORDER BY started_at DESC, sync_id DESC) = 1
    ), successful AS (
      SELECT provider, finished_at AS last_success_at, cursor_end AS last_success_cursor FROM events WHERE status = 'success'
      QUALIFY ROW_NUMBER() OVER (PARTITION BY provider ORDER BY finished_at DESC, sync_id DESC) = 1
    ) SELECT p AS provider, l.status, CAST(l.started_at AS STRING) AS started_at,
      CAST(l.finished_at AS STRING) AS finished_at, l.cursor_start, l.cursor_end, l.rows_written,
      CAST(s.last_success_at AS STRING) AS last_success_at, s.last_success_cursor
      FROM UNNEST(['meta','linkedin','linkedin_member','facebook','meta_ads']) p
      LEFT JOIN latest l ON l.provider = p LEFT JOIN successful s ON s.provider = p ORDER BY provider`,
    instagram: `SELECT COUNT(*) AS dias_disponibles, COUNT(impressions) AS dias_con_visualizaciones,
      SUM(impressions) AS visualizaciones, COUNT(engagement) AS dias_con_interacciones,
      SUM(engagement) AS interacciones FROM ${table("meta_account_daily")}
      WHERE date BETWEEN @from AND @to AND platform = 'instagram'`,
    member: `SELECT metric AS metrica, COUNT(*) AS dias_disponibles, COUNT(value) AS dias_con_valor,
      SUM(value) AS total FROM ${table("linkedin_member_daily")}
      WHERE date BETWEEN @from AND @to AND metric IN ('IMPRESSION','REACTION','COMMENT','RESHARE') GROUP BY metric ORDER BY metric`,
    company: `SELECT COUNT(*) AS dias_disponibles,
      COUNT(JSON_VALUE(payload_json, '$.totalShareStatistics.impressionCount')) AS dias_con_impresiones,
      SUM(SAFE_CAST(JSON_VALUE(payload_json, '$.totalShareStatistics.impressionCount') AS INT64)) AS impresiones_organicas,
      SUM(SAFE_CAST(JSON_VALUE(payload_json, '$.totalShareStatistics.clickCount') AS INT64)) AS clics
      FROM ${table("linkedin_company_daily")} WHERE date BETWEEN @from AND @to AND statistic = 'content'`,
    facebook: `SELECT CAST(snapshot_date AS STRING) AS fecha_captura, followers_count AS seguidores,
      fan_count AS me_gusta FROM ${table("facebook_page_snapshots")} ORDER BY snapshot_date DESC LIMIT 1`,
    followers: `SELECT CAST(snapshot_date AS STRING) AS fecha_captura, followers_count AS seguidores
      FROM ${table("linkedin_member_snapshots")} ORDER BY snapshot_date DESC LIMIT 1`,
    ads: `SELECT CAST(snapshot_date AS STRING) AS fecha_captura, campaigns_returned AS campanas_recuperadas,
      insight_rows_returned AS filas_de_informe, report_from AS desde, report_to AS hasta,
      currency AS moneda FROM ${table("meta_ads_account_snapshots")} ORDER BY snapshot_date DESC LIMIT 1`,
    ads_metrics: `SELECT COUNT(*) AS filas_de_rendimiento, COUNT(DISTINCT date) AS dias_con_filas,
      SUM(impressions) AS impresiones, SUM(clicks) AS clics, SUM(link_clicks) AS clics_enlace,
      SUM(spend) AS gasto FROM ${table("meta_ads_daily")} WHERE date BETWEEN @from AND @to`,
  };
}
