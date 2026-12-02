import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  buildSafeCsv,
  buildSafeExcelHtml,
  escapeHtml,
  sanitizeSpreadsheetFormula,
} from '../src/utils/reportExportSafety.mjs';

// 1. Spreadsheet formula injection defense across all dangerous prefixes
for (const payload of ['=CMD("calc")', '+SUM(A1:A2)', '-1+1', '@SUM(1,2)', '\t=1', '\r=1']) {
  const neutralized = sanitizeSpreadsheetFormula(payload);
  assert.equal(neutralized.startsWith("'"), true, `Expected leading quote for formula prefix: ${payload}`);
}
assert.equal(sanitizeSpreadsheetFormula('Cadet Aarav Sharma'), 'Cadet Aarav Sharma');

// 2. CSV quoting + formula escaping + multiline values
const csv = buildSafeCsv(
  ['Name', 'Remarks'],
  [
    ['=HYPERLINK("http://evil")', 'Line 1, "Quoted"\nLine 2'],
    ['@malicious', 'Normal'],
  ],
);
assert.match(csv, /^"Name","Remarks"/);
assert.match(csv, /"'=HYPERLINK\(""http:\/\/evil""\)"/);
assert.match(csv, /"Line 1, ""Quoted""\nLine 2"/);
assert.match(csv, /"'@malicious"/);

// 3. HTML/XLS injection defense
const rawXss = '<script>alert("xss")</script>';
assert.equal(escapeHtml(rawXss), '&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
const excelHtml = buildSafeExcelHtml(
  '=1+1 <img src=x onerror=alert(1)>',
  ['Col'],
  [['=cmd|"/C calc"!A0', '<script>evil()</script>']],
);
assert.doesNotMatch(excelHtml, /<script>/i);
assert.doesNotMatch(excelHtml, /<img /i);
assert.match(excelHtml, /&#39;=1\+1/);
assert.match(excelHtml, /&#39;=cmd\|/);

// 4. Static regression checks for hardened scanner & report components
const [scannerSrc, reportSrc, reportCss] = await Promise.all([
  readFile(new URL('../src/components/attendance/CircularFaceScanner.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/attendance/SessionReportModal.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../src/components/attendance/SessionReportModal.css', import.meta.url), 'utf8'),
]);

assert.match(scannerSrc, /useState<MediaStream \| null>\(null\)/);
assert.match(scannerSrc, /leaseToken/);
assert.match(reportSrc, /UNASSIGNED/);
assert.match(reportSrc, /minLength=\{8\}/);
assert.match(reportSrc, /r\.cadetCategoryLabel/, 'The report displays the backend-provided authoritative SW/SD label');
assert.doesNotMatch(reportSrc, /cadetCategory\s*:\s*[^,\n]*platoonName/i, 'Frontend must not derive SW/SD classification from platoon names');
assert.match(reportCss, /@media print/);

console.log('[PASS] Spreadsheet formula injection, HTML XSS escaping, and scanner/report UI invariants verified.');
