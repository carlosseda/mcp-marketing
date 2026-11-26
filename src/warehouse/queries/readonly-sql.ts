const forbiddenKeywords = [
  "ALTER",
  "CALL",
  "CREATE",
  "DELETE",
  "DROP",
  "EXECUTE",
  "EXPORT",
  "GRANT",
  "INSERT",
  "LOAD",
  "MERGE",
  "RENAME",
  "REVOKE",
  "TRUNCATE",
  "UPDATE",
] as const;

function stripCommentsAndStrings(sql: string): string {
  return sql
    .replace(/--[^\r\n]*/g, " ")
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/'(?:''|[^'])*'/g, "''")
    .replace(/"(?:""|[^"])*"/g, '""')
    .replace(/`(?:``|[^`])*`/g, "``");
}

export type SqlValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; reason: string };

export function validateReadOnlySql(sql: string): SqlValidationResult {
  const normalized = sql.trim().replace(/;+\s*$/, "");
  if (!normalized) return { valid: false, reason: "Query is empty" };
  if (normalized.includes(";")) {
    return { valid: false, reason: "Multiple statements are not allowed" };
  }

  const inspected = stripCommentsAndStrings(normalized).toUpperCase();
  if (!/^\s*(SELECT|WITH)\b/.test(inspected)) {
    return { valid: false, reason: "Only SELECT or WITH queries are allowed" };
  }

  for (const keyword of forbiddenKeywords) {
    if (new RegExp(`\\b${keyword}\\b`, "i").test(inspected)) {
      return { valid: false, reason: `${keyword} is not allowed` };
    }
  }

  return { valid: true, normalized };
}

