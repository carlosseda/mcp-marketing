import type { sheets_v4 } from "googleapis";
import { reportTab, type SheetCell } from "./sheets-export.js";

export const dashboardTab = "MCP_PANEL";
type Chart = sheets_v4.Schema$EmbeddedChart;
type Request = sheets_v4.Schema$Request;
const green = { red: 0.12, green: 0.40, blue: 0.30 };
const blue = { red: 0.12, green: 0.40, blue: 0.68 };

/** Binds to numeric warehouse values; prevents partial or reordered weeks from looking complete. */
export function dashboardRequests(grid: SheetCell[][], sourceId: number, panelId: number, existing: Chart[] = [], projectName = "Marketing MCP"): Request[] {
  const metric = (source: string, name: string) => {
    const indexes = grid.flatMap((row, index) => row[0] === source && row[1] === name ? [index] : []);
    if (indexes.length < 4 || indexes.some(index => grid[index]![4] !== 7)) return undefined;
    if (indexes.length !== 4 || indexes.some((index, i) => index !== indexes[0]! + i || typeof grid[index]![5] !== "number" || !Number.isFinite(grid[index]![5]) || Number(grid[index]![5]) < 0)) throw new Error("Charts require four complete numeric weeks for each metric");
    const starts = indexes.map(index => String(grid[index]![2]));
    if (starts.some((date, i) => !/^\d{4}-\d{2}-\d{2}$/.test(date) || (i > 0 && Date.parse(date) - Date.parse(starts[i - 1]!) !== 7 * 86_400_000))) throw new Error("Weekly chart dates must be chronological and consecutive");
    return { start: indexes[0]!, end: indexes[3]! + 1, dates: starts };
  };
  const views = metric("Instagram", "Visualizaciones"), interactions = metric("Instagram", "Interacciones");
  const impressions = metric("LinkedIn personal", "IMPRESSION");
  const reactions = metric("LinkedIn personal", "REACTION"), comments = metric("LinkedIn personal", "COMMENT"), shares = metric("LinkedIn personal", "RESHARE");
  const completeSeries = [views, interactions, impressions, reactions, comments, shares].filter(series => series !== undefined);
  const firstSeries = completeSeries[0];
  if (firstSeries && completeSeries.some(series => series.dates.join() !== firstSeries.dates.join())) throw new Error("Chart reporting windows do not match");
  type Series = NonNullable<typeof views>;
  const sum = (m: Series) => `SUM('${reportTab}'!F${m.start + 1}:F${m.end})`;
  const value = (text: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { stringValue: text } });
  const formula = (text: string): sheets_v4.Schema$CellData => ({ userEnteredValue: { formulaValue: text } });
  const rows: sheets_v4.Schema$RowData[] = Array.from({ length: 8 }, () => ({ values: [] }));
  rows[0] = { values: [value(`${projectName} · Resultados de redes sociales`)] };
  rows[1] = { values: [value(firstSeries ? `Cuatro semanas: ${firstSeries.dates[0]} a ${String(grid[firstSeries.end - 1]![3])} (UTC)` : "Ningún indicador cuenta con cuatro semanas completas.")] };
  rows[2] = { values: [value(`Cada total requiere 28 días con datos. Actualizado: ${String(grid[1]![1])} (UTC).`)] };
  rows[4] = { values: [value("Visualizaciones Instagram"), {}, {}, value("Interacciones Instagram"), {}, {}, value("Impresiones LinkedIn personal"), {}, {}, value("Interacciones LinkedIn personal")] };
  const total = (series: Series | undefined) => series ? formula(`=${sum(series)}`) : value("No disponible");
  const memberInteractions = reactions && comments && shares
    ? formula(`=${sum(reactions)}+${sum(comments)}+${sum(shares)}`) : value("No disponible");
  rows[5] = { values: [total(views), {}, {}, total(interactions), {}, {}, total(impressions), {}, {}, memberInteractions] };
  rows[7] = { values: [value("Visualizaciones e impresiones son métricas distintas. Interacciones de LinkedIn: reacciones, comentarios y compartidos.")] };
  const range = (startRowIndex: number, endRowIndex: number, startColumnIndex = 0, endColumnIndex = 12) => ({ sheetId: panelId, startRowIndex, endRowIndex, startColumnIndex, endColumnIndex });
  const requests: Request[] = [
    { updateSheetProperties: { properties: { sheetId: panelId, gridProperties: { frozenRowCount: 3, hideGridlines: true } }, fields: "gridProperties.frozenRowCount,gridProperties.hideGridlines" } },
    { updateCells: { range: range(0, 8), rows, fields: "userEnteredValue" } },
    { repeatCell: { range: range(0, 55), cell: { userEnteredFormat: { textFormat: { fontFamily: "Calibri", fontSize: 11, foregroundColor: { red: 0.12, green: 0.21, blue: 0.18 } }, verticalAlignment: "MIDDLE" } }, fields: "userEnteredFormat" } },
    { updateDimensionProperties: { range: { sheetId: panelId, dimension: "COLUMNS", startIndex: 0, endIndex: 12 }, properties: { pixelSize: 88 }, fields: "pixelSize" } },
    { updateDimensionProperties: { range: { sheetId: panelId, dimension: "ROWS", startIndex: 0, endIndex: 55 }, properties: { pixelSize: 22 }, fields: "pixelSize" } },
    { repeatCell: { range: range(0, 1), cell: { userEnteredFormat: { textFormat: { bold: true, fontSize: 16, foregroundColor: green } } }, fields: "userEnteredFormat.textFormat" } },
    { updateDimensionProperties: { range: { sheetId: panelId, dimension: "ROWS", startIndex: 0, endIndex: 1 }, properties: { pixelSize: 46 }, fields: "pixelSize" } },
    { repeatCell: { range: range(4, 7), cell: { userEnteredFormat: { backgroundColor: { red: 0.92, green: 0.96, blue: 0.94 }, wrapStrategy: "WRAP" } }, fields: "userEnteredFormat.backgroundColor,userEnteredFormat.wrapStrategy" } },
    { repeatCell: { range: range(5, 6), cell: { userEnteredFormat: { textFormat: { fontSize: 17, bold: true, foregroundColor: green }, numberFormat: { type: "NUMBER", pattern: "#,##0" }, horizontalAlignment: "CENTER" } }, fields: "userEnteredFormat.textFormat,userEnteredFormat.numberFormat,userEnteredFormat.horizontalAlignment" } },
    { updateDimensionProperties: { range: { sheetId: panelId, dimension: "ROWS", startIndex: 5, endIndex: 6 }, properties: { pixelSize: 46 }, fields: "pixelSize" } },
  ];
  for (const row of [0, 1, 2, 7]) requests.push({ mergeCells: { range: range(row, row + 1), mergeType: "MERGE_ALL" } });
  for (const row of [4, 5]) for (const col of [0, 3, 6, 9]) requests.push({ mergeCells: { range: range(row, row + 1, col, col + 3), mergeType: "MERGE_ALL" } });
  for (let row = 28; row < 34; row++) requests.push({ mergeCells: { range: range(row, row + 1, 6, 12), mergeType: "MERGE_ALL" } });
  const domain = (m: Series) => ({ sourceRange: { sources: [{ sheetId: sourceId, startRowIndex: m.start, endRowIndex: m.end, startColumnIndex: 2, endColumnIndex: 3 }] } });
  const values = (m: Series) => ({ sourceRange: { sources: [{ sheetId: sourceId, startRowIndex: m.start, endRowIndex: m.end, startColumnIndex: 5, endColumnIndex: 6 }] } });
  const line = (title: string, m: Series, color: typeof green): sheets_v4.Schema$ChartSpec => ({ title, titleTextFormat: { fontSize: 12 }, fontName: "Calibri", basicChart: {
    chartType: "LINE", legendPosition: "NO_LEGEND", headerCount: 0, lineSmoothing: false, interpolateNulls: false,
    axis: [{ position: "BOTTOM_AXIS", title: "Inicio de semana (UTC)" }, { position: "LEFT_AXIS", title: "Cantidad" }],
    domains: [{ domain: domain(m) }], series: [{ series: values(m), targetAxis: "LEFT_AXIS", colorStyle: { rgbColor: color }, pointStyle: { shape: "CIRCLE", size: 7 }, lineStyle: { width: 3 } }],
  } });
  const viewsTitle = "Visualizaciones de Instagram por semana";
  const impressionsTitle = "Impresiones de LinkedIn personal por semana";
  const pieTitle = "Reparto de visualizaciones de Instagram";
  const charts: { spec: sheets_v4.Schema$ChartSpec; row: number; col: number }[] = [];
  if (views) charts.push({ spec: line(viewsTitle, views, green), row: 9, col: 0 });
  if (impressions) charts.push({ spec: line(impressionsTitle, impressions, blue), row: 9, col: 6 });
  const positiveViews = views && grid.slice(views.start, views.end).some(row => Number(row[5]) > 0);
  if (views && positiveViews) charts.push({ spec: { title: pieTitle, titleTextFormat: { fontSize: 12 }, subtitle: "Por semana, sobre las cuatro semanas completas", fontName: "Calibri",
    pieChart: { legendPosition: "RIGHT_LEGEND", domain: domain(views), series: values(views), pieHole: 0.60 } }, row: 27, col: 0 });
  const managedTitles = [viewsTitle, impressionsTitle, pieTitle];
  for (const chart of existing) {
    const title = chart.spec?.title;
    if (chart.chartId != null && title && managedTitles.includes(title) && !charts.some(active => active.spec.title === title)) {
      requests.push({ deleteEmbeddedObject: { objectId: chart.chartId } });
    }
  }
  for (const chart of charts) {
    const matched = existing.filter(item => item.spec?.title === chart.spec.title);
    if (matched.length > 1) throw new Error("Duplicate managed dashboard charts; inspect before exporting");
    const position = { overlayPosition: { anchorCell: { sheetId: panelId, rowIndex: chart.row, columnIndex: chart.col }, offsetXPixels: 8, offsetYPixels: 6, widthPixels: 510, heightPixels: 340 } };
    const prior = matched[0];
    if (prior?.chartId != null) requests.push({ updateChartSpec: { chartId: prior.chartId, spec: chart.spec } }, { updateEmbeddedObjectPosition: { objectId: prior.chartId, newPosition: position, fields: "anchorCell,offsetXPixels,offsetYPixels,widthPixels,heightPixels" } });
    else requests.push({ addChart: { chart: { spec: chart.spec, position } } });
  }
  const notes = ["Cómo leer los gráficos", "Cada punto representa siete días completos.", "Las series requieren cuatro semanas con datos.", positiveViews ? "El anillo reparte las visualizaciones de Instagram por semana." : "El anillo requiere datos completos y alguna visualización.", "Fuente: estadísticas de Instagram y LinkedIn guardadas en BigQuery.", `Consulta el detalle, las capturas y las cargas en ${reportTab}.`];
  requests.push({ updateCells: { start: { sheetId: panelId, rowIndex: 28, columnIndex: 6 }, rows: notes.map(note => ({ values: [value(note)] })), fields: "userEnteredValue" } });
  return requests;
}
