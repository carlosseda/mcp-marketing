import type { sheets_v4 } from "googleapis";
import { reportTab, type ExportReport, type SheetCell } from "./sheets-export.js";

export const managementTab = "MCP_GESTION";
export const consultationsTab = "MCP_CONSULTAS";
export const inboxTab = "MCP_CORREO";
type Request = sheets_v4.Schema$Request;
const str = (text: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { stringValue: text } });
const num = (value: number): sheets_v4.Schema$CellData => ({ userEnteredValue: { numberValue: value } });
const fx = (formula: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { formulaValue: formula } });
const cell = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? num(value) : str(value == null ? "No disponible" : String(value));
const green = { red: 0.12, green: 0.40, blue: 0.30 };
const titles: Record<string, string> = { IMPRESSION: "Impresiones", REACTION: "Reacciones", COMMENT: "Comentarios", RESHARE: "Compartidos" };

export function weeklyInsights(report: ExportReport) {
  const rows = report.results.weekly?.available ? report.results.weekly.rows : [];
  const keys = [...new Set(rows.map(row => `${row.fuente}\u0000${row.metrica}`))];
  return keys.map(key => {
    const series = rows.filter(row => `${row.fuente}\u0000${row.metrica}` === key).sort((a, b) => String(a.desde).localeCompare(String(b.desde)));
    const current = series.at(-1)!, previous = series.at(-2);
    const valid = (row: typeof current | undefined) => Boolean(row && row.dias_con_valor === 7 && typeof row.total === "number" && Number.isFinite(row.total));
    const complete = valid(current) && valid(previous) && Date.parse(String(current.desde)) - Date.parse(String(previous!.desde)) === 7 * 86400000;
    const actual = valid(current) ? current.total as number : null;
    const prior = valid(previous) ? previous!.total as number : null;
    const difference = complete ? actual! - prior! : null;
    const ratio = complete && prior! > 0 ? difference! / prior! : null;
    const action = !complete ? "Completar datos antes de comparar." : difference! < 0 ? "Revisar la actividad y el contenido de ambas semanas; el cambio no identifica su causa." : difference! > 0 ? "Revisar qué contenido coincide con la subida y comprobar si genera consultas." : "Sin cambio semanal registrado; revisar la actividad y los enlaces publicados.";
    return { source: String(current.fuente), metric: String(current.metrica), label: titles[String(current.metrica)] ?? String(current.metrica),
      current, previous, actual, prior, difference, ratio, complete, action };
  });
}

