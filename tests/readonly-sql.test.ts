import { describe, expect, it } from "vitest";
import { validateReadOnlySql } from "../src/warehouse/queries/readonly-sql.js";

describe("BigQuery read-only guard", () => {
  it.each([
    "SELECT * FROM `project.dataset.table`",
    "WITH totals AS (SELECT SUM(value) AS value FROM bookings) SELECT * FROM totals;",
  ])("accepts read-only SQL: %s", (query) => {
    expect(validateReadOnlySql(query).valid).toBe(true);
  });

  it.each([
    "DELETE FROM bookings WHERE true",
    "SELECT 1; DROP TABLE bookings",
    "WITH deleted AS (DELETE FROM bookings RETURNING *) SELECT * FROM deleted",
  ])("rejects mutating SQL: %s", (query) => {
    expect(validateReadOnlySql(query).valid).toBe(false);
  });

  it("does not reject keywords inside strings or comments", () => {
    expect(validateReadOnlySql("SELECT 'DROP TABLE x' AS example -- DELETE").valid).toBe(true);
  });
});

