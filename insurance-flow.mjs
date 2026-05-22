import fs from 'node:fs';
import path from 'node:path';
import config from './config.mjs';
import {
  dobMatchRegexFromAny,
  escapeRegExp,
  normalizeDobForSearch,
  padDobMMDDYYYYForInput,
} from './dob-utils.mjs';
import { resolvePath } from './pw-launch.mjs';

export const ACTION_MS = 120_000;

/** Edit insurance overlay: DOM mark (PF mein kabhi `role=dialog` nahi hota). */
const PF_INSURANCE_ROOT_ATTR = 'data-pf-insurance-scrape-root';

async function clearInsuranceRootMarker(page) {
  await page.evaluate((attr) => {
    document.querySelectorAll(`[${attr}]`).forEach((n) => n.removeAttribute(attr));
  }, PF_INSURANCE_ROOT_ATTR);
}

export const LOGIN_EMAIL = 'GANDG@QHSLAB.COM';
export const LOGIN_PASSWORD = 'MedViz@2060';

export function stepPauseMs(flagFast) {
  if (flagFast) return 0;
  const n = Number(process.env.STEP_PAUSE_MS);
  if (Number.isFinite(n) && n >= 0) return n;
  return config.stepPauseMs ?? 5000;
}

export async function delay(page, flagFast) {
  const ms = stepPauseMs(flagFast);
  if (ms > 0) await page.waitForTimeout(ms);
}

export async function waitWithHeartbeat(page, totalMs, label) {
  const chunk = 10_000;
  let done = 0;
  while (done < totalMs) {
    const slice = Math.min(chunk, totalMs - done);
    await page.waitForTimeout(slice);
    done += slice;
    const left = totalMs - done;
    if (left > 0) {
      console.log(`   … ${label}: ~${Math.ceil(left / 1000)}s baaki`);
    }
  }
}

export async function typeIntoField(locator, text) {
  await locator.waitFor({ state: 'visible', timeout: ACTION_MS });
  await locator.scrollIntoViewIfNeeded();
  await locator.click();
  await locator.press('Control+A');
  await locator.press('Backspace');
  if (text) {
    try {
      await locator.pressSequentially(text, { delay: 20, timeout: ACTION_MS });
    } catch {
      await locator.fill(text, { force: true });
    }
  }
}

export async function softDismissOverlays(page) {
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(200);
  }
}

/** Sheet se words (comma/space) — chhota noise hata; partial match ke liye. */
function significantWordsFromSheetName(sheetName) {
  const s = String(sheetName ?? '').trim();
  if (!s) return [];
  const normalized = s.replace(/,/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
  const words = normalized.split(/\s+/).filter(Boolean);
  return [...new Set(words)].filter((w) => w.length >= 2);
}

/** Sheet ka poora naam ya koi bhi word row text mein mile (substring, case-insensitive). */
function sheetNameAnyWordMatchesRow(rowText, sheetName) {
  const s = String(sheetName ?? '').trim();
  if (!s) return true;
  const row = String(rowText ?? '').replace(/\s+/g, ' ').toLowerCase();
  const full = s.replace(/,/g, ' ').replace(/\s+/g, ' ').toLowerCase();
  if (row.includes(full)) return true;
  const words = significantWordsFromSheetName(sheetName);
  if (words.length === 0) return row.includes(full);
  return words.some((w) => row.includes(w));
}

/**
 * DevTools-style: patient chart list wali table (FIRST / LAST / DOB headers).
 */
function patientChartTableLocator(page) {
  return page
    .getByRole('table')
    .filter({
      has: page.getByRole('columnheader', { name: /^(FIRST|LAST|DOB|CONTACT)/i }),
    })
    .first();
}

/**
 * Kaun si row list — pehle header-wali chart table, phir generic fallbacks.
 */
async function resolvePatientListRows(page, onLog) {
  const custom = String(config.insurancePatientTableBodySelector ?? '').trim();
  if (custom) {
    try {
      let rows = page.locator(custom);
      let c = await rows.count();
      if (c === 0) {
        rows = page.locator(custom).locator('tr');
        c = await rows.count();
      }
      if (c > 0) {
        if (onLog) onLog(`Patient rows: insurancePatientTableBodySelector (count=${c})`);
        return rows;
      }
    } catch {
      if (onLog) onLog('Patient rows: custom selector fail, auto strategies…');
    }
  }

  const strategies = [
    {
      label: 'chart table [FIRST|LAST|DOB] tbody>tr',
      rows: patientChartTableLocator(page).locator('tbody tr').filter({ has: page.locator('td') }),
    },
    {
      label: 'last table tbody>tr (td)',
      rows: page.getByRole('table').last().locator('tbody tr').filter({ has: page.locator('td') }),
    },
    {
      label: 'tbody>tr + link',
      rows: page.locator('tbody tr').filter({ has: page.locator('a, [role="link"]') }),
    },
    {
      label: 'tbody>tr + td',
      rows: page.locator('tbody tr').filter({ has: page.locator('td') }),
    },
    {
      label: '[role=row] (PRN/DOB)',
      rows: page
        .getByRole('row')
        .filter({ hasNot: page.locator('th, [role="columnheader"]') })
        .filter({ hasText: /PRN|\bDOB\b|Male|Female/i }),
    },
  ];

  for (const { label, rows } of strategies) {
    try {
      const c = await rows.count();
      if (c > 0) {
        if (onLog) onLog(`Patient rows: ${label} (count=${c})`);
        return rows;
      }
    } catch {
      continue;
    }
  }
  if (onLog) onLog('Patient rows: fallback tbody>tr');
  return page.locator('tbody tr').filter({ has: page.locator('td') });
}

/**
 * Patient row / naam click fail → full-page PNG (kahan click karna hai dekhne ke liye).
 * `config.insurancePatientClickFailScreenshotDir` = `'off'` → band.
 */
async function savePatientListClickFailScreenshot(page, reason, sheetName, onLog) {
  let raw = config.insurancePatientClickFailScreenshotDir;
  if (raw === undefined || raw === null) raw = './debug-pf-screenshots';
  raw = String(raw).trim();
  if (!raw || raw.toLowerCase() === 'off' || raw.toLowerCase() === 'false') return;
  const dir = resolvePath(raw);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const safe = String(sheetName ?? 'noname').replace(/[^\w\-.]+/g, '_').slice(0, 40);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 22);
    const r = String(reason ?? 'fail').replace(/[^\w\-]+/g, '_').slice(0, 36);
    const file = path.join(dir, `pf_${stamp}_${r}_${safe}.png`);
    await page.screenshot({ path: file, fullPage: true });
    const note = `[screenshot] patient list → ${file}`;
    if (onLog) onLog(note);
    else console.log(note);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (onLog) onLog(`[screenshot] error: ${m}`);
  }
}

