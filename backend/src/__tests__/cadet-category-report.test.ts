import './test-isolation-guard';
import assert from 'node:assert/strict';
import { categoryDisplayName, isCategoryEvidenceReference, parseCadetCategory } from '../services/cadetCategory.service';
import { computeSessionAttendanceReport } from '../services/attendanceSessionControl.service';

assert.equal(parseCadetCategory('SW'), 'SW');
assert.equal(parseCadetCategory('SD'), 'SD');
assert.equal(parseCadetCategory(null), null);
assert.equal(parseCadetCategory('Senior Wing'), undefined);
assert.equal(categoryDisplayName('SW'), 'Senior Wing');
assert.equal(categoryDisplayName('SD'), 'Senior Division');
assert.equal(categoryDisplayName('anything-else'), 'Unclassified');
assert.equal(isCategoryEvidenceReference('NCC-RECORD-2026'), true);
assert.equal(isCategoryEvidenceReference('guess'), false);

const report = computeSessionAttendanceReport({
  reportingRoster: [
    { id: 'sw-present', fullName: 'Synthetic SW Present', regimentalNumber: 'TEST-SW-P', platoonName: 'A', cadetCategory: 'SW' },
    { id: 'sd-manual', fullName: 'Synthetic SD Manual', regimentalNumber: 'TEST-SD-M', platoonName: 'B', cadetCategory: 'SD' },
    { id: 'sw-absent', fullName: 'Synthetic SW Absent', regimentalNumber: 'TEST-SW-A', platoonName: 'A', cadetCategory: 'SW' },
    { id: 'unknown', fullName: 'Synthetic Unclassified', regimentalNumber: 'TEST-UNKNOWN', platoonName: 'B' },
  ],
  attendanceRecords: [
    { cadetId: 'sw-present', status: 'PRESENT' },
    { cadetId: 'sd-manual', status: 'MANUAL_PRESENT' },
    { cadetId: 'sw-absent', status: 'ABSENT' },
  ],
  isClosed: true,
});

assert.equal(report.swSd.seniorWing.present, 1);
assert.equal(report.swSd.seniorWing.absent, 1);
assert.equal(report.swSd.seniorDivision.present, 1);
assert.equal(report.swSd.seniorDivision.absent, 0);
assert.equal(report.swSd.unclassified, 1);
assert.equal(report.swSd.complete, false);
assert.equal(report.swSd.seniorWing.present + report.swSd.seniorDivision.present, report.totals.present);
assert.equal(report.cadetRows.find((row) => row.cadetId === 'unknown')?.cadetCategory, null);

console.log('[PASS] SW/SD reporting uses only explicit categories, counts PRESENT and MANUAL_PRESENT, and signals incomplete classification.');
