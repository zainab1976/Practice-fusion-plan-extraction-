import config from './config.mjs';
import { runInsuranceDobBatch } from './insurance-batch-run.mjs';
import { resolvePath } from './pw-launch.mjs';

function parseArgs() {
  const args = process.argv.slice(2);
  const out = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--excel' && args[i + 1]) out.excelPath = args[++i];
    else if (a === '--output' && args[i + 1]) out.outputPath = args[++i];
    else if (a === '--headless') out.headless = true;
    else if (a === '--headed') out.headless = false;
    else if (a === '--fast') out.fast = true;
  }
  return out;
}

async function main() {
  const overrides = parseArgs();
  const excelPath = resolvePath(
    overrides.excelPath ?? config.insuranceBatchExcelPath ?? config.excelPath
  );
  const outputPath = resolvePath(
    overrides.outputPath ?? config.insuranceBatchOutputPath ?? config.outputPath
  );

  const storagePath = config.storageStatePath ? resolvePath(config.storageStatePath) : null;

  const { ok, fail, jobCount } = await runInsuranceDobBatch({
    excelPath,
    outputPath,
    headless: overrides.headless ?? config.headless,
    flagFast: !!overrides.fast,
    storageStatePath: storagePath,
    setupLog: (m) => console.log(`  [setup] ${m}`),
    captureLog: () => {},
    rowProgress: ({ index, total, excelRow, dob, status, detail }) => {
      process.stdout.write(
        `[${index}/${total}] Excel row ${excelRow}  sheet-DOB="${dob}"  … `
      );
      if (status === 'not found') console.log('not found');
      else if (status === 'fail') console.log(`fail: ${detail ?? ''}`);
      else console.log(detail?.includes('chars') ? `ok (${detail})` : 'ok');
    },
  });

  console.log('');
  console.log(`Rows processed: ${jobCount}`);
  console.log(`OK: ${ok}, Failed: ${fail}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
