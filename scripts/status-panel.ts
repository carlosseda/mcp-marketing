import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { z } from "zod";
import { escapeHtml as h, labels, statusLabels, summarizeProbe, withExpiry, type StatusRow } from "../src/diagnostics/status-report.js";

const now = new Date();
const checkedAt = now.toISOString();
const today = checkedAt.slice(0, 10);
const projectName = process.env.TENANT_NAME?.trim() || "Marketing MCP";
const date = (offset: number) => new Date(Date.parse(today + "T00:00:00Z") + offset * 86400000).toISOString().slice(0, 10);
const dates = { from: date(-7), to: date(-1) };
const range = { start_date: dates.from, end_date: dates.to };
const probes: Record<string, { name: string; arguments: Record<string, unknown> }> = {
  email_imap: { name: "email_messages", arguments: { ...dates, max_rows: 100 } },
  google_sheets: { name: "google_sheets_info", arguments: {} },
  meta: { name: "meta_account_overview", arguments: { ...dates, metrics: ["views"] } },
  meta_ads: { name: "meta_ads_account", arguments: {} },
  linkedin: { name: "linkedin_organization", arguments: {} },
  linkedin_member: { name: "linkedin_member_profile", arguments: {} },
  ga4: { name: "analytics_overview", arguments: range },
  google_cloud: { name: "google_cloud_api", arguments: { service_name: "bigquery.googleapis.com" } },
  bigquery: { name: "bigquery_query", arguments: { query: "SELECT 1 AS connection_ok", max_rows: 1 } },
  search_console: { name: "seo_performance", arguments: range },
  google_business: { name: "business_profile_overview", arguments: {} },
};
const calendarSchema = z.object({
  title: z.string().min(1),
  note: z.string(),
  entries: z.array(z.object({
    date: z.iso.date(), channel: z.string(), topic: z.string(), format: z.string(),
    copy: z.string(), asset: z.string(), cta: z.string(), metric: z.string(), companion: z.string(),
  })),
});

async function loadCalendar(path: string | undefined) {
  if (!path) return undefined;
  try {
    return calendarSchema.parse(JSON.parse(await readFile(resolve(path), "utf8")));
  } catch {
    console.error("No se pudo leer el calendario indicado en STATUS_CALENDAR_FILE. Revisa la ruta y el formato JSON.");
    process.exitCode = 1;
    return undefined;
  }
}

