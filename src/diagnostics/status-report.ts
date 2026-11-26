export type Status = "verified" | "attention" | "failed" | "not_configured" | "unverified";
export type StatusRow = {
  provider: string;
  label: string;
  status: Status;
  detail: string;
  checkedAt: string;
  expiresAt?: string;
};

export const labels: Record<string, string> = {
  email_imap: "Correo de consultas (IMAP)",
  google_sheets: "Google Sheets",
  google_cloud: "Google Cloud y APIs",
  meta: "Facebook e Instagram", meta_ads: "Meta Ads", linkedin: "LinkedIn empresa",
  linkedin_member: "LinkedIn personal", ga4: "Google Analytics", search_console: "Search Console",
  google_business: "Google Business Profile", google_ads: "Google Ads", bigquery: "BigQuery",
  bookings: "Reservas", stripe: "Stripe",
};
export const statusLabels: Record<Status, string> = {
  verified: "Lectura verificada", attention: "Revisar", failed: "Consulta fallida",
  not_configured: "Sin configurar", unverified: "Sin comprobar",
};

// Persist only these fixed summaries, never provider errors, payloads or tokens.
export function summarizeProbe(provider: string, result: {
  isError?: boolean | undefined; structuredContent?: unknown;
}): Pick<StatusRow, "status" | "detail"> {
  if (result.isError) return { status: "failed", detail: "La lectura falló. Revisar permisos, vigencia del token y disponibilidad con la herramienta MCP correspondiente." };
  if (!result.structuredContent || typeof result.structuredContent !== "object" || Array.isArray(result.structuredContent)) return { status: "unverified", detail: "La respuesta no contiene el resultado estructurado esperado." };
  const data = result.structuredContent as Record<string, unknown>;
  if (data.partial === true) return { status: "attention", detail: "El proveedor devolvió datos parciales. Revisar permisos de estadísticas." };
  const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
  const valid = provider === "email_imap" ? data.mailbox === "INBOX" && Array.isArray(data.messages) && typeof data.truncated === "boolean"
    : provider === "google_sheets" ? typeof data.spreadsheet_id === "string" && typeof data.title === "string" && Array.isArray(data.sheets)
    : provider === "meta" ? Array.isArray(data.accounts) && data.accounts.length > 0 && Array.isArray(data.insights)
    : provider === "meta_ads" ? record(data.account) && typeof data.account.account_status === "number"
    : provider === "ga4" ? record(data.current) && typeof data.current.sessions === "number"
    : provider === "linkedin" ? record(data.organization) && Object.keys(data.organization).length > 0
    : provider === "linkedin_member" ? record(data.profile) && Object.keys(data.profile).length > 0
    : provider === "bigquery" ? Array.isArray(data.rows) && data.rows.length === 1 && record(data.rows[0]) && data.rows[0].connection_ok === 1 && data.actual_bytes_processed === "0"
    : provider === "google_cloud" ? record(data.service) && typeof data.service.state === "string"
    : provider === "search_console" ? Array.isArray(data.rows)
    : provider === "google_business" ? record(data.profile) && Object.keys(data.profile).length > 0 : false;
  if (!valid) return { status: "unverified", detail: "La respuesta no contiene los campos esperados para verificar esta lectura." };
  if (provider === "meta_ads") {
    const account = data.account as Record<string, unknown> | undefined;
    if (account?.account_status !== 1) return { status: "attention", detail: "Acceso de lectura disponible; la cuenta publicitaria no declara estado activo." };
  }
  if (provider === "ga4") {
    const current = data.current as Record<string, unknown> | undefined;
    if (current?.sessions === 0) return { status: "attention", detail: "La API responde, pero no registra sesiones en los últimos siete días completos. Revisar propiedad y etiqueta de la web." };
  }
  if (provider === "google_cloud") return { status: "verified", detail: "Lectura del estado de APIs disponible. No confirma permisos sobre propiedades de Analytics, Search Console o Business Profile." };
  if (provider === "bigquery") return { status: "verified", detail: "Consulta SELECT 1 verificada a través del MCP; cero bytes procesados. No confirma que existan tablas ni datos cargados." };
  return { status: "verified", detail: "La consulta de lectura respondió correctamente. Verifica solo la herramienta consultada, no todos los permisos del proveedor." };
}

export function withExpiry(row: StatusRow, expiresAt: string | undefined, now: Date): StatusRow {
  if (!expiresAt || !Number.isFinite(Date.parse(expiresAt))) return row;
  const days = Math.ceil((Date.parse(expiresAt) - now.getTime()) / 86_400_000);
  const expired = Date.parse(expiresAt) <= now.getTime();
  return { ...row, expiresAt,
    ...(row.status === "not_configured" ? {} : expired ? { status: "failed" as const } : days <= 14 && row.status === "verified" ? { status: "attention" as const } : {}),
    detail: row.detail + (expired ? " El token tiene una fecha de caducidad vencida." : days <= 14 ? ` Renovar el token: caduca en ${days} días.` : ""),
  };
}

export function escapeHtml(value: unknown): string {
  return String(value).replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]!);
}