function layout(sheetId: number, lastRow: number): Request[] {
  return [
    { updateSheetProperties: { properties: { sheetId, gridProperties: { hideGridlines: true, frozenRowCount: 4 } }, fields: "gridProperties.hideGridlines,gridProperties.frozenRowCount" } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: lastRow, startColumnIndex: 0, endColumnIndex: 12 }, cell: { userEnteredFormat: { textFormat: { fontFamily: "Calibri", fontSize: 11 }, verticalAlignment: "MIDDLE", wrapStrategy: "WRAP" } }, fields: "userEnteredFormat" } },
    { updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: 0, endIndex: 12 }, properties: { pixelSize: 125 }, fields: "pixelSize" } },
    { updateDimensionProperties: { range: { sheetId, dimension: "ROWS", startIndex: 0, endIndex: lastRow }, properties: { pixelSize: 44 }, fields: "pixelSize" } },
    { repeatCell: { range: { sheetId, startRowIndex: 0, endRowIndex: 1, startColumnIndex: 0, endColumnIndex: 12 }, cell: { userEnteredFormat: { textFormat: { fontFamily: "Calibri", fontSize: 16, bold: true, foregroundColor: green } } }, fields: "userEnteredFormat.textFormat" } },
  ];
}
export function managementRequests(report: ExportReport, grid: SheetCell[][], sheetId: number, projectName = "Marketing MCP"): Request[] {
  const rows: sheets_v4.Schema$RowData[] = [];
  const push = (...values: unknown[]) => rows.push({ values: values.map(cell) });
  push(`${projectName} · Seguimiento de resultados y conexiones`);
  push(`Actual: ${report.period.from} a ${report.period.to}. Comparación con los siete días anteriores. Actualizado ${report.generatedAt} (UTC).`);
  push("Fuente: estadísticas guardadas en BigQuery. Sin dato no equivale a cero; las consultas de clientes requieren su propia conexión.");
  push("Canal", "Indicador", "Actual", "Anterior", "Cambio", "Variación", "Cobertura", "Siguiente paso");
  const insights = weeklyInsights(report);
  const reference = (source: string, metric: string, date: unknown) => {
    const matches = grid.flatMap((row, i) => row[0] === source && row[1] === metric && row[2] === date ? [i] : []);
    if (matches.length !== 1) throw new Error("Insight reference is missing or duplicated");
    return `'${reportTab}'!F${matches[0]! + 1}`;
  };
  for (const item of insights) {
    const n = rows.length + 1;
    const values = [str(item.source), str(item.label), item.actual == null ? str("No disponible") : fx(`=${reference(item.source, item.metric, item.current.desde)}`),
      item.prior == null ? str("No disponible") : fx(`=${reference(item.source, item.metric, item.previous!.desde)}`), item.complete ? fx(`=C${n}-D${n}`) : str("No comparable"),
      item.ratio == null ? str(item.complete ? "Sin base porcentual" : "No comparable") : fx(`=E${n}/D${n}`), str(`${String(item.current.dias_con_valor)}/7 días`), str(item.action)];
    rows.push({ values });
  }
  push();
  const conversionStart = rows.length;
  push("Conversión y publicidad");
  push("Indicador", "Resultado", "Alcance de la medición");
  const clicks = insights.find(row => row.source === "LinkedIn empresa" && row.metric === "Clics");
  const impressions = insights.find(row => row.source === "LinkedIn empresa" && row.metric === "Impresiones orgánicas");
  rows.push({ values: [str("CTR LinkedIn empresa"), clicks?.actual != null && impressions?.actual != null && impressions.actual > 0 ? fx(`=${reference(clicks.source, clicks.metric, clicks.current.desde)}/${reference(impressions.source, impressions.metric, impressions.current.desde)}`) : str("Sin impresiones / sin base"), str("Clics / impresiones orgánicas, misma semana. No es una tasa de ventas.")] });
  push("Clics del enlace de Instagram", "No disponible", "Esta métrica todavía no está incorporada a las cargas; no se sustituye por visualizaciones.");
  const ads = report.results.ads_metrics?.available ? report.results.ads_metrics.rows[0] : undefined;
  push("Meta Ads · clics", ads?.clics ?? "No disponible", Number(ads?.filas_de_rendimiento ?? 0) > 0 ? "Clics registrados en las filas de rendimiento del periodo." : "No hay filas de rendimiento disponibles; no se interpreta como cero clics.");
  push("Meta Ads · impresiones", ads?.impresiones ?? "No disponible", "No equivale a impresiones orgánicas de las redes.");
  push("Meta Ads · gasto", ads?.gasto ?? "No disponible", "Moneda y periodo de la cuenta publicitaria; sin filas no se informa gasto cero.");
  push();
  const coverageStart = rows.length;
  push("Cobertura y tareas pendientes");
  const coverage = (area: string, status: string, evidence: string, action: string) => push(area, status, evidence, "", "", "", "", action);
  coverage("Área", "Estado", "Evidencia", "Siguiente paso");
  const email = report.results.email_summary?.available ? report.results.email_summary.rows[0] : undefined;
  coverage("Correo IMAP", email ? (email.truncated ? "Lectura parcial" : "Lectura disponible") : "Sin lectura actual", email ? `INBOX ${email.from} a ${email.to} (UTC): ${email.matching_count ?? "recuento incompleto"} recibidos.` : "El informe no contiene una lectura del buzón.", email ? `Revisar ${inboxTab} y registrar las consultas que requieran seguimiento.` : "Si se usa correo, comprobar la conexión con status:panel.");
  const requests = layout(sheetId, rows.length);
  requests.push({ updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 100, startColumnIndex: 0, endColumnIndex: 12 }, rows, fields: "userEnteredValue" } });
  for (const row of [0, 1, 2]) requests.push({ mergeCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 12 }, mergeType: "MERGE_ALL" } });
  for (let i = 4; i < 4 + insights.length; i++) requests.push({ mergeCells: { range: { sheetId, startRowIndex: i, endRowIndex: i + 1, startColumnIndex: 7, endColumnIndex: 12 }, mergeType: "MERGE_ALL" } });
  for (let i = conversionStart + 1; i < coverageStart - 1; i++) requests.push({ mergeCells: { range: { sheetId, startRowIndex: i, endRowIndex: i + 1, startColumnIndex: 2, endColumnIndex: 12 }, mergeType: "MERGE_ALL" } });
  for (let i = coverageStart + 1; i < rows.length; i++) for (const [start, end] of [[2, 7], [7, 12]]) requests.push({ mergeCells: { range: { sheetId, startRowIndex: i, endRowIndex: i + 1, startColumnIndex: start!, endColumnIndex: end! }, mergeType: "MERGE_ALL" } });
  if (insights.length) requests.push({ repeatCell: { range: { sheetId, startRowIndex: 4, endRowIndex: 4 + insights.length, startColumnIndex: 5, endColumnIndex: 6 }, cell: { userEnteredFormat: { numberFormat: { type: "PERCENT", pattern: "0.0%" } } }, fields: "userEnteredFormat.numberFormat" } });
  requests.push({ repeatCell: { range: { sheetId, startRowIndex: conversionStart + 2, endRowIndex: conversionStart + 3, startColumnIndex: 1, endColumnIndex: 2 }, cell: { userEnteredFormat: { numberFormat: { type: "PERCENT", pattern: "0.0%" } } }, fields: "userEnteredFormat.numberFormat" } });
  requests.push({ repeatCell: { range: { sheetId, startRowIndex: 3, endRowIndex: 4, startColumnIndex: 0, endColumnIndex: 12 }, cell: { userEnteredFormat: { backgroundColor: green, textFormat: { bold: true, foregroundColor: { red: 1, green: 1, blue: 1 } } } }, fields: "userEnteredFormat.backgroundColor,userEnteredFormat.textFormat" } });
  return requests;
}

