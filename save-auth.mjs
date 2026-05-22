import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { fileURLToPath } from 'node:url';
import config from './config.mjs';
import { getFirstPage, launchPersistentChrome, resolvePath } from './pw-launch.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

async function main() {
  const outPath = config.storageStatePath
    ? resolvePath(config.storageStatePath)
    : path.join(__dirname, 'auth.json');

  const loginUrl =
    config.loginUrl ??
    'https://static.practicefusion.com/apps/ehr/index.html#/login';

  const context = await launchPersistentChrome({ headless: false });
  const page = await getFirstPage(context);
  await page.goto(loginUrl, { waitUntil: 'domcontentloaded', timeout: 120_000 });

  const rl = readline.createInterface({ input, output });
  await rl.question(
    'Complete login (and MFA if prompted). When the app is ready, press Enter to save cookies… '
  );
  rl.close();

  await context.storageState({ path: outPath });
  await context.close();

  console.log(`Saved session: ${outPath}`);
  console.log('Set storageStatePath in config.mjs to this path if it differs.');
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
