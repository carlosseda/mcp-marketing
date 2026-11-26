import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { escapeHtml as h, withExpiry } from "../src/diagnostics/status-report.js";
import { loadHealth, warehouseQueries } from "../src/diagnostics/warehouse-report.js";

type Row = Record<string, unknown>;
const labels: Record<string, string> = { meta: "Instagram", linkedin: "LinkedIn empresa", linkedin_member: "LinkedIn personal", facebook: "Facebook", meta_ads: "Meta Ads" };
const heading: Record<string, string> = { provider: "Fuente", health: "Control", status: "Estado registrado", started_at: "Inicio (UTC)", finished_at: "Fin (UTC)", cursor_start: "Desde", cursor_end: "Hasta", rows_written: "Filas escritas", last_success_at: "Último éxito (UTC)", last_success_cursor: "Datos hasta (último éxito)" };

function table(rows: Row[]): string {
  if (!rows.length) return "<p>Sin filas disponibles. No equivale a rendimiento cero.</p>";
  const columns = Object.keys(rows[0]!);
  return `<div class="scroll"><table><thead><tr>${columns.map(key => `<th>${h(heading[key] ?? key.replaceAll("_", " "))}</th>`).join("")}</tr></thead><tbody>${rows.map(row => `<tr>${columns.map(key => `<td>${h(row[key] == null ? "No disponible" : String(row[key]))}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
}

async function main(): Promise<void> {
  const now = new Date();
  const projectName = process.env.TENANT_NAME?.trim() || "Marketing MCP";
  const today = now.toISOString().slice(0, 10);
  const day = (offset: number) => new Date(Date.parse(`${today}T00:00:00Z`) + offset * 86_400_000).toISOString().slice(0, 10);
  const period = { from: day(-7), to: day(-1) };
  const queries = warehouseQueries(process.env.GOOGLE_CLOUD_PROJECT ?? "", process.env.BIGQUERY_DATASET ?? "marketing");
  const endpoint = process.env.MCP_SMOKE_URL ?? `http://${process.env.HOST ?? "127.0.0.1"}:${process.env.PORT ?? "3000"}${process.env.MCP_PATH ?? "/mcp"}`;
  const client = new Client({ name: "marketing-warehouse-report", version: "0.1.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const results: Record<string, { rows: Row[]; available: boolean; reason?: string }> = {};
  try {
    if (process.env.AUTH_MODE !== "none" && !process.env.MCP_BEARER_TOKEN) throw new Error("Local authentication missing");
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: {
      headers: process.env.AUTH_MODE === "none" ? {} : { Authorization: `Bearer ${process.env.MCP_BEARER_TOKEN}` },
    } }), { timeout: 15_000 });
    for (const [name, query] of Object.entries(queries)) {
      try {
        const response = await client.callTool({ name: "bigquery_query", arguments: {
          query, ...(query.includes("@from") ? { parameters: period } : {}), max_rows: 100,
        } }, { timeout: 45_000 });
        const body = response.structuredContent as { rows?: Row[]; truncated?: boolean } | undefined;
        if (response.isError) {
          const missingJobRole = response.content?.some(item => item.type === "text" && typeof item.text === "string" && item.text.includes("bigquery.jobs.create"));
          results[name] = { rows: [], available: false, reason: missingJobRole
            ? "Falta bigquery.jobs.create: revisar el rol Usuario de trabajo de BigQuery en la identidad de lectura."
            : "La consulta no pudo completarse. Revisar el acceso al almacén." };
          process.exitCode = 1;
          continue;
        }
        if (!body?.rows || body.truncated) throw new Error("Incomplete report");
        results[name] = { rows: body.rows, available: true };
      } catch {
        results[name] = { rows: [], available: false };
        process.exitCode = 1;
      }
    }
    // Email is an optional source. Failed authentication must not erase working
    // social metrics or be presented as an empty customer inbox.
    results.email = { rows: [], available: false, reason: "Lectura del correo pendiente o no disponible." };
    results.email_summary = { rows: [], available: false };
    try {
      const emailPeriod = { from: day(-6), to: today };
      const response = await client.callTool({ name: "email_messages", arguments: { ...emailPeriod, max_rows: 200 } }, { timeout: 75000 });
      const body = response.structuredContent as { mailbox?: string; messages?: Row[]; matching_count?: number | null; unread_in_scan?: number | null; truncated?: boolean; scan_truncated?: boolean } | undefined;
      if (!response.isError && body?.mailbox === "INBOX" && Array.isArray(body.messages) && typeof body.truncated === "boolean") {
        results.email = { available: true, rows: body.messages };
        results.email_summary = { available: true, rows: [{ mailbox: body.mailbox, from: emailPeriod.from, to: emailPeriod.to, matching_count: body.matching_count ?? null, rows_returned: body.messages.length, unread_in_scan: body.unread_in_scan ?? null, truncated: body.truncated, scan_truncated: body.scan_truncated ?? false }] };
      }
    } catch { /* Keep a failed optional source visibly unavailable. */ }
  } finally {
    await client.close().catch(() => undefined);
  }
  results.tokens = { available: true, rows: [
    ["LinkedIn empresa", process.env.LINKEDIN_TOKEN_EXPIRES_AT],
    ["LinkedIn personal", process.env.LINKEDIN_MEMBER_TOKEN_EXPIRES_AT],
    ["Meta / Instagram", undefined], ["Meta Ads", undefined],
  ].map(([label, expiresAt]) => {
    const state = withExpiry({ provider: "token", label: label!, status: "unverified", checkedAt: now.toISOString(),
      detail: "Fecha de caducidad registrada; no confirma por sí sola la validez del acceso." }, expiresAt, now);
    return { fuente: label, caducidad_utc: state.expiresAt ? new Date(state.expiresAt).toISOString() : "Sin fecha registrada",
      revision: state.expiresAt ? state.detail : "No hay una fecha registrada para anticipar su renovación." };
  }) };
  const loads = results.loads;
  if (loads?.available) loads.rows = loads.rows.map(row => ({
    provider: labels[String(row.provider)] ?? row.provider, health: loadHealth(row, now), ...Object.fromEntries(Object.entries(row).filter(([key]) => key !== "provider")),
  }));
  const sections: [string, string, string][] = [
    ["loads", "Control de cargas", "La última ejecución se muestra aunque haya fallado. Se agrupan los eventos de cada ejecución para evitar contar el inicio y el final como dos cargas. Filas escritas incluye las particiones repuestas; no significa publicaciones nuevas."],
    ["weekly", "Comparación de cuatro semanas", "Cada fila cubre siete días completos UTC. Compara solo periodos con 7 días con valor; un total con menos días es parcial. No disponible no equivale a cero. Las visualizaciones de Instagram y las impresiones de LinkedIn son métricas distintas."],
    ["instagram", "Instagram · últimos siete días completos", "Visualizaciones e interacciones acumulables; comprueba cuántos días tienen valor. No sumamos alcance diario ni reconstruimos seguidores históricos."],
    ["company", "LinkedIn empresa · últimos siete días completos", "Estadísticas orgánicas de contenido devueltas por la API. Los valores ausentes quedan sin dato."],
    ["member", "LinkedIn personal · últimos siete días completos", "IMPRESSION: impresiones; REACTION: reacciones; COMMENT: comentarios; RESHARE: veces compartido. Cada total corresponde solo a los días con valor."],
    ["facebook", "Facebook · última captura disponible", "Seguidores y Me gusta en la fecha de captura. No son resultados semanales ni incluyen Page Insights."],
    ["followers", "LinkedIn personal · última captura de seguidores", "Total observado en esa fecha; no se suma a las métricas diarias."],
    ["ads", "Meta Ads · última captura disponible", "Cero filas de informe o campañas recuperadas indica una respuesta vacía. No se convierte en gasto cero. El periodo publicitario se interpreta en la zona horaria de la cuenta."],
    ["tokens", "Caducidad de accesos", "Aviso de renovación cuando una fecha registrada está vencida o faltan 14 días o menos. Esta revisión no consulta ni muestra los tokens, ni crea alertas programadas."],
    ["ads_metrics", "Meta Ads · Rendimiento semanal", "Los datos ausentes se mantienen sin dato. No se suma el alcance diario; clics e impresiones se muestran únicamente cuando existen filas de rendimiento."],
    ["email_summary", "Correo · Cobertura de lectura", "Solo INBOX, fecha de recepción UTC. Un correo no leído no equivale a pendiente de respuesta; los resultados pueden estar limitados. No se descargan cuerpos ni adjuntos."],
  ];
  const sectionHtml = sections.map(([key, title, note]) => `<section><h2>${h(title)}</h2><p>${h(note)}</p>${results[key]?.available ? table(results[key]!.rows) : `<p class=warning>${h(results[key]?.reason ?? "No se pudo consultar esta sección. Ejecuta de nuevo el informe.")} No se interpreta como ausencia de actividad.</p>`}</section>`).join("");
  const output = resolve("output/status");
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, "warehouse-report.json"), JSON.stringify({ generatedAt: now.toISOString(), period, results }, null, 2));
  await writeFile(resolve(output, "warehouse-report.html"), `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${h(projectName)} · Informe de redes y cargas</title><style>body{font:16px/1.6 'Segoe UI',sans-serif;background:#f3f6f3;color:#193d30;margin:0}main{max-width:1250px;margin:auto;padding:30px 24px}h1{font-size:36px}h2{font-size:23px}section{background:white;padding:24px;border:1px solid #d8e2dc;border-radius:12px;margin:22px 0}.scroll{overflow-x:auto}table{border-collapse:collapse;width:100%;font-size:14px}th,td{text-align:left;padding:12px;border-bottom:1px solid #d8e2dc;vertical-align:top}th{background:#eef3ef}.warning{color:#8d401e}small{color:#53675b}@media print{body{background:white}section{break-inside:avoid}.scroll{overflow:visible}table{font-size:10px}th,td{padding:5px}}</style><main><header><small>${h(projectName)} · Informe privado</small><h1>Redes sociales y control de cargas</h1><p>Periodo diario UTC: ${h(period.from)} a ${h(period.to)}. Generado: ${h(now.toISOString())}.</p><p>Consulta real del almacén mediante el MCP. Las capturas conservan su propia fecha y pueden ser anteriores al informe.</p></header>${sectionHtml}<footer><p>Actualización manual: <code>npm run report:warehouse</code>, con el MCP iniciado.</p></footer></main></html>`);
  console.log(`Informe guardado: ${resolve(output, "warehouse-report.html")}`);
  for (const row of loads?.rows ?? []) console.log(`${String(row.provider)}: ${String(row.health)}`);
  if (Object.values(results).some(result => !result.available)) console.error("Informe parcial: alguna consulta no pudo completarse.");
}
main().catch(() => { console.error("No se pudo generar el informe. Comprueba que el MCP esté iniciado y que exista acceso a BigQuery."); process.exitCode = 1; });