export function consultationRequests(sheetId: number, initialize: boolean, projectName = "Marketing MCP"): Request[] {
  const rows: sheets_v4.Schema$RowData[] = Array.from({ length: 9 }, () => ({ values: [] }));
  rows[0] = { values: [str(`${projectName} · Registro de consultas e incidencias`)] };
  rows[1] = { values: [str("Registro editable de hasta 500 asuntos: añade consultas o incidencias reales que necesiten seguimiento. Estas filas se conservan al actualizar el informe.")] };
  rows[2] = { values: [str("Los contadores corresponden a este registro, no al total de correos o mensajes recibidos. No importan mensajes automáticamente.")] };
  rows[4] = { values: [str("Registros"), {}, {}, str("Pendientes"), {}, {}, str("Vencidos"), {}, {}, str("Resueltos")] };
  rows[5] = { values: [fx('=SUMPRODUCT(--(D10:D509<>""))'), {}, {}, fx('=SUMPRODUCT((D10:D509<>"")*(G10:G509<>"Resuelta")*(G10:G509<>"Descartada"))'), {}, {},
    fx('=SUMPRODUCT((D10:D509<>"")*ISNUMBER(J10:J509)*(J10:J509<TODAY())*(G10:G509<>"Resuelta")*(G10:G509<>"Descartada"))'), {}, {}, fx('=SUMPRODUCT((D10:D509<>"")*(G10:G509="Resuelta"))')] };
  rows[7] = { values: [str("Elige o escribe el canal y tipo de cada consulta. Añade responsable y próximo paso a cada asunto pendiente.")] };
  rows[8] = { values: ["Fecha entrada", "Canal", "Tipo", "Asunto / resumen", "Referencia", "Prioridad", "Estado", "Responsable", "Próximo paso", "Fecha objetivo", "Fecha cierre", "Observaciones"].map(str) };
  const requests: Request[] = [{ updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: 9, startColumnIndex: 0, endColumnIndex: 12 }, rows, fields: "userEnteredValue" } }];
  if (!initialize) return requests;
  requests.push(...layout(sheetId, 9));
  for (const [column, width] of [[3, 360], [8, 280], [11, 280]]) requests.push({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: column!, endIndex: column! + 1 }, properties: { pixelSize: width! }, fields: "pixelSize" } });
  for (const row of [0, 1, 2, 7]) requests.push({ mergeCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 12 }, mergeType: "MERGE_ALL" } });
  for (const row of [4, 5]) for (const col of [0, 3, 6, 9]) requests.push({ mergeCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: col, endColumnIndex: col + 3 }, mergeType: "MERGE_ALL" } });
  const lists = [
    { column: 1, values: ["Correo", "Formulario", "Redes sociales", "Teléfono", "Otro"], strict: false },
    { column: 2, values: ["Consulta", "Solicitud", "Incidencia", "Otro"], strict: false },
    { column: 5, values: ["Alta", "Media", "Baja"], strict: true },
    { column: 6, values: ["Nueva", "En curso", "Pendiente del cliente", "Resuelta", "Descartada"], strict: true },
  ];
  for (const { column, values, strict } of lists) requests.push({ setDataValidation: { range: { sheetId, startRowIndex: 9, endRowIndex: 509, startColumnIndex: column, endColumnIndex: column + 1 }, rule: { condition: { type: "ONE_OF_LIST", values: values.map(userEnteredValue => ({ userEnteredValue })) }, strict, showCustomUi: true } } });
  for (const column of [0, 9, 10]) requests.push({ repeatCell: { range: { sheetId, startRowIndex: 9, endRowIndex: 509, startColumnIndex: column, endColumnIndex: column + 1 }, cell: { userEnteredFormat: { numberFormat: { type: "DATE", pattern: "dd/mm/yyyy" } } }, fields: "userEnteredFormat.numberFormat" } });
  requests.push({ updateSheetProperties: { properties: { sheetId, gridProperties: { frozenRowCount: 9 } }, fields: "gridProperties.frozenRowCount" } });
  requests.push({ setBasicFilter: { filter: { range: { sheetId, startRowIndex: 8, endRowIndex: 509, startColumnIndex: 0, endColumnIndex: 12 } } } });
  return requests;
}

