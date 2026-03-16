// Data generation utilities with configurable rows and columns
//
// Two storage formats:
// - RowData[] (row-oriented): Each row is a JS object { id: 1, name: "...", ... }
//   Simple to use, but at 2M rows × 50 cols the 100M heap-allocated properties
//   consume ~6-8GB and crash Chrome.
// - ColumnarData (column-oriented): Each column is a typed array (Float64Array for
//   numbers, string[] for text). 2M rows × 50 cols uses ~1.5GB — fits comfortably.

export interface ColumnDef {
  key: string;
  label: string;
  width: number;
  type: 'string' | 'number'; // Used by columnar storage to pick the right array type
}

// Generate a dynamic column schema
export function generateColumns(count: number): ColumnDef[] {
  const base: ColumnDef[] = [
    { key: 'id', label: 'ID', width: 80, type: 'number' },
    { key: 'name', label: 'Name', width: 180, type: 'string' },
    { key: 'email', label: 'Email', width: 220, type: 'string' },
    { key: 'department', label: 'Department', width: 130, type: 'string' },
    { key: 'salary', label: 'Salary', width: 100, type: 'number' },
    { key: 'startDate', label: 'Start Date', width: 120, type: 'string' },
  ];
  if (count <= 6) return base.slice(0, Math.max(count, 1));

  // Additional metric columns beyond the first 6
  const extra: ColumnDef[] = [];
  for (let i = 6; i < count; i++) {
    extra.push({
      key: `col_${i}`,
      label: `Metric ${i - 5}`,
      width: 110,
      type: 'number',
    });
  }
  return [...base, ...extra];
}

const departments = [
  'Engineering', 'Marketing', 'Sales', 'Finance',
  'HR', 'Operations', 'Legal', 'Support',
];

// ──────────── Row-oriented format (used by DOM + In-Memory DB with SylvieJS) ────────────

export type RowData = Record<string, string | number>;

export function generateData(rowCount: number, columns: ColumnDef[]): RowData[] {
  const rows: RowData[] = new Array(rowCount);
  for (let i = 0; i < rowCount; i++) {
    const row: RowData = {};
    for (const col of columns) {
      switch (col.key) {
        case 'id':
          row[col.key] = i + 1;
          break;
        case 'name':
          row[col.key] = `Employee ${i + 1}`;
          break;
        case 'email':
          row[col.key] = `emp${i + 1}@company.com`;
          break;
        case 'department':
          row[col.key] = departments[i % departments.length];
          break;
        case 'salary':
          row[col.key] = 40000 + Math.floor(Math.random() * 160000);
          break;
        case 'startDate':
          row[col.key] = new Date(
            2015 + Math.floor(Math.random() * 11),
            Math.floor(Math.random() * 12),
            1 + Math.floor(Math.random() * 28)
          )
            .toISOString()
            .split('T')[0];
          break;
        default:
          // Dynamic metric columns: random numeric values
          row[col.key] = Math.round(Math.random() * 10000) / 100;
      }
    }
    rows[i] = row;
  }
  return rows;
}

// ──────────── Columnar format (used by DOM Virtualization and Canvas) ────────────
//
// Instead of array-of-objects, store one array per column.
// Numeric columns use Float64Array (8 bytes/value, contiguous, no GC pressure).
// String columns use regular string arrays.
// At 2M rows × 50 cols: ~704MB for 44 Float64Arrays + ~150MB for 6 string arrays
// vs ~6-8GB for 2M objects with 50 properties each.

export interface ColumnarData {
  /** Number of rows */
  length: number;
  /** Column key → typed array (Float64Array) or string array */
  columns: Map<string, Float64Array | string[]>;
}

export function generateColumnarData(rowCount: number, columns: ColumnDef[]): ColumnarData {
  // Pre-allocate all column arrays
  const colMap = new Map<string, Float64Array | string[]>();
  for (const col of columns) {
    colMap.set(col.key, col.type === 'number' ? new Float64Array(rowCount) : new Array(rowCount));
  }

  // Fill row by row (cache-friendly for value generation, not for column writes,
  // but generation is I/O-light so this is fine)
  for (let i = 0; i < rowCount; i++) {
    for (const col of columns) {
      const arr = colMap.get(col.key)!;
      switch (col.key) {
        case 'id':
          (arr as Float64Array)[i] = i + 1;
          break;
        case 'name':
          (arr as string[])[i] = `Employee ${i + 1}`;
          break;
        case 'email':
          (arr as string[])[i] = `emp${i + 1}@company.com`;
          break;
        case 'department':
          (arr as string[])[i] = departments[i % departments.length];
          break;
        case 'salary':
          (arr as Float64Array)[i] = 40000 + Math.floor(Math.random() * 160000);
          break;
        case 'startDate': {
          const y = 2015 + Math.floor(Math.random() * 11);
          const m = Math.floor(Math.random() * 12);
          const d = 1 + Math.floor(Math.random() * 28);
          (arr as string[])[i] = `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
          break;
        }
        default:
          (arr as Float64Array)[i] = Math.round(Math.random() * 10000) / 100;
      }
    }
  }

  return { length: rowCount, columns: colMap };
}

/** Get a single cell value from columnar data */
export function getColumnarValue(data: ColumnarData, rowIndex: number, colKey: string): string | number {
  const col = data.columns.get(colKey);
  if (!col) return '';
  return col[rowIndex];
}

/** Format a cell value for display */
export function formatColumnarValue(colKey: string, value: string | number): string {
  if (colKey === 'salary' && typeof value === 'number') {
    return `$${value.toLocaleString()}`;
  }
  return String(value);
}
