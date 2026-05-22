import XLSX from 'xlsx';
import { normalizeDobForSearch } from './dob-utils.mjs';

export function colLetterToZeroIndex(letter) {
  const L = String(letter).toUpperCase().trim();
  if (!/^[A-Z]+$/.test(L)) {
    throw new Error(`Invalid column letter: ${letter}`);
  }
  let n = 0;
  for (const ch of L) {
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
}

/** DOB cells: Excel date serial / Date / formatted text → M/D/YYYY style string */
export function cellToDobString(cell) {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (cell.w) return String(cell.w).trim();
  const v = cell.v;
  if (v instanceof Date) {
    return `${v.getMonth() + 1}/${v.getDate()}/${v.getFullYear()}`;
  }
  if (typeof v === 'number' && v > 20000 && v < 60000) {
    const epoch = Date.UTC(1899, 11, 30);
    const ms = epoch + Math.round(v * 86400000);
    const d = new Date(ms);
    return `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`;
  }
  return String(v).trim();
}

/** Name / text columns — serial number ko date na banayein */
export function cellAsText(cell) {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (cell.w) return String(cell.w).trim();
  const v = cell.v;
  if (v instanceof Date) {
    return `${v.getMonth() + 1}/${v.getDate()}/${v.getFullYear()}`;
  }
  return String(v).trim();
}

/**
 * Har row ke liye sheet se DOB (column C default) + optional naam (e.g. B).
 * @returns {{ r: number, dob: string, name: string }[]}  r = 0-based Excel row index
 */
export function buildInsuranceJobsFromSheet(worksheet, config) {
  const dobLetter = config.insuranceDobColumnLetter ?? 'C';
  const nameLetter = config.insuranceNameColumnLetter;
  const dobCol = colLetterToZeroIndex(dobLetter);
  const nameCol = nameLetter ? colLetterToZeroIndex(String(nameLetter)) : null;

  const range = XLSX.utils.decode_range(worksheet['!ref'] || 'A1');
  const jobs = [];
  for (let r = 1; r <= range.e.r; r++) {
    const dobRef = XLSX.utils.encode_cell({ r, c: dobCol });
    const dobStr = cellToDobString(worksheet[dobRef]).trim();
    if (!dobStr) continue;
    let name = '';
    if (nameCol != null) {
      const nameRef = XLSX.utils.encode_cell({ r, c: nameCol });
      name = cellAsText(worksheet[nameRef]);
    }
    const normalized = normalizeDobForSearch(dobStr) || dobStr;
    jobs.push({ r, dob: normalized, name: String(name).trim() });
  }
  return jobs;
}
