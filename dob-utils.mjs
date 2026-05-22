/** US-style M/D/YY or M/D/YYYY → M/D/YYYY (2-digit year: under 50 → 2000s). */
export function normalizeDobForSearch(s) {
  const t = String(s ?? '').trim();
  const m = t.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/);
  if (!m) return t;
  let mo = parseInt(m[1], 10);
  let d = parseInt(m[2], 10);
  let y = parseInt(m[3], 10);
  if (y < 100) y += y < 50 ? 2000 : 1900;
  return `${mo}/${d}/${y}`;
}

/** Practice Fusion search: leading zeros (e.g. sheet `6/13/1998` → type `06/13/1998`). */
export function padDobMMDDYYYYForInput(s) {
  const n = normalizeDobForSearch(s);
  const m = n.match(/^(\d+)\/(\d+)\/(\d+)$/);
  if (!m) return String(s ?? '').trim();
  const mo = parseInt(m[1], 10);
  const d = parseInt(m[2], 10);
  const yFull = parseInt(m[3], 10);
  return `${String(mo).padStart(2, '0')}/${String(d).padStart(2, '0')}/${yFull}`;
}

export function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Dropdown / list text ke liye: same date, leading zeros optional, 2- ya 4-digit saal.
 */
export function dobMatchRegexFromAny(s) {
  const n = normalizeDobForSearch(s);
  const m = n.match(/^(\d+)\/(\d+)\/(\d+)$/);
  if (!m) return new RegExp(escapeRegExp(String(s).trim()), 'i');
  const mo = parseInt(m[1], 10);
  const d = parseInt(m[2], 10);
  const yFull = m[3];
  const y2 = String(yFull).slice(-2);
  return new RegExp(
    `0?${mo}\\s*\\/\\s*0?${d}\\s*\\/\\s*(?:${escapeRegExp(yFull)}|${y2})`,
    'i'
  );
}
