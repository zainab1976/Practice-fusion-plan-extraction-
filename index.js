import fs from 'node:fs';
import XLSX from 'xlsx';
import config from './config.mjs';
import { runInsuranceDobBatch } from './insurance-batch-run.mjs';
import {
  ACTION_MS,
  capturePrimaryInsuranceForDob,
  runLoginAndOpenCharts,
} from './insurance-flow.mjs';
import { buildInsuranceJobsFromSheet } from './sheet-insurance-read.mjs';
import { getFirstPage, launchPersistentChrome, resolvePath } from './pw-launch.mjs';

const argv = new Set(process.argv.slice(2));
const flagHeadless = argv.has('--headless');
const flagFast = argv.has('--fast');
/** Sirf pehli row test — poori file ke liye flag mat lagao (default = saari rows). */
const flagOne = argv.has('--one');

let stepNo = 0;
function logStep(msg) {
  stepNo += 1;
  const t = new Date().toLocaleTimeString('en-GB', { hour12: false });
  console.log(`[${t}] ${String(stepNo).padStart(2, '0')}. ${msg}`);
}

function resolveFirstDobNameFromSheet() {
  const excelPath = resolvePath(
    config.insuranceBatchExcelPath ?? config.excelPath ?? './patients.xlsx'
  );
  if (!fs.existsSync(excelPath)) {
    console.warn(
      `[warn] Excel nahi mila: ${excelPath} — config.indexPatientDobFull / indexPatientNamePart fallback.`
    );
    return {
      dob: config.indexPatientDobFull ?? '10/13/1965',
      name: config.indexPatientNamePart ?? 'Rey',
      source: 'config',
      excelPath: null,
      jobCount: 0,
    };
  }
  const wb = XLSX.readFile(excelPath, { cellDates: true });
  const sn = config.sheetName ?? wb.SheetNames[0];
  const ws = wb.Sheets[sn];
  if (!ws) {
    console.warn(`[warn] Sheet "${sn}" nahi — config fallback.`);
    return {
      dob: config.indexPatientDobFull ?? '10/13/1965',
      name: config.indexPatientNamePart ?? 'Rey',
      source: 'config',
      excelPath: null,
      jobCount: 0,
    };
  }
  const jobs = buildInsuranceJobsFromSheet(ws, config);
  if (!jobs.length) {
    console.warn('[warn] Sheet mein column C par koi DOB nahi — config fallback.');
    return {
      dob: config.indexPatientDobFull ?? '10/13/1965',
      name: config.indexPatientNamePart ?? 'Rey',
      source: 'config',
      excelPath,
      jobCount: 0,
    };
  }
  const first = jobs[0];
  return {
    dob: first.dob,
    name: first.name || config.indexPatientNamePart || 'Rey',
    source: `sheet row ${first.r + 1}`,
    excelPath,
    jobCount: jobs.length,
  };
}

async function main() {
  const preview = resolveFirstDobNameFromSheet();
  const outputPath = resolvePath(
    config.insuranceBatchOutputPath ?? config.outputPath ?? './patients-with-insurance-plans.xlsx'
  );
  const storagePath = config.storageStatePath ? resolvePath(config.storageStatePath) : null;

  const useBatch =
    !flagOne &&
    preview.excelPath &&
    preview.jobCount > 0 &&
    fs.existsSync(preview.excelPath);

  if (useBatch) {
    logStep(
      `Poori sheet: ${preview.jobCount} patient(s) — ${preview.excelPath} → Plan save: ${outputPath}`
    );
    logStep('Pehli row example (sheet): ' + preview.source + ` → DOB="${preview.dob}", name="${preview.name}"`);
    const { ok, fail, jobCount } = await runInsuranceDobBatch({
      excelPath: preview.excelPath,
      outputPath,
      headless: flagHeadless ? true : config.headless,
      flagFast,
      storageStatePath: storagePath,
      setupLog: (m) => logStep(m),
      captureLog: () => {},
      rowProgress: ({ index, total, excelRow, dob, status, detail }) => {
        process.stdout.write(
          `[${index}/${total}] row ${excelRow} DOB="${dob}" … `
        );
        if (status === 'not found') console.log('not found');
        else if (status === 'fail') console.log(`fail: ${detail ?? ''}`);
        else console.log(detail?.includes('chars') ? `ok (${detail})` : 'ok');
      },
    });
    console.log('Flow complete.');
    logStep(`Total rows: ${jobCount}, OK: ${ok}, Failed: ${fail}`);
    return;
  }

  if (flagOne && preview.jobCount > 1) {
    console.log('[info] --one: sirf pehli DOB row chal rahi hai (batch nahi).');
  }

  const { dob, name, source } = preview;
  logStep(`DOB/name source: ${source} → DOB="${dob}", name="${name}"`);

  logStep('Chrome (persistent profile)…');
  const context = await launchPersistentChrome({
    headless: flagHeadless ? true : config.headless,
    navigationTimeout: config.navigationTimeoutMs,
    ...(storagePath && fs.existsSync(storagePath) ? { storageState: storagePath } : {}),
  });
  const page = await getFirstPage(context);
  page.setDefaultTimeout(ACTION_MS);
  page.setDefaultNavigationTimeout(config.navigationTimeoutMs);

  try {
    await runLoginAndOpenCharts(page, {
      flagFast,
      log: (m) => logStep(m),
    });

    logStep(`Single run — sheet/config DOB "${dob}"`);
    let plan = '';
    let payer = '';
    try {
      const res = await capturePrimaryInsuranceForDob(page, {
        dobFull: dob,
        namePart: name,
        flagFast,
        log: (m) => logStep(m),
      });
      plan = res.plan;
      payer = res.payer;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      logStep(`Error: ${msg}`);
      plan = `ERROR: ${msg}`;
    }

    console.log('Flow complete.');
    logStep(`Payer: "${payer}" (${payer.length} chars)`);
    logStep(`Plan length: ${plan.length} chars (pehle 200): ${plan.slice(0, 200)}…`);
  } finally {
    await context.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
