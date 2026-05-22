import fs from 'node:fs';
import XLSX from 'xlsx';
import config from './config.mjs';
import {
  ACTION_MS,
  capturePrimaryInsuranceForDob,
  runLoginAndOpenCharts,
} from './insurance-flow.mjs';
import {
  buildInsuranceJobsFromSheet,
  colLetterToZeroIndex,
} from './sheet-insurance-read.mjs';
import { getFirstPage, launchPersistentChrome, resolvePath } from './pw-launch.mjs';

function expandRefForColumn(worksheet, colIndex) {
  if (!worksheet['!ref']) return;
  const range = XLSX.utils.decode_range(worksheet['!ref']);
  if (colIndex > range.e.c) range.e.c = colIndex;
  worksheet['!ref'] = XLSX.utils.encode_range(range);
}

/**
 * Login ek dafa, phir har row: Charts → DOB → plan column likho.
 * @param {{
 *   excelPath: string,
 *   outputPath: string,
 *   headless?: boolean,
 *   flagFast?: boolean,
 *   storageStatePath?: string | null,
 *   setupLog?: (msg: string) => void,
 *   captureLog?: (msg: string) => void,
 *   rowProgress?: (info: { index: number, total: number, excelRow: number, dob: string, status: string, detail?: string }) => void,
 * }} opts
 * @returns {Promise<{ ok: number, fail: number, jobCount: number }>}
 */
export async function runInsuranceDobBatch(opts) {
  const {
    excelPath,
    outputPath,
    headless = config.headless,
    flagFast = false,
    storageStatePath = null,
    setupLog = () => {},
    captureLog = () => {},
    rowProgress,
  } = opts;

  const resolvedExcel = resolvePath(excelPath);
  const resolvedOut = resolvePath(outputPath);

  if (!fs.existsSync(resolvedExcel)) {
    throw new Error(`Excel/CSV not found: ${resolvedExcel}`);
  }

  const dobLetter = config.insuranceDobColumnLetter ?? 'C';
  const planLetter = config.insurancePlanOutputColumnLetter ?? 'D';
  const planCol = colLetterToZeroIndex(planLetter);
  const planHeader = String(config.insurancePlanOutputColumnHeader ?? 'Plans').trim() || 'Plans';
  const payerLetterRaw = config.insurancePayerOutputColumnLetter;
  const payerLetter =
    payerLetterRaw !== undefined && payerLetterRaw !== null && String(payerLetterRaw).trim() !== ''
      ? String(payerLetterRaw).trim()
      : null;
  const payerCol = payerLetter ? colLetterToZeroIndex(payerLetter) : null;

  const workbook = XLSX.readFile(resolvedExcel, { cellDates: true });
  const sheetName = config.sheetName ?? workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet) {
    throw new Error(`Sheet not found: ${sheetName}`);
  }

  const jobs = buildInsuranceJobsFromSheet(worksheet, config);
  if (!jobs.length) {
    throw new Error(`Column ${dobLetter} mein koi DOB nahi (row 2 se neeche).`);
  }

  worksheet[XLSX.utils.encode_cell({ r: 0, c: planCol })] = { t: 's', v: planHeader };
  expandRefForColumn(worksheet, planCol);

  setupLog(
    `Rows with DOB: ${jobs.length} → "${planHeader}" column ${planLetter}${payerCol != null ? `, Payer ${payerLetter}` : ''}; output: ${resolvedOut}`
  );

  const storageResolved =
    storageStatePath && fs.existsSync(resolvePath(storageStatePath))
      ? resolvePath(storageStatePath)
      : null;

  const context = await launchPersistentChrome({
    headless,
    navigationTimeout: config.navigationTimeoutMs,
    ...(storageResolved ? { storageState: storageResolved } : {}),
  });
  const page = await getFirstPage(context);
  page.setDefaultTimeout(ACTION_MS);
  page.setDefaultNavigationTimeout(config.navigationTimeoutMs);

  let ok = 0;
  let fail = 0;

  try {
    await runLoginAndOpenCharts(page, {
      flagFast,
      log: setupLog,
    });

    setupLog(
      'Ek hi Chrome: har patient ke baad sirf Charts + DOB flow dobara (dobara login nahi).'
    );

    const nf = (config.insuranceNameNotFoundText ?? 'not found').toLowerCase();

    for (let i = 0; i < jobs.length; i++) {
      const { r, dob, name } = jobs[i];
      const dobUsed = String(dob).trim();
      let plan = '';
      let status = 'ok';
      let detail = '';
      try {
        const res = await capturePrimaryInsuranceForDob(page, {
          dobFull: dobUsed,
          namePart: name || undefined,
          flagFast,
          log: captureLog,
        });
        plan = res.plan;
        const payer = res.payer;
        let planCell = plan;
        if (payerCol == null && payer && plan && !String(plan).includes(payer)) {
          planCell = `${payer}\n${plan}`;
        }
        const pref = XLSX.utils.encode_cell({ r, c: planCol });
        worksheet[pref] = { v: planCell };
        expandRefForColumn(worksheet, planCol);
        if (payerCol != null && payer) {
          const prefP = XLSX.utils.encode_cell({ r, c: payerCol });
          worksheet[prefP] = { v: payer };
          expandRefForColumn(worksheet, payerCol);
        }
        ok++;
        if (String(plan).trim().toLowerCase() === nf) {
          status = 'not found';
        } else {
          detail = payer ? `payer=${payer.length}ch; ${plan.length} chars` : `${plan.length} chars`;
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        plan = `ERROR: ${msg}`;
        const pref = XLSX.utils.encode_cell({ r, c: planCol });
        worksheet[pref] = { v: plan };
        expandRefForColumn(worksheet, planCol);
        fail++;
        status = 'fail';
        detail = msg;
      }
      rowProgress?.({
        index: i + 1,
        total: jobs.length,
        excelRow: r + 1,
        dob: dobUsed,
        status,
        detail,
      });
    }

    XLSX.writeFile(workbook, resolvedOut);
    setupLog(`File save ho gayi: ${resolvedOut} (OK: ${ok}, Failed: ${fail})`);
  } finally {
    await context.close();
  }

  return { ok, fail, jobCount: jobs.length };
}