async function main(): Promise<void> {
  const calendar = await loadCalendar(process.env.STATUS_CALENDAR_FILE?.trim());
  const endpoint = process.env.MCP_SMOKE_URL ?? `http://${process.env.HOST ?? "127.0.0.1"}:${process.env.PORT ?? "3000"}${process.env.MCP_PATH ?? "/mcp"}`;
  const client = new Client({ name: "marketing-status-panel", version: "0.1.0" }, { versionNegotiation: { mode: { pin: "2026-07-28" } } });
  const rows: StatusRow[] = [];
  let connected = false;
  try {
    if (process.env.AUTH_MODE !== "none" && !process.env.MCP_BEARER_TOKEN) throw new Error("Missing local authentication");
    await client.connect(new StreamableHTTPClientTransport(new URL(endpoint), { requestInit: {
      headers: process.env.AUTH_MODE === "none" ? {} : { Authorization: `Bearer ${process.env.MCP_BEARER_TOKEN}` },
    } }), { timeout: 15_000 });
    connected = true;
    const health = await client.callTool({ name: "marketing_data_health", arguments: { include_components: true } }, { timeout: 45_000 });
    const components = (health.structuredContent as { components?: { provider: string; status: string }[] } | undefined)?.components;
    if (health.isError || !components?.length) throw new Error("Health unavailable");
    const checked = await Promise.all(components.map(async component => {
      const base: StatusRow = { provider: component.provider, label: labels[component.provider] ?? component.provider,
        status: "unverified", detail: "Configuración presente; sin prueba de lectura en este panel.", checkedAt };
      if (component.status !== "configured") return { ...base, status: "not_configured" as const, detail: "Falta configuración o el conector no está disponible." };
      const probe = probes[component.provider];
      if (!probe) return base;
      try {
        const result = await client.callTool(probe, { timeout: 45_000 });
        return { ...base, ...summarizeProbe(component.provider, result) };
      } catch {
        return { ...base, status: "failed" as const, detail: "La consulta no pudo completarse. Revisar el servidor o la conectividad; volver a ejecutar el panel." };
      }
    }));
    rows.push(...checked);
  } catch {
    rows.push(...Object.entries(labels).map(([provider, label]): StatusRow => ({ provider, label, status: "unverified", checkedAt,
      detail: "No se pudo consultar el estado del MCP. Comprobar que está iniciado y la autenticación local; ejecutar de nuevo." })));
    process.exitCode = 1;
  } finally {
    await client.close().catch(() => undefined);
  }
  const finalRows = rows.map(row => withExpiry(row,
    row.provider === "linkedin" ? process.env.LINKEDIN_TOKEN_EXPIRES_AT : row.provider === "linkedin_member" ? process.env.LINKEDIN_MEMBER_TOKEN_EXPIRES_AT : undefined, now));
  const output = resolve("output/status");
  await mkdir(output, { recursive: true });
  await writeFile(resolve(output, "status.json"), JSON.stringify({ checkedAt, connected, period: dates, components: finalRows }, null, 2));
  const cards = finalRows.map(row => `<article class="connection ${h(row.status)}"><span class="badge">${h(statusLabels[row.status])}</span><h3>${h(row.label)}</h3><p>${h(row.detail)}</p>${row.expiresAt ? `<small>Caducidad conocida: ${h(new Date(row.expiresAt).toISOString().slice(0, 10))}</small>` : `<small>Caducidad del token: sin fecha registrada en este panel.</small>`}</article>`).join("");
  const posts = calendar?.entries.map(entry => `<article class="post"><div class="meta">${h(entry.date)} · ${h(entry.channel)} · Borrador</div><h3>${h(entry.topic)}</h3><span class="badge">${h(entry.format)}</span><p class="copy">${h(entry.copy)}</p><dl><dt>Material</dt><dd>${h(entry.asset)}</dd><dt>Llamada a la acción</dt><dd>${h(entry.cta)}</dd><dt>Métrica</dt><dd>${h(entry.metric)}</dd><dt>Apoyo opcional</dt><dd>${h(entry.companion)}</dd></dl></article>`).join("");
  const calendarSection = calendar ? `<section id="contenidos"><h2>${h(calendar.title)}</h2><p>${h(calendar.note)}</p><div class="posts">${posts}</div></section>` : "";
  await writeFile(resolve(output, "index.html"), `<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>${h(projectName)} · Estado de conexiones</title><style>
  :root{font-family:Segoe UI,Arial,sans-serif;color:#18352c;background:#f3f5f0}*{box-sizing:border-box}body{margin:0}main{max-width:1180px;margin:auto;padding:38px 24px 70px}header{padding:24px 0;border-bottom:1px solid #cbd5ca}h1{font-size:clamp(30px,5vw,48px);margin:12px 0}h2{font-size:27px;margin-top:42px}h3{font-size:20px;margin:16px 0 10px}p{line-height:1.6}nav{display:flex;gap:20px;margin:24px 0}a{color:#236444}small,.meta{color:#51645a;font-size:13px}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(280px,1fr));gap:16px}.connection,.post{background:white;padding:24px;border:1px solid #d8dfd4;border-radius:16px}.connection{border-top:5px solid #879386}.verified{border-top-color:#33805a}.attention{border-top-color:#b07a20}.failed{border-top-color:#b34545}.badge{display:inline-block;background:#edf1e8;border-radius:20px;padding:6px 10px;font-size:12px}.post .copy{white-space:pre-wrap;font-size:16px}.posts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:20px}dl{font-size:14px;line-height:1.5}dt{font-weight:650;margin-top:12px}dd{margin:3px 0;color:#51645a}.eyebrow{text-transform:uppercase;letter-spacing:.12em;font-size:12px}@media(max-width:700px){.posts{grid-template-columns:1fr}main{padding:20px 16px}nav{flex-wrap:wrap}}@media print{.posts{display:block}.post,.connection{break-inside:avoid;margin-bottom:15px}nav{display:none}}
  </style><main><header><div class="eyebrow">${h(projectName)}</div><h1>Estado de conexiones</h1><small>Comprobación (UTC): ${h(checkedAt)}</small></header>${calendar ? '<nav><a href="#conexiones">Conexiones</a><a href="#contenidos">Calendario y borradores</a></nav>' : ""}<section id="conexiones"><h2>Estado del MCP</h2><p>Lecturas realizadas ahora; métricas consultadas del ${h(dates.from)} al ${h(dates.to)}. La página es una instantánea: ejecutar <code>npm run status:panel</code> para actualizar y volver a abrirla.</p><div class="grid">${cards}</div></section>${calendarSection}<footer><p>Panel privado local. No almacena credenciales ni publica contenidos. Sin actualización automática.</p></footer></main></html>`);
  for (const row of finalRows) console.log(`${row.label}: ${statusLabels[row.status]}`);
  console.log(`Panel guardado en ${resolve(output, "index.html")}`);
}
main().catch(() => { console.error("No se pudo generar el panel. Revisar los archivos locales y los permisos de escritura."); process.exitCode = 1; });
