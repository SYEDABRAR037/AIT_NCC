export function sanitizeSpreadsheetFormula(value: unknown): string;
export function escapeHtml(value: unknown): string;
export function buildSafeCsv(headers: string[], rows: unknown[][]): string;
export function buildSafeExcelHtml(title: string, headers: string[], rows: unknown[][]): string;