/** Insurance / Payer modal — payer read fail ya debug (same folder as patient screenshots). */
async function saveInsuranceModalDebugScreenshot(page, reason, onLog) {
  let raw = config.insurancePatientClickFailScreenshotDir;
  if (raw === undefined || raw === null) raw = './debug-pf-screenshots';
  raw = String(raw).trim();
  if (!raw || raw.toLowerCase() === 'off' || raw.toLowerCase() === 'false') return;
  const dir = resolvePath(raw);
  try {
    fs.mkdirSync(dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').replace('T', '_').slice(0, 22);
    const r = String(reason ?? 'modal').replace(/[^\w\-]+/g, '_').slice(0, 40);
    const file = path.join(dir, `pf_modal_${stamp}_${r}.png`);
    await page.screenshot({ path: file, fullPage: true });
    const note = `[screenshot] insurance modal → ${file}`;
    if (onLog) onLog(note);
    else console.log(note);
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    if (onLog) onLog(`[screenshot] modal error: ${m}`);
  }
}

/**
 * PF patient list: cursor row par — scroll → hover → center `mouse.click` (phir link logic).
 */
async function tryPointerFocusAndClickPatientRow(row, onLog, timeoutMs = 12_000) {
  const page = row.page();
  const t = Math.min(timeoutMs, 14_000);
  try {
    await row.scrollIntoViewIfNeeded({ timeout: t });
    await row.waitFor({ state: 'visible', timeout: t });
    await page.waitForTimeout(200);
    await row.hover({ timeout: Math.min(t, 9000) }).catch(() => {});
    await page.waitForTimeout(100);
    const box = await row.boundingBox();
    if (box && box.width > 4 && box.height > 4) {
      const cx = box.x + Math.min(180, Math.max(24, box.width * 0.32));
      const cy = box.y + box.height / 2;
      await page.mouse.move(cx, cy);
      await page.waitForTimeout(50);
      await page.mouse.click(cx, cy);
      if (onLog) onLog(`Row — hover + pointer (${Math.round(cx)},${Math.round(cy)})`);
      return true;
    }
    await row.click({ position: { x: 52, y: 18 }, timeout: t });
    if (onLog) onLog('Row — offset click (bounding box nahi mila)');
    return true;
  } catch {
    return false;
  }
}

/**
 * PF kabhi link nahi deta — `span`/`td` par .click(); end mein DOM dispatch + `<tr>` force.
 */
async function tryClickPatientRowDomDispatch(row, sortedWords, onLog) {
  const handle = await row.elementHandle();
  if (!handle) return false;
  try {
    const reason = await handle.evaluate((el, ws) => {
      const norm = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
      const low = (s) => norm(s).toLowerCase();
      const cellMatch = (text, w) => {
        const t = low(text);
        const wl = w.toLowerCase();
        if (!t || !wl) return false;
        if (t === wl) return true;
        return t.split(/\s+/).some((p) => p === wl);
      };
      const nodes = el.querySelectorAll(
        'a, button, [role="button"], [role="link"], td, [role="gridcell"], span'
      );
      for (const w of ws) {
        for (const n of nodes) {
          const text = n.innerText || n.textContent || '';
          if (!cellMatch(text, w)) continue;
          if (norm(text).length > 120) continue;
          n.click();
          return `cell:${w}`;
        }
      }
      el.click();
      return 'row';
    }, sortedWords);
    if (onLog) onLog(`Row — DOM .click() (${reason}).`);
    return true;
  } catch {
    return false;
  } finally {
    await handle.dispose();
  }
}

/**
 * Row ke andar sheet word — link, getByText, td, button, force, dbl, `<tr>`, DOM.
 */
async function clickPatientNameLinkInRow(row, sheetName, nameClickMs, onLog) {
  const raw = String(sheetName ?? '').trim();
  const words = significantWordsFromSheetName(raw);
  const t = Math.min(nameClickMs, 12_000);

  if (await tryPointerFocusAndClickPatientRow(row, onLog, t)) {
    return true;
  }

  if (words.length === 0) {
    const fallback = row.locator('td').first();
    await fallback.scrollIntoViewIfNeeded().catch(() => {});
    await fallback.click({ timeout: nameClickMs, force: true }).catch(() => {});
    return true;
  }
  const sorted = [...words].sort((a, b) => b.length - a.length);

  async function clickIfVisible(loc, label, w, opts = {}) {
    const { force = false, dbl = false } = opts;
    try {
      await loc.scrollIntoViewIfNeeded({ timeout: 4000 });
      if (dbl) await loc.dblclick({ timeout: t, force });
      else await loc.click({ timeout: t, force });
      if (onLog) {
        onLog(`Row — "${w}" (${label})${force ? ' [force]' : ''}${dbl ? ' [dbl]' : ''}`);
      }
      return true;
    } catch {
      return false;
    }
  }

  for (const w of sorted) {
    const exactName = new RegExp(`^\\s*${escapeRegExp(w)}\\s*$`, 'i');
    const wordInName = new RegExp(`\\b${escapeRegExp(w)}\\b`, 'i');

    if (await clickIfVisible(row.getByRole('link', { name: exactName }).first(), 'link exact', w)) {
      return true;
    }
    if (await clickIfVisible(row.getByRole('link', { name: wordInName }).first(), 'link word', w)) {
      return true;
    }
    if (await clickIfVisible(row.locator('a').filter({ hasText: exactName }).first(), '<a> exact', w)) {
      return true;
    }
    if (await clickIfVisible(row.locator('a').filter({ hasText: wordInName }).first(), '<a> word', w)) {
      return true;
    }
    if (await clickIfVisible(row.getByText(exactName).first(), 'getByText exact', w)) {
      return true;
    }
    if (await clickIfVisible(row.getByText(wordInName).first(), 'getByText word', w)) {
      return true;
    }
    const cellExact = row.locator('td, [role="gridcell"]').filter({ hasText: exactName }).first();
    if (await clickIfVisible(cellExact, 'td exact', w)) {
      return true;
    }
    const cellWord = row.locator('td, [role="gridcell"]').filter({ hasText: wordInName }).first();
    if (await clickIfVisible(cellWord, 'td word', w, { force: true })) {
      return true;
    }
    if (await clickIfVisible(row.getByRole('button', { name: wordInName }).first(), 'button', w)) {
      return true;
    }
    if (
      await clickIfVisible(row.getByRole('link', { name: exactName }).first(), 'link exact+force', w, {
        force: true,
      })
    ) {
      return true;
    }
    if (await clickIfVisible(row.getByText(exactName).first(), 'text+force', w, { force: true })) {
      return true;
    }
    if (await clickIfVisible(row.getByRole('link', { name: exactName }).first(), 'link dbl', w, { dbl: true })) {
      return true;
    }
  }

  try {
    await row.scrollIntoViewIfNeeded({ timeout: 4000 });
    await row.click({ timeout: t, force: true });
    if (onLog) onLog('Row — poori row `<tr>` force click.');
    return true;
  } catch {
    /* */
  }

  if (await tryClickPatientRowDomDispatch(row, sorted, onLog)) return true;

  return false;
}

/**
 * Space+Enter ke baad jo chhota dropdown hai — wahan **DOB:** wala option (PRN nahi).
 */
export async function trySelectDobFilterOption(page, dobFull, onLog) {
  const raw = String(dobFull ?? '').trim();
  if (!raw) return false;
  const dobRe = dobMatchRegexFromAny(dobFull);
  const maxMs = config.indexPatientDropdownTimeoutMs ?? 120_000;

  const afterEnter = config.dobFilterDropdownAfterEnterMs ?? 1000;
  await page.waitForTimeout(afterEnter);

  const panel = page
    .locator('.ember-basic-dropdown-content')
    .filter({ has: page.locator('[role="option"], li') })
    .last();

  const panelVisible = await panel.isVisible().catch(() => false);
  const root = panelVisible ? panel : page;

  const pick = root
    .locator('[role="option"], .ember-power-select-option, li')
    .filter({ hasText: /DOB\s*:/i })
    .filter({ hasText: dobRe })
    .first();

  if (onLog) onLog(`Filter dropdown — "DOB:" option (PRN skip) — max ${maxMs / 1000}s…`);
  try {
    await pick.waitFor({ state: 'visible', timeout: maxMs });
    await pick.click();
    return true;
  } catch {
    const loose = page.getByText(/DOB\s*:/i, { exact: false }).filter({ hasText: dobRe }).first();
    try {
      await loose.waitFor({ state: 'visible', timeout: 8000 });
      await loose.click();
      if (onLog) onLog('DOB option (text fallback click).');
      return true;
    } catch {
      if (onLog) onLog('"DOB:" option visible nahi / click fail.');
      return false;
    }
  }
}

/**
 * DOB chip + patient list ke baad — pehli row jisme sheet naam se **koi bhi word** (≥2 chars) partial match ho;
 * click `getByText`-style lekin row scope: `getByRole('link')` / `<a>` jo us word se match kare (LAST/FIRST), avatar nahi.
 */
export async function tryClickFirstPatientResultRowByName(page, sheetName, onLog) {
  const name = String(sheetName ?? '').trim();
  const waitMs = config.insurancePatientTableWaitMs ?? 30_000;
  const nameClickMs = config.insurancePatientNameTimeoutMs ?? 15_000;

  await page.waitForTimeout(400);
  await page
    .getByText(/DOB:\s*[\d/]/i)
    .first()
    .waitFor({ state: 'visible', timeout: Math.min(waitMs, 20_000) })
    .catch(() => {});

  const rows = await resolvePatientListRows(page, onLog);

  if (onLog) onLog(`Patient table — pehli matching row — max ${waitMs / 1000}s…`);
  try {
    await rows.first().waitFor({ state: 'visible', timeout: waitMs });
  } catch {
    if (name) {
      if (onLog) onLog('Table row nahi — page par naam se click try.');
      const ok = await tryClickPatientName(page, name, nameClickMs);
      if (!ok) await savePatientListClickFailScreenshot(page, 'no-table-row', name, onLog);
      return ok;
    }
    await savePatientListClickFailScreenshot(page, 'no-table-row-empty-name', '', onLog);
    return false;
  }

  const count = await rows.count();
  if (!name) {
    const row0 = rows.first();
    if (await tryPointerFocusAndClickPatientRow(row0, onLog, nameClickMs)) {
      if (onLog) onLog('Pehli patient row — pointer (sheet mein naam khali).');
      return true;
    }
    try {
      await row0.locator('a').first().click({ timeout: nameClickMs });
      if (onLog) onLog('Pehli patient row (sheet mein naam khali).');
      return true;
    } catch {
      await savePatientListClickFailScreenshot(page, 'empty-name-row-click', '', onLog);
      return false;
    }
  }

  /** Sirf ek row — sheet word se naam-link; warna pehla td link. */
  if (count === 1) {
    const row = rows.first();
    const byWord = await clickPatientNameLinkInRow(row, name, nameClickMs, onLog);
    if (byWord) {
      if (onLog) onLog('Sirf 1 patient row — sheet word se link click.');
      return true;
    }
    try {
      await row.locator('td a').first().click({ timeout: nameClickMs });
      if (onLog) onLog('Sirf 1 patient row — fallback pehla td <a>.');
      return true;
    } catch {
      /* fall through */
    }
  }

  for (let i = 0; i < count; i++) {
    const row = rows.nth(i);
    if (!(await row.isVisible().catch(() => false))) continue;
    const txt = await row.innerText();
    if (!sheetNameAnyWordMatchesRow(txt, name)) continue;
    const clicked = await clickPatientNameLinkInRow(row, name, nameClickMs, onLog);
    if (clicked) {
      if (onLog) {
        const one = txt.replace(/\s+/g, ' ').trim().slice(0, 90);
        onLog(`Table row pick (sheet word partial): "${one}${txt.length > 90 ? '…' : ''}"`);
      }
      return true;
    }
  }

  if (onLog) onLog('Table mein naam match nahi — loose name click try.');
  const nameOk = await tryClickPatientName(page, name, nameClickMs);
  if (!nameOk) await savePatientListClickFailScreenshot(page, 'patient-open-failed', name, onLog);
  return nameOk;
}

/** @deprecated — `trySelectDobFilterOption` + `tryClickFirstPatientResultRowByName` */
export async function tryPickPatientDobRowMatchingName(page, dobFull, namePart, onLog) {
  const ok = await trySelectDobFilterOption(page, dobFull, onLog);
  if (!ok) return false;
  await page.waitForTimeout(900);
  return tryClickFirstPatientResultRowByName(page, String(namePart ?? '').trim(), onLog);
}

/** @deprecated sheet naam ke liye `tryPickPatientDobRowMatchingName` use karo */
export async function tryPickPatientDobRow(page, dobFull, onLog) {
  return tryPickPatientDobRowMatchingName(page, dobFull, '', onLog);
}

export async function focusPrimaryInsuranceField(page, onLog) {
  const L = typeof onLog === 'function' ? onLog : () => {};
  const raw = config.indexPrimaryInsuranceFieldSelectors ?? '';
  const parts = raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  async function isSkippableInsuranceInput(loc) {
    const aria = ((await loc.getAttribute('aria-label').catch(() => null)) || '').trim();
    const nm = ((await loc.getAttribute('name').catch(() => null)) || '').trim();
    const ph = ((await loc.getAttribute('placeholder').catch(() => null)) || '').trim();
    const id = ((await loc.getAttribute('id').catch(() => null)) || '').trim();
    const blob = `${aria} ${nm} ${ph} ${id}`.toLowerCase();
    if (/payer\s*name|^payer$/i.test(aria) || /^payer$/i.test(nm)) return true;
    if (/payer/i.test(id) && /ember/i.test(id)) return true;
    if (/member\s*id|subscriber\s*id/i.test(blob)) return true;
    if (/group\s*id|^group$/i.test(nm) || /group\s*id/i.test(aria)) return true;
    if (/copay\s*amount|effective\s*(from|to)/i.test(blob)) return true;
    return false;
  }

  if (parts.length > 0) {
    let lastErr;
    for (const sel of parts) {
      const loc = page.locator(sel).first();
      try {
        const t = /contenteditable/i.test(sel) ? 4000 : 15_000;
        await loc.waitFor({ state: 'visible', timeout: t });
        if (await isSkippableInsuranceInput(loc)) {
          continue;
        }
        await loc.click();
        return loc;
      } catch (e) {
        lastErr = e;
      }
    }
    throw lastErr ?? new Error('Primary insurance field not found in dialog');
  }

  const root = await resolveInsuranceFormRoot(page, L);
  if (!root) {
    L('Plan field: insurance form root nahi — screenshot.');
    await saveInsuranceModalDebugScreenshot(page, 'focusPrimary-no-form-root', L);
    throw new Error(
      'Insurance editor open nahi mila (dialog / ember-modal). Screenshot dekho — Edit Primary Insurance ke baad form dikhta hai?'
    );
  }

  const tryClickLoc = async (loc) => {
    await loc.waitFor({ state: 'visible', timeout: 8000 });
    if (await isSkippableInsuranceInput(loc)) return false;
    await loc.click();
    return true;
  };

  const labelTries = [
    () => root.getByRole('textbox', { name: /plan( name| type)?/i }),
    () => root.getByLabel(/plan( name| type)?/i),
    () => root.getByLabel(/primary.*insurance|insurance.*plan|coverage/i),
    () => root.getByRole('textbox', { name: /notes|comments|details/i }),
  ];
  for (const getLoc of labelTries) {
    const loc = getLoc().first();
    try {
      if (await tryClickLoc(loc)) return loc;
    } catch {
      continue;
    }
  }

  const textareas = root.locator('textarea');
  const nTa = await textareas.count();
  for (let i = 0; i < nTa; i++) {
    try {
      if (await tryClickLoc(textareas.nth(i))) return textareas.nth(i);
    } catch {
      continue;
    }
  }

  const inputs = root.locator('input[type="text"], input[type="search"]');
  const nIn = await inputs.count();
  for (let i = 0; i < nIn; i++) {
    try {
      if (await tryClickLoc(inputs.nth(i))) return inputs.nth(i);
    } catch {
      continue;
    }
  }

  const ce = root.locator('[contenteditable="true"]').first();
  try {
    await ce.waitFor({ state: 'visible', timeout: 4000 });
    if (!(await isSkippableInsuranceInput(ce))) {
      await ce.click();
      return ce;
    }
  } catch {
    /* */
  }

  throw new Error(
    'Primary insurance field not found in dialog (textarea / text input / short contenteditable try).'
  );
}

export async function readInsuranceFieldValue(locator) {
  const text = await locator.evaluate((el) => {
    if ('value' in el && el.value != null && el.value !== '') return String(el.value);
    return String(el.innerText || el.textContent || '').trim();
  });
  return text.trim();
}

/**
 * Left column "PRIMARY INSURANCE" / Insurance & eligibility — modal khula ho tab bhi yeh text DOM mein hota hai.
 */
async function readPayerFromLeftInsurancePanel(page, onLog) {
  const v = await page.evaluate(() => {
    const t = document.body.innerText || '';
    const patterns = [
      /Payer\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
      /PRIMARY\s*INSURANCE[\s\S]{0,1200}?Payer\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
      /Insurance\s*,\s*payment[\s\S]{0,1500}?Payer\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
    ];
    for (const re of patterns) {
      const m = t.match(re);
      if (m && m[1]) {
        const line = m[1].replace(/\s+/g, ' ').trim();
        if (line.length > 1 && line.length < 120 && !/^not\s+available$/i.test(line)) return line;
      }
    }
    return '';
  });
  const out = String(v || '').trim();
  if (out) onLog?.(`Payer (left / profile text): "${out.length > 80 ? `${out.slice(0, 80)}…` : out}"`);
  return out;
}

/** Left panel "Plan Name" (misal Gold Simple) — modal fail hone par Excel ke liye. */
async function readPlanFromLeftInsurancePanel(page, onLog) {
  const v = await page.evaluate(() => {
    const t = document.body.innerText || '';
    const patterns = [
      /Plan\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
      /PRIMARY\s*INSURANCE[\s\S]{0,1200}?Plan\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
      /Insurance\s*,\s*payment[\s\S]{0,1500}?Plan\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
    ];
    for (const re of patterns) {
      const m = t.match(re);
      if (m && m[1]) {
        const line = m[1].replace(/\s+/g, ' ').trim();
        if (line.length > 1 && line.length < 200) return line;
      }
    }
    return '';
  });
  const out = String(v || '').trim();
  if (out) onLog?.(`Plan (left / profile text): "${out.length > 100 ? `${out.slice(0, 100)}…` : out}"`);
  return out;
}

/**
 * Sirf **PAYER NAME** field (misal OSCAR) — PLAN NAME / HMO wala field nahi.
 */
async function resolvePayerNameField(page) {
  return page.evaluate(() => {
    function clipOf(el) {
      const r = el.getBoundingClientRect();
      const pad = 8;
      if (r.width < 40 || r.height < 16) return null;
      return {
        x: Math.max(0, r.left - pad),
        y: Math.max(0, r.top - pad),
        width: Math.min(r.width + pad * 2, window.innerWidth - Math.max(0, r.left - pad)),
        height: Math.min(r.height + pad * 2, 120),
      };
    }

    function isPlanOrHmoValue(v) {
      return (
        /HMO\s*[-–]|PPO\s*[-–]|EPO\s*[-–]|POS\s*[-–]/i.test(v) ||
        /Bronze|Silver|Gold\s+Simple|Chronic\s+Care|CKM/i.test(v) ||
        /^Plan\s*Name/i.test(v)
      );
    }

    function cleanPayerName(s) {
      const v = String(s || '')
        .replace(/\s+/g, ' ')
        .trim();
      if (!v || v.length > 80) return '';
      if (isPlanOrHmoValue(v)) return '';
      if (/^search\s+payers?$/i.test(v)) return '';
      if (/^eligibility/i.test(v)) return '';
      if (/^TYPE:/i.test(v)) return '';
      if (/^primary\s+insurance$/i.test(v)) return '';
      if (/^coverage\s+type:/i.test(v)) return '';
      if (/^medical$/i.test(v)) return '';
      return v;
    }

    function readInputInPayerRow(lb) {
      const forId = lb.getAttribute('for');
      if (forId) {
        const byFor = document.getElementById(forId);
        if (byFor?.value) {
          const v = cleanPayerName(byFor.value);
          if (v) return { payer: v, clip: clipOf(byFor.closest('div') || byFor) };
        }
      }
      let cur = lb.parentElement;
      for (let d = 0; d < 10 && cur; d++) {
        const inputs = cur.querySelectorAll(
          'input[type="text"], input[type="search"], input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"])'
        );
        for (const input of inputs) {
          const blob = `${input.getAttribute('aria-label') || ''} ${input.getAttribute('name') || ''} ${input.getAttribute('placeholder') || ''}`;
          if (/plan\s*name|member\s*id|group\s*id|copay/i.test(blob)) continue;
          const v = cleanPayerName(input.value);
          if (v) return { payer: v, clip: clipOf(cur) };
        }
        if (inputs.length === 1 && inputs[0]?.value) {
          const v = cleanPayerName(inputs[0].value);
          if (v) return { payer: v, clip: clipOf(cur) };
        }
        cur = cur.parentElement;
      }
      return null;
    }

    for (const lb of document.querySelectorAll('label, span, div, p, strong')) {
      const t = (lb.textContent || '').trim();
      if (!/^PAYER\s*NAME\*?$/i.test(t) && !/^Payer\s*Name\*?$/i.test(t)) continue;
      if (/PLAN/i.test(t)) continue;
      const hit = readInputInPayerRow(lb);
      if (hit) return hit;
    }

    for (const input of document.querySelectorAll('input[type="text"], input[type="search"]')) {
      const blob = `${input.getAttribute('aria-label') || ''} ${input.name || ''} ${input.id || ''}`.toLowerCase();
      if (!/payer/.test(blob) || /plan|member|group|copay/.test(blob)) continue;
      const v = cleanPayerName(input.value);
      if (v) return { payer: v, clip: clipOf(input) };
    }

    for (const card of document.querySelectorAll('div, section, article, li')) {
      const t = (card.innerText || '').slice(0, 900);
      if (!/PRIMARY\s*INSURANCE/i.test(t) || !/Payer\s*Name/i.test(t)) continue;
      const lines = t
        .replace(/\r/g, '\n')
        .split('\n')
        .map((l) => l.trim())
        .filter(Boolean);
      const idx = lines.findIndex((l) => /^Payer\s*Name\s*:?\s*$/i.test(l));
      if (idx >= 0 && lines[idx + 1]) {
        const v = cleanPayerName(lines[idx + 1]);
        if (v) return { payer: v, clip: clipOf(card) };
      }
    }

    return null;
  });
}

/**
 * Sirf viewport screenshot → OCR se payer (DOM walk / left panel / body parse nahi).
 * `config.insurancePayerOcrEnabled === false` → ''.
 */
async function readPayerFromScreenshotOcr(page, onLog) {
  const en = config.insurancePayerOcrEnabled;
  if (en === false || String(en).toLowerCase() === 'off') {
    return '';
  }

  const payerBlock = await resolvePayerNameField(page);
  if (payerBlock?.payer) {
    onLog?.(
      `Payer (PAYER NAME field): "${payerBlock.payer.length > 80 ? `${payerBlock.payer.slice(0, 80)}…` : payerBlock.payer}"`
    );
    return payerBlock.payer;
  }

  let createWorker;
  try {
    ({ createWorker } = await import('tesseract.js'));
  } catch {
    onLog?.('Payer OCR: `npm i tesseract.js` chalao (package.json mein add hai).');
    return '';
  }

  const clip = payerBlock?.clip;
  const png = await page.screenshot({
    type: 'png',
    ...(clip && clip.width > 30 && clip.height > 20 ? { clip } : {}),
  });

  let worker;
  try {
    worker = await createWorker('eng');
    await worker.setParameters({
      tessedit_char_whitelist:
        'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 .-_&()',
    });
    const {
      data: { text },
    } = await worker.recognize(Buffer.from(png));
    const raw = String(text || '').replace(/\r/g, '\n');
    const lines = raw
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    const payerIdx = lines.findIndex((l) => /^PAYER\s*NAME/i.test(l));
    if (payerIdx >= 0) {
      for (let i = payerIdx + 1; i < lines.length; i++) {
        if (/^PLAN\s*NAME/i.test(lines[i])) break;
        const out = lines[i].replace(/\s+/g, ' ').trim();
        if (
          out.length > 1 &&
          out.length < 80 &&
          !/^search\s+payers?$/i.test(out) &&
          !/HMO\s*[-–]|Gold\s+Simple|Bronze/i.test(out)
        ) {
          onLog?.(`Payer (OCR, PAYER NAME row): "${out}"`);
          return out;
        }
      }
    }
    const m = raw.match(/PAYER\s*NAME\*?\s*[\n\r|]+\s*([A-Za-z0-9][A-Za-z0-9\s.-]{1,40})/i);
    if (m?.[1]) {
      const out = m[1].replace(/\s+/g, ' ').trim();
      if (out.length > 1 && !/HMO|Gold\s+Simple/i.test(out)) {
        onLog?.(`Payer (screenshot OCR): "${out}"`);
        return out;
      }
    }
    onLog?.('Payer OCR: text mila lekin parse clear nahi.');
  } finally {
    await worker?.terminate().catch(() => {});
  }
  return '';
}

/**
 * Profile page (modal ke baghair) — purane generic patterns (fallback).
 */
async function readPayerNameFromProfileFallback(page) {
  const fromLeft = await readPayerFromLeftInsurancePanel(page, null);
  if (fromLeft) return fromLeft;
  const fromEval = await page.evaluate(() => {
    const t = document.body.innerText || '';
    const patterns = [
      /Primary\s*Insurance\s*[:\n]\s*([^\n]+)/i,
      /Insurance\s*&\s*Eligibility[\s\S]*?Primary\s*Insurance[^\n]*\n\s*([^\n]+)/i,
    ];
    for (const re of patterns) {
      const m = t.match(re);
      if (m && m[1]) {
        const line = m[1].replace(/\s+/g, ' ').trim();
        if (line.length > 2 && line.length < 120) return line;
      }
    }
    return '';
  });
  return String(fromEval || '').trim();
}

/**
 * PF overlay: pehle **"PAYER NAME"** text se parent tree par mark (edit khula ho to bhi role=dialog na ho).
 */
async function resolveInsuranceFormRoot(page, onLog) {
  const label = page.getByText(/PAYER\s*NAME\*?/i).first();
  try {
    await label.waitFor({ state: 'visible', timeout: 22_000 });
    const ok = await label.evaluate((el) => {
      const attr = 'data-pf-insurance-scrape-root';
      let cur = /** @type {HTMLElement | null} */ (el);
      let best = cur;
      for (let i = 0; i < 32 && cur; i++) {
        const inputs = cur.querySelectorAll(
          'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]), textarea'
        );
        const n = inputs.length;
        if (n >= 1) best = cur;
        if (n >= 2) {
          best = cur;
          break;
        }
        const cls = String(cur.className || '');
        const id = String(cur.id || '');
        if (
          n >= 1 &&
          (/modal|overlay|slide|pane|wormhole|ember-modal|liquid|pop/i.test(cls) ||
            /modal|overlay|slide/i.test(id))
        ) {
          best = cur;
          break;
        }
        cur = cur.parentElement;
      }
      if (!best) return false;
      document.querySelectorAll(`[${attr}]`).forEach((x) => x.removeAttribute(attr));
      best.setAttribute(attr, '1');
      return true;
    });
    if (ok) {
      const root = page.locator(`[${PF_INSURANCE_ROOT_ATTR}="1"]`).first();
      await root.waitFor({ state: 'attached', timeout: 5000 });
      onLog?.('Insurance form: root = PAYER NAME ancestor (marked).');
      return root;
    }
  } catch (e) {
    onLog?.(`PAYER NAME root: ${e instanceof Error ? e.message : String(e)}`);
  }

  const tries = [
    page.getByRole('dialog').filter({ hasText: /PAYER\s*NAME|Member\s*ID|Edit patient insurance/i }),
    page.getByRole('alertdialog'),
    page.getByRole('dialog'),
    page
      .locator('.ember-modal-dialog, [class*="modal-dialog"], [class*="Modal"]')
      .filter({ hasText: /PAYER\s*NAME|Member\s*ID|Edit patient insurance/i }),
  ];
  for (const loc of tries) {
    const first = loc.first();
    try {
      await first.waitFor({ state: 'visible', timeout: 9000 });
      if (await first.isVisible().catch(() => false)) {
        onLog?.('Insurance form: root mil gaya (dialog / ember-modal).');
        return first;
      }
    } catch {
      continue;
    }
  }
  onLog?.('Insurance form: koi root visible nahi.');
  return null;
}

/**
 * Sirf `document.body` text se payer — **payer input par click / `inputValue` nahi** (mess avoid).
 * Pehle left panel + OCR use karo; yeh last DOM-text fallback.
 */
export async function readPayerNameFromInsuranceDialog(page, onLog) {
  onLog?.('Payer: sirf body text parse (payer locator interaction nahi).');
  const v = await page.evaluate(() => {
    const t = document.body.innerText || '';
    const pats = [
      /Payer\s*Name\s*[:\n\r]+\s*([^\n\r]+)/i,
      /PAYER\s*NAME\*?\s*[\n\r]+\s*([^\n\r]+)/i,
    ];
    for (const re of pats) {
      const m = t.match(re);
      if (m?.[1]) {
        const s = m[1].replace(/\s+/g, ' ').trim();
        if (s.length > 1 && s.length < 120 && !/^search\s+payers?$/i.test(s)) return s;
      }
    }
    return '';
  });
  if (v) {
    onLog?.(`Payer (body parse): "${v.length > 80 ? `${v.slice(0, 80)}…` : v}"`);
    return v;
  }
  return readPayerNameFromProfileFallback(page);
}

/** @returns {Promise<boolean>} true if click ho gaya */
export async function tryClickPatientName(page, name, timeoutMs) {
  const n = String(name).trim();
  if (!n) return true;
  const exact = page.getByText(new RegExp(`^${escapeRegExp(n)}$`, 'i')).first();
  try {
    await exact.waitFor({ state: 'visible', timeout: timeoutMs });
    await exact.click();
    return true;
  } catch {
    try {
      const loose = page.getByText(n, { exact: false }).first();
      await loose.waitFor({ state: 'visible', timeout: 8000 });
      await loose.click();
      return true;
    } catch {
      return false;
    }
  }
}

export function chartsLocator(page) {
  return page
    .getByRole('link', { name: /Charts/i })
    .or(page.locator('a').filter({ hasText: /^\s*Charts\s*$/i }))
    .or(page.locator('a[href*="chart"], a[href*="Chart"]'))
    .first();
}

export async function clickChartsOnce(page) {
  const charts = chartsLocator(page);
  await charts.waitFor({ state: 'visible', timeout: ACTION_MS });
  await charts.click();
}

/** Charts → patient search box (hamesha Charts click; pehle wala “skip” hata diya). */
export async function ensureChartsPatientSearch(page, { flagFast = false, log } = {}) {
  const L = log ?? (() => {});
  const searchBox = page.getByRole('textbox', { name: 'Search all patients' });
  L('Charts pe click…');
  await clickChartsOnce(page);
  await delay(page, flagFast);
  await searchBox.waitFor({ state: 'visible', timeout: ACTION_MS });
}

/**
 * Har patient ke flow ke baad Charts list — agla DOB search saaf state se.
 * (Profile / chart ke andar se bahar nikalne ke liye.)
 */
export async function goBackToChartsPatientList(page, { flagFast = false, log } = {}) {
  const L = log ?? (() => {});
  L('Patient status save — Charts pe wapas (agla patient).');
  await clickChartsOnce(page);
  await delay(page, flagFast);
  const searchBox = page.getByRole('textbox', { name: 'Search all patients' });
  await searchBox.waitFor({ state: 'visible', timeout: ACTION_MS });
}

async function finishPatientReturnToCharts(page, flagFast, log) {
  const L = log ?? (() => {});
  try {
    await goBackToChartsPatientList(page, { flagFast, log: L });
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    L(`Charts wapas nahi hua (warn): ${msg} — agla patient try karenge.`);
  }
}

/**
 * Login (agar form ho) + Charts. `log` optional (msg) => void.
 */
export async function runLoginAndOpenCharts(page, { flagFast, log } = {}) {
  const L = log ?? (() => {});
  await page.goto(config.loginUrl, { waitUntil: 'domcontentloaded', timeout: 120_000 });
  await delay(page, flagFast);

  const emailField = page
    .getByRole('textbox', { name: /^Email$/i })
    .or(page.getByRole('textbox', { name: /email/i }))
    .or(page.locator('input[type="email"]'))
    .first();
  const passwordField = page
    .getByRole('textbox', { name: /^Password$/i })
    .or(page.getByLabel(/password/i))
    .or(page.locator('input[type="password"]'))
    .first();
  const needsFormLogin = await emailField.isVisible({ timeout: 10_000 }).catch(() => false);
  await delay(page, flagFast);
  L(needsFormLogin ? 'Login form — credentials' : 'Session already logged-in');

  if (needsFormLogin) {
    const email = (process.env.PF_EMAIL ?? LOGIN_EMAIL).trim();
    const password = (process.env.PF_PASSWORD ?? LOGIN_PASSWORD).trim();
    await typeIntoField(emailField, email);
    await delay(page, flagFast);
    await typeIntoField(passwordField, password);
    await delay(page, flagFast);
    await page.getByRole('button', { name: 'Log in' }).click();
    await delay(page, flagFast);
    const postMs = config.indexPostLoginWaitMs ?? 15_000;
    L(`${postMs / 1000}s OTP/MFA browser mein…`);
    await waitWithHeartbeat(page, postMs, 'OTP/MFA');
  }

  await clickChartsOnce(page);
  await delay(page, flagFast);
  L('Charts open.');
}

/**
 * Charts par ho; DOB search → patient → Profile → Primary insurance → payer + plan read.
 * @param {{ dobFull: string, namePart?: string, flagFast?: boolean, log?: (s: string) => void }} p
 * @returns {Promise<{ payer: string, plan: string }>}
 */
export async function capturePrimaryInsuranceForDob(page, p) {
  const { dobFull, namePart, flagFast = false, log } = p;
  const L = log ?? (() => {});

  await ensureChartsPatientSearch(page, { flagFast, log: L });

  const searchBox = page.getByRole('textbox', { name: 'Search all patients' });
  const notFoundText = config.insuranceNameNotFoundText ?? 'not found';

  const fillDob = padDobMMDDYYYYForInput(dobFull);
  const norm = normalizeDobForSearch(dobFull);
  L(`Search DOB type: "${fillDob}" (sheet: "${String(dobFull).trim()}", normalized ${norm})`);
  await searchBox.click();
  await delay(page, flagFast);
  await searchBox.press('Control+A');
  await searchBox.press('Backspace');
  await searchBox.fill(fillDob);
  await delay(page, flagFast);
  L('Search: DOB ke baad Space + Enter (dropdown)');
  await searchBox.press('Space');
  await searchBox.press('Enter');

  const filterOk = await trySelectDobFilterOption(page, dobFull, L);
  if (!filterOk) {
    L(`"DOB:" filter option nahi mila — "${notFoundText}", agla patient.`);
    await softDismissOverlays(page);
    await finishPatientReturnToCharts(page, flagFast, L);
    return { payer: '', plan: notFoundText };
  }

  const rowOk = await tryClickFirstPatientResultRowByName(
    page,
    String(namePart ?? '').trim(),
    L
  );
  if (!rowOk) {
    L(`Patient list / naam click nahi hua — "${notFoundText}", agla patient.`);
    await softDismissOverlays(page);
    await finishPatientReturnToCharts(page, flagFast, L);
    return { payer: '', plan: notFoundText };
  }
  await delay(page, flagFast);

  const name = String(namePart ?? '').trim();
  if (name) {
    L('DOB filter + table row — Profile pe ja rahe hain.');
  }

  await page.getByRole('link', { name: 'Profile' }).click();
  await delay(page, flagFast);
  await page
    .getByRole('heading', { name: /^Pinned note$/i })
    .click({ timeout: ACTION_MS })
    .catch(async () => {
      await page.locator('h3').filter({ hasText: /^Pinned note$/i }).first().click();
    });
  await delay(page, flagFast);
  await page.getByRole('button', { name: 'Edit Primary Insurance' }).click();
  await delay(page, flagFast);
  try {
    try {
      await page
        .getByText(/PAYER\s*NAME|Member\s*ID|Edit patient insurance/i)
        .first()
        .waitFor({ state: 'visible', timeout: 25_000 });
    } catch {
      L('Insurance editor: "PAYER NAME" / Member ID text abhi tak nahi — screenshot.');
      await saveInsuranceModalDebugScreenshot(page, 'after-edit-no-payer-label', L);
    }

    const payer = await readPayerFromScreenshotOcr(page, L);
    if (!payer) {
      L('Payer name khali — viewport screenshot OCR se nahi mila (debug folder / tesseract check).');
    }

    const planLeft = await readPlanFromLeftInsurancePanel(page, L);
    let plan = planLeft;
    try {
      const insuranceField = await focusPrimaryInsuranceField(page, L);
      await delay(page, flagFast);
      const planModal = (await readInsuranceFieldValue(insuranceField)).trim();
      if (planModal) {
        plan = planModal;
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      L(`Modal plan field nahi mila: ${msg} — Excel ke liye left panel "Plan Name" use.`);
      await saveInsuranceModalDebugScreenshot(page, 'plan-modal-read-fail', L);
      plan = planLeft;
    }
    plan = (plan || '').trim();
    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(400);
    await finishPatientReturnToCharts(page, flagFast, L);
    return { payer, plan };
  } finally {
    await clearInsuranceRootMarker(page).catch(() => {});
  }
}
