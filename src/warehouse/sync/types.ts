export type WarehouseScalar = string | number | boolean | null;
export type WarehouseRow = Record<string, WarehouseScalar>;
export type WarehouseColumnType = "STRING" | "INT64" | "FLOAT64" | "NUMERIC" | "BOOL" | "DATE" | "TIMESTAMP" | "JSON";

export type WarehouseColumn = {
  name: string;
  type: WarehouseColumnType;
};

export type WarehouseBatch = {
  /** A source may split its window into disjoint, fully fetched partitions. */
  window?: SyncWindow;
  table: string;
  partitionColumn: string;
  columns: readonly WarehouseColumn[];
  rows: readonly WarehouseRow[];
};

export type SyncWindow = { from: string; to: string };

export type SyncRun = {
  syncId: string;
  provider: string;
  accountId?: string;
  startedAt: string;
  window: SyncWindow;
};

export type SyncRunResult = {
  syncId: string;
  provider: string;
  window: SyncWindow;
  status: "success" | "error" | "skipped";
  rowsRead: number;
  rowsWritten: number;
  error?: string;
};

export interface WarehouseSyncSource {
  readonly provider: string;
  readonly accountId: string | undefined;
  readonly reconciliation?: {
    table: string;
    partitionColumn: string;
    earliestSourceDate(): Promise<string | undefined>;
  };
  fetch(window: SyncWindow): Promise<readonly WarehouseBatch[]>;
}

export interface WarehouseWriter {
  earliestStoredDate(table: string, partitionColumn: string): Promise<string | undefined>;
  lastSuccessfulCursor(provider: string): Promise<string | undefined>;
  startRun(run: SyncRun): Promise<void>;
  replaceWindow(batch: WarehouseBatch, window: SyncWindow): Promise<number>;
  finishRun(run: SyncRun, result: Omit<SyncRunResult, "syncId" | "provider" | "window">): Promise<void>;
}