export function inboxRequests(report: ExportReport, sheetId: number, projectName = "Marketing MCP"): Request[] {
  const email = report.results.email;
  const summary = report.results.email_summary?.rows[0];
  const rows: sheets_v4.Schema$RowData[] = [
    { values: [str(`${projectName} · Correos recibidos en INBOX`)] },
    { values: [str(email?.available ? `INBOX: ${summary?.from} a ${summary?.to} (UTC; incluye el día actual). Lectura ${report.generatedAt}. Recibidos: ${summary?.matching_count ?? "recuento incompleto"}. Filas: ${email.rows.length}.` : "Lectura pendiente o fallida. Los datos anteriores, si existen debajo, no se han actualizado.")] },
    { values: [str("Solo metadatos: fecha, remitente y asunto. No leído no significa sin responder. Las etiquetas de formulario son orientativas.")] },
    { values: ["Referencia", "Recibido (UTC)", "Remitente", "Asunto", "Leído", "Posible aviso de formulario"].map(str) },
  ];
  if (email?.available) for (const item of email.rows) rows.push({ values: [cell(item.reference), cell(item.received_at), cell(item.sender), cell(item.subject), cell(item.seen == null ? "No disponible" : item.seen ? "Sí" : "No"), cell(item.possible_form_notification ? "Revisar asunto" : "Sin coincidencia por asunto")] });
  const requests = layout(sheetId, Math.max(4, rows.length));
  requests.push({ updateCells: { range: { sheetId, startRowIndex: 0, endRowIndex: email?.available ? 204 : 4, startColumnIndex: 0, endColumnIndex: 12 }, rows, fields: "userEnteredValue" } });
  for (const row of [0, 1, 2]) requests.push({ mergeCells: { range: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: 0, endColumnIndex: 12 }, mergeType: "MERGE_ALL" } });
  requests.push({ updateDimensionProperties: { range: { sheetId, dimension: "COLUMNS", startIndex: 3, endIndex: 4 }, properties: { pixelSize: 420 }, fields: "pixelSize" } });
  return requests;
}
