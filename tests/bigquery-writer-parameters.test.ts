import { describe, expect, it } from "vitest";
import { coerceParameterValue } from "../src/warehouse/sync/bigquery-writer.js";

/**
 * A string sent under a declared DATE or TIMESTAMP type arrives at BigQuery as
 * NULL. On `sync_log.started_at` that is an outright rejection; on the DELETE
 * that clears a partition it is silent, and the window is appended to rather
 * than replaced.
 */
describe("warehouse query parameters", () => {
  it("converts timestamp and date strings into BigQuery values", () => {
    const timestamp = coerceParameterValue("2026-09-20T19:36:43.812Z", "TIMESTAMP");
    const date = coerceParameterValue("2026-09-20", "DATE");
    expect(timestamp).toMatchObject({ value: "2026-09-20T19:36:43.812Z" });
    expect(date).toMatchObject({ value: "2026-09-20" });
  });

  it("leaves other declared types untouched", () => {
    expect(coerceParameterValue("bookings", "STRING")).toBe("bookings");
    expect(coerceParameterValue(42, "INT64")).toBe(42);
    expect(coerceParameterValue("12.34", "NUMERIC")).toBe("12.34");
    expect(coerceParameterValue(true, "BOOL")).toBe(true);
  });

  it("keeps null, which is a real value for nullable columns", () => {
    expect(coerceParameterValue(null, "TIMESTAMP")).toBeNull();
    expect(coerceParameterValue(null, "DATE")).toBeNull();
  });

  it("converts the date and timestamp fields inside an array of row structs", () => {
    const rows = coerceParameterValue(
      [
        { booking_id: 1, booking_date: "2026-09-18T10:00:00.000Z", reservation_date: "2026-09-19", reference: "GK-1" },
        { booking_id: 2, booking_date: "2026-09-18T11:00:00.000Z", reservation_date: null, reference: null },
      ],
      [{ booking_id: "INT64", booking_date: "TIMESTAMP", reservation_date: "DATE", reference: "STRING" }],
    ) as Array<Record<string, unknown>>;

    expect(rows[0]!.booking_date).toMatchObject({ value: "2026-09-18T10:00:00.000Z" });
    expect(rows[0]!.reservation_date).toMatchObject({ value: "2026-09-19" });
    expect(rows[0]!.booking_id).toBe(1);
    expect(rows[0]!.reference).toBe("GK-1");
    expect(rows[1]!.reservation_date).toBeNull();
  });
});
