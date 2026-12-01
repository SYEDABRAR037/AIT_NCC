const FORMULA_PREFIX_PATTERN = /^[=+\-@\t\r]/;

export function sanitizeSpreadsheetFormula(value) {
  const raw = String(value ?? '');
  if (!raw) return '';
  return FORMULA_PREFIX_PATTERN.test(raw) ? `'${raw}` : raw;
}

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function buildSafeCsv(headers, rows) {
  const formatCell = (cell) => {
    const safe = sanitizeSpreadsheetFormula(cell).replace(/"/g, '""');
    return `"${safe}"`;
  };
  return [headers, ...rows]
    .map((line) => line.map(formatCell).join(','))
    .join('\n');
}

export function buildSafeExcelHtml(title, headers, rows) {
  const safeTitle = escapeHtml(sanitizeSpreadsheetFormula(title));
  const headHtml = headers.map((h) => `<th>${escapeHtml(sanitizeSpreadsheetFormula(h))}</th>`).join('');
  const bodyHtml = rows
    .map(
      (line) =>
        `<tr>${line.map((cell) => `<td>${escapeHtml(sanitizeSpreadsheetFormula(cell))}</td>`).join('')}</tr>`,
    )
    .join('');
  return `<!DOCTYPE html><html><head><meta charset="utf-8" /><title>${safeTitle}</title></head><body><h3>${safeTitle}</h3><table border="1"><thead><tr>${headHtml}</tr></thead><tbody>${bodyHtml}</tbody></table></body></html>`;
}
