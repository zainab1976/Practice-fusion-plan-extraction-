import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import config from './config.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export function resolvePath(p) {
  return path.isAbsolute(p) ? p : path.join(__dirname, p);
}

/**
 * Reuses the same Chrome profile directory every run (cookies, session, etc.).
 * @param {import('playwright').BrowserContextOptions & import('playwright').LaunchOptions} [overrides]
 */
export async function launchPersistentChrome(overrides = {}) {
  const userDataDir = resolvePath(
    config.playwrightChromeUserDataDir ?? './.playwright-chrome-profile'
  );

  const options = {
    headless: overrides.headless ?? config.headless,
    slowMo: config.slowMoMs || undefined,
    ...overrides,
  };

  if (!('channel' in overrides) && config.useInstalledGoogleChrome !== false) {
    options.channel = 'chrome';
  }

  return chromium.launchPersistentContext(userDataDir, options);
}

/** Persistent context often opens with one tab already; reuse it or open a new page. */
export async function getFirstPage(context) {
  const pages = context.pages();
  if (pages.length > 0) return pages[0];
  return context.newPage();
}
