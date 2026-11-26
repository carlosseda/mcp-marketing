import "dotenv/config";
import { readFile } from "node:fs/promises";
import { google } from "googleapis";
import { loadConfig } from "../src/config/env.js";
import { reportGrid, reportTab, type ExportReport } from "../src/diagnostics/sheets-export.js";
import { dashboardRequests, dashboardTab } from "../src/diagnostics/sheets-dashboard.js";
import { managementRequests, managementTab, consultationsTab, consultationRequests, inboxTab, inboxRequests } from "../src/diagnostics/sheets-management.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const projectName = config.TENANT_NAME;
  const id = config.GOOGLE_SHEETS_SPREADSHEET_ID ?? "";
  const keyFilename = config.GOOGLE_SHEETS_CREDENTIALS ?? config.WAREHOUSE_GOOGLE_APPLICATION_CREDENTIALS;
  if (!config.GOOGLE_SHEETS_EXPORT_ENABLED || !id || !keyFilename) throw new Error("Configure GOOGLE_SHEETS_SPREADSHEET_ID, technical credentials and GOOGLE_SHEETS_EXPORT_ENABLED=true first");
  const report = JSON.parse(await readFile("output/status/warehouse-report.json", "utf8")) as ExportReport;
  const values = reportGrid(report, new Date(), projectName);
  dashboardRequests(values, 0, 1); // Validate complete chart inputs before any remote write.
  managementRequests(report, values, 2);
  const auth = new google.auth.GoogleAuth({ keyFilename, scopes: ["https://www.googleapis.com/auth/spreadsheets"] });
  const sheets = google.sheets({ version: "v4", auth });
  const requestOptions = { timeout: config.GOOGLE_SHEETS_TIMEOUT_MS };
  const { data: metadata } = await sheets.spreadsheets.get({ spreadsheetId: id, fields: "spreadsheetId,sheets(properties(sheetId,title,sheetType,gridProperties),charts(chartId,spec(title)))" }, requestOptions);
  if (metadata.spreadsheetId !== id) throw new Error("Unexpected target spreadsheet");
  async function ensureTab(title: string, minimumRows: number) {
    const existing = metadata.sheets?.find(sheet => sheet.properties?.title === title);
    if (existing) {
      if (existing.properties?.sheetType !== "GRID" || existing.properties.sheetId == null) throw new Error("The managed tab must be a grid");
      const grid = existing.properties.gridProperties;
      if ((grid?.rowCount ?? 0) < minimumRows || (grid?.columnCount ?? 0) < 12) await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ updateSheetProperties: {
        properties: { sheetId: existing.properties.sheetId, gridProperties: { rowCount: Math.max(grid?.rowCount ?? 0, minimumRows), columnCount: Math.max(grid?.columnCount ?? 0, 12) } }, fields: "gridProperties.rowCount,gridProperties.columnCount",
      } }] } }, requestOptions);
      return existing;
    }
    const { data } = await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests: [{ addSheet: { properties: { title, gridProperties: { rowCount: minimumRows, columnCount: 12, frozenRowCount: 3 } } } }] } }, requestOptions);
    const properties = data.replies?.[0]?.addSheet?.properties;
    if (properties?.sheetId == null) throw new Error("Managed tab creation not confirmed");
    return { properties, charts: [] };
  }
  const source = await ensureTab(reportTab, 1000);
  const panel = await ensureTab(dashboardTab, 100);
  const management = await ensureTab(managementTab, 150);
  const consultations = await ensureTab(consultationsTab, 1000);
  const inbox = await ensureTab(inboxTab, 300);
  const { data } = await sheets.spreadsheets.values.update({ spreadsheetId: id, range: `'${reportTab}'!A1:L500`, valueInputOption: "RAW", requestBody: { majorDimension: "ROWS", values } }, requestOptions);
  if (data.spreadsheetId !== id || data.updatedRows !== 500 || data.updatedColumns !== 12) throw new Error("Export result incomplete; check the target tab before retrying");
  const requests = dashboardRequests(values, source.properties!.sheetId!, panel.properties!.sheetId!, panel.charts ?? [], projectName);
  requests.push(...managementRequests(report, values, management.properties!.sheetId!, projectName),
    ...consultationRequests(consultations.properties!.sheetId!, !metadata.sheets?.some(sheet => sheet.properties?.title === consultationsTab), projectName),
    ...inboxRequests(report, inbox.properties!.sheetId!, projectName));
  await sheets.spreadsheets.batchUpdate({ spreadsheetId: id, requestBody: { requests } }, requestOptions);
  console.log(`Informe restaurado y panel actualizado: https://docs.google.com/spreadsheets/d/${id}/edit#gid=${panel.properties!.sheetId}`);
}
main().catch(error => {
  const code = typeof error?.code === "number" ? error.code : undefined;
  // Never print raw Google errors: they can contain request headers or credentials.
  console.error(`Google Sheets export failed${code ? ` (${code})` : ""}. Check configuration, enable Sheets API, share the spreadsheet as Editor with the technical account, and generate a complete warehouse report less than 15 minutes old.`);
  const validation = error?.response?.data?.error?.message;
  if (code === 400 && typeof validation === "string" && /^Invalid requests\[\d+\]\./.test(validation)) console.error(validation.slice(0, 400));
  process.exitCode = 1;
});
