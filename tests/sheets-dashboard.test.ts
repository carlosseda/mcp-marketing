import { describe, expect, it } from "vitest";
import { dashboardRequests } from "../src/diagnostics/sheets-dashboard.js";
import type { SheetCell } from "../src/diagnostics/sheets-export.js";

function grid(): SheetCell[][] {
  const rows: SheetCell[][] = [["Title"], ["Generated", "2026-11-25T14:00:00Z"]];
  const metrics = [["Instagram", "Visualizaciones"], ["Instagram", "Interacciones"], ["LinkedIn personal", "IMPRESSION"], ["LinkedIn personal", "REACTION"], ["LinkedIn personal", "COMMENT"], ["LinkedIn personal", "RESHARE"]];
  for (const [source, metric] of metrics) for (let i = 0; i < 4; i++) rows.push([source!, metric!, new Date(Date.UTC(2026, 9, 28 + i * 7)).toISOString().slice(0, 10), "2026-11-24", 7, metric === "Visualizaciones" ? i + 1 : 0]);
  return rows;
}
describe("native social dashboard", () => {
  it("creates two lines with circles and one donut bound to the warehouse cells", () => {
    const requests = dashboardRequests(grid(), 10, 20);
    const charts = requests.flatMap(request => request.addChart?.chart ? [request.addChart.chart] : []);
    expect(charts).toHaveLength(3);
    expect(charts[0]!.spec!.basicChart!.series![0]!.pointStyle!.shape).toBe("CIRCLE");
    expect(charts[0]!.spec!.basicChart!.series![0]!.series!.sourceRange!.sources![0]!.sheetId).toBe(10);
    expect(charts[2]!.spec!.pieChart!.pieHole).toBe(0.6);
    const rows = requests.find(request => request.updateCells?.range?.startRowIndex === 0)!.updateCells!.rows!;
    expect(rows[5]!.values![0]!.userEnteredValue!.formulaValue).toBe("=SUM('MCP_REDES'!F3:F6)");
    expect(rows[5]!.values![9]!.userEnteredValue!.formulaValue).not.toContain(",");
  });
  it("keeps complete indicators when another source lacks data and removes only its managed charts", () => {
    const fullCharts = dashboardRequests(grid(), 10, 20).flatMap(request => request.addChart?.chart ? [request.addChart.chart] : []);
    const partial = grid().filter(row => row[0] !== "LinkedIn personal");
    const requests = dashboardRequests(partial, 10, 20, [
      ...fullCharts.map((chart, index) => ({ ...chart, chartId: 100 + index })),
      { chartId: 999, spec: { title: "Custom chart" } },
    ], "Example Studio");
    const rows = requests.find(request => request.updateCells?.range?.startRowIndex === 0)!.updateCells!.rows!;
    expect(rows[0]!.values![0]!.userEnteredValue!.stringValue).toBe("Example Studio · Resultados de redes sociales");
    expect(rows[5]!.values![6]!.userEnteredValue!.stringValue).toBe("No disponible");
    expect(rows[5]!.values![0]!.userEnteredValue!.formulaValue).toBe("=SUM('MCP_REDES'!F3:F6)");
    expect(requests.filter(request => request.updateChartSpec)).toHaveLength(2);
    expect(requests.flatMap(request => request.deleteEmbeddedObject?.objectId ?? [])).toEqual([101]);
  });
  it("omits incomplete weeks and rejects malformed complete series", () => {
    const partial = grid(); partial[2]![4] = 6;
    expect(dashboardRequests(partial, 10, 20).filter(request => request.addChart)).toHaveLength(1);
    const text = grid(); text[2]![5] = "15";
    expect(() => dashboardRequests(text, 10, 20)).toThrow("numeric");
    const wrong = grid(); wrong[3]![2] = "2026-10-29";
    expect(() => dashboardRequests(wrong, 10, 20)).toThrow("chronological");
  });
  it("updates existing managed chart IDs instead of creating duplicates", () => {
    const first = dashboardRequests(grid(), 10, 20).flatMap(request => request.addChart?.chart ? [request.addChart.chart] : []);
    const next = dashboardRequests(grid(), 10, 20, first.map((chart, index) => ({ ...chart, chartId: 100 + index })));
    expect(next.filter(request => request.addChart)).toHaveLength(0);
    expect(next.filter(request => request.updateChartSpec)).toHaveLength(3);
    expect(next.filter(request => request.updateEmbeddedObjectPosition).every(request => request.updateEmbeddedObjectPosition!.fields === "anchorCell,offsetXPixels,offsetYPixels,widthPixels,heightPixels")).toBe(true);
  });
  it("does not invent a pie distribution when all views are zero", () => {
    const rows = grid(); for (const row of rows) if (row[1] === "Visualizaciones") row[5] = 0;
    const requests = dashboardRequests(rows, 10, 20);
    expect(requests.filter(request => request.addChart)).toHaveLength(2);
  });
});
