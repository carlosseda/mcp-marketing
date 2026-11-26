export const reportTab = "MCP_REDES";
export const reportRowLimit = 500;
export const reportColumnLimit = 12;
type Row = Record<string, unknown>;
export type SheetCell = string | number | boolean;
type ReportSection = { available: boolean; rows: Row[] };
export type ExportReport = { generatedAt: string; period: { from: string; to: string }; results: Record<string, ReportSection> };

/** Only selected scalar columns are exported. RAW writing prevents formula interpretation. */
export function reportGrid(report: ExportReport, now = new Date(), projectName = "Marketing MCP"): SheetCell[][] {
  const age = now.getTime() - Date.parse(report.generatedAt);
  if (!Number.isFinite(age) || age < 0 || age > 15 * 60_000) throw new Error("Generate a fresh warehouse report before exporting (maximum age: 15 minutes)");
  const sections: [string, string, string[]][] = [
    ["loads", "Control de cargas", ["provider", "health", "started_at", "finished_at", "cursor_start", "cursor_end", "rows_written", "last_success_at", "last_success_cursor"]],
    ["weekly", "Comparación semanal · Solo comparar periodos con 7 días con valor", ["fuente", "metrica", "desde", "hasta", "dias_con_valor", "total"]],
    ["facebook", "Facebook · Captura actual, no resultado semanal", ["fecha_captura", "seguidores", "me_gusta"]],
    ["followers", "LinkedIn personal · Captura de seguidores", ["fecha_captura", "seguidores"]],
    ["ads", "Meta Ads · Sin filas no equivale a gasto cero", ["fecha_captura", "campanas_recuperadas", "filas_de_informe", "desde", "hasta", "moneda"]],
    ["tokens", "Caducidad registrada · No confirma la validez del acceso", ["fuente", "caducidad_utc", "revision"]],
  ];
  const grid: SheetCell[][] = [[`${projectName} · Informe de redes`],
    ["Generado (UTC)", report.generatedAt], ["Periodo semanal UTC", report.period.from, report.period.to],
    ["Esta pestaña se actualiza manualmente con report:sheets. No editar A1:L500: se reemplaza al exportar."],
    ["Visualizaciones de Instagram e impresiones de LinkedIn son métricas distintas. No disponible no equivale a cero."], []];
  for (const [name, title, columns] of sections) {
    const section = report.results[name];
    if (!section?.available || !Array.isArray(section.rows)) throw new Error(`Report section unavailable: ${name}`);
    grid.push([title], columns);
    for (const row of section.rows) grid.push(columns.map(key => {
      const value = row[key];
      if (value == null) return "No disponible";
      if (!["string", "number", "boolean"].includes(typeof value)) throw new Error("Unexpected non-scalar report value");
      if (typeof value === "number") {
        if (!Number.isFinite(value)) throw new Error("Invalid numeric report value");
        return value;
      }
      if (typeof value === "boolean") return value;
      const text = String(value);
      if (text.length > 10000) throw new Error("Report cell is too large");
      return text;
    }));
    grid.push([]);
  }
  for (const [name, title, columns] of [
    ["ads_metrics", "Meta Ads · Rendimiento disponible del periodo semanal", ["filas_de_rendimiento", "dias_con_filas", "impresiones", "clics", "clics_enlace", "gasto"]],
  ] as const) {
    const section = report.results[name];
    if (!section?.available) continue;
    grid.push([title], [...columns]);
    for (const row of section.rows) grid.push(columns.map(key => row[key] == null ? "No disponible" : row[key] as SheetCell));
  }
  if (grid.length > reportRowLimit || grid.some(row => row.length > reportColumnLimit)) throw new Error("Report exceeds its managed range");
  // Fill the entire managed range in one request, including old trailing cells.
  return Array.from({ length: reportRowLimit }, (_, index) => Array.from({ length: reportColumnLimit }, (_, column) => grid[index]?.[column] ?? ""));
}
