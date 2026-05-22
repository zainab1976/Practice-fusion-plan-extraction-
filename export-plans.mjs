import fs from 'node:fs';
import XLSX from 'xlsx';
import config from './config.mjs';
import { getFirstPage, launchPersistentChrome, resolvePath } from './pw-launch.mjs';
import { runStepsBeforeExtract } from './steps.mjs';

function buildUrl(name) {
  const encodedName = encodeURIComponent(String(name).trim());
  return config.urlTemplate
    .replace(/\{\{encodedName\}\}/g, encodedName)
    .replace(/\{\{name\}\}/g, String(name).trim());
}

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--excel' && args[i + 1]) out.excelPath = args[++i];
    else if (a === '--output' && args[i + 1]) out.outputPath = args[++i];
    else if (a === '--headless') out.headless = true;
    else if (a === '--headed') out.headless = false;
  }
  return out;
}

async function extractPlan(page) {
  const locator = page.locator(config.planSelector).first();
  await locator.waitFor({ state: 'visible', timeout: 60_000 });
  const text = await locator.innerText();
  return text.trim();
}

async function main() {
  const overrides = parseArgs();
  const excelPath = resolvePath(overrides.excelPath ?? config.excelPath);
  const outputPath = resolvePath(overrides.outputPath ?? config.outputPath);

  if (!fs.existsSync(excelPath)) {
    console.error(`Excel file not found: ${excelPath}`);
    console.error('Place your file there or pass --excel path/to/file.xlsx');
    process.exit(1);
  }

  const workbook = XLSX.readFile(excelPath);
  const sheetName = config.sheetName ?? workbook.SheetNames[0];
  const worksheet = workbook.Sheets[sheetName];
  if (!worksheet) {
    console.error(`Sheet not found: ${sheetName}`);
    process.exit(1);
  }

  const rows = XLSX.utils.sheet_to_json(worksheet);
  const header = config.nameColumnHeader;

  const storagePath = config.storageStatePath
    ? resolvePath(config.storageStatePath)
    : null;
  if (storagePath && fs.existsSync(storagePath)) {
    console.log(`Also loading storage state: ${storagePath}`);
  }

  const context = await launchPersistentChrome({
    headless: overrides.headless ?? config.headless,
    navigationTimeout: config.navigationTimeoutMs,
    ...(storagePath && fs.existsSync(storagePath) ? { storageState: storagePath } : {}),
  });
  const page = await getFirstPage(context);

  let completed = 0;
  let failed = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const name = row[header];

    if (name === undefined || name === null || String(name).trim() === '') {
      row.Plan = '';
      row.ExportError = 'Skipped (empty name)';
      continue;
    }

    const url = buildUrl(name);
    process.stdout.write(`[${i + 1}/${rows.length}] ${String(name).trim()} … `);

    try {
      await page.goto(url, {
        waitUntil: 'domcontentloaded',
        timeout: config.navigationTimeoutMs,
      });

      await runStepsBeforeExtract(page, {
        name: String(name).trim(),
        rowIndex: i,
      });

      const planText = await extractPlan(page);
      row.Plan = planText;
      row.ExportError = '';
      completed++;
      console.log('ok');
    } catch (err) {
      failed++;
      row.Plan = '';
      row.ExportError = err instanceof Error ? err.message : String(err);
      console.log(`fail: ${row.ExportError}`);
    }
  }

  await context.close();

  const outSheet = XLSX.utils.json_to_sheet(rows);
  const outBook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(outBook, outSheet, sheetName.slice(0, 31) || 'Sheet1');
  XLSX.writeFile(outBook, outputPath);

  console.log('');
  console.log(`Done. Saved: ${outputPath}`);
  console.log(`Completed: ${completed}, Failed: ${failed}, Total rows: ${rows.length}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
