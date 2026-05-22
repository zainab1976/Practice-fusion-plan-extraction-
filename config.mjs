/**
 * Edit this file for your Excel path, URL pattern, and selectors.
 *
 * URL placeholders:
 *   {{name}}         — raw name as stored in Excel (use inside path if safe)
 *   {{encodedName}}  — encodeURIComponent(name) for query strings
 */

export default {
  /**
   * Practice Fusion login screen (used by save-auth.mjs only).
   * @see https://static.practicefusion.com/apps/ehr/index.html#/login
   */
  loginUrl: 'https://static.practicefusion.com/apps/ehr/index.html#/login',

  /** Sheet / CSV (Excel jaisi) — patient list + DOB yahan se padho. */
  excelPath: './patients-with-insurance-plans.xlsx',

  /** Where to write results (original columns kept + Plan + ExportError). */
  outputPath: './patients-with-plans.xlsx',

  /** Sheet name, or null for the first sheet. */
  sheetName: null,

  /** export-insurance-dob.mjs: Excel column letter for DOB (e.g. C). */
  insuranceDobColumnLetter: 'C',

  /** Same-row patient name (e.g. B). Agar screen par na mile to Plan = insuranceNameNotFoundText. */
  insuranceNameColumnLetter: 'B',

  /** Jab column B ka naam UI par match na ho. */
  insuranceNameNotFoundText: 'not found',

  /** Name link / text dikhne tak max wait (ms). */
  insurancePatientNameTimeoutMs: 15_000,

  /** Primary insurance / plan text — column D default (batch + export). */
  insurancePlanOutputColumnLetter: 'D',

  /** Column D header row text (batch output). */
  insurancePlanOutputColumnHeader: 'Plans',

  /** Payer name (PAYER NAME box, misal OSCAR) — column E. Khali = plan cell mein `payer\\nplan` merge. */
  insurancePayerOutputColumnLetter: 'E',

  /**
   * Payer left-panel DOM se na mile to viewport screenshot → OCR (`tesseract.js`).
   * `false` = OCR band (sirf DOM).
   */
  insurancePayerOcrEnabled: true,

  /** Batch input — wahi workbook jisme aap patients save karte ho (DOB col C, Patient col B). */
  insuranceBatchExcelPath: './patients-with-insurance-plans.xlsx',

  /** Batch output workbook (`index.js` + `export-insurance-dob.mjs` dono yahan likhte hain). */
  insuranceBatchOutputPath: './patients-with-insurance-plans.xlsx',

  /**
   * Header text for the patient name column (must match your Excel header row).
   * Example: "Patient Name", "Full Name", "Name"
   */
  nameColumnHeader: 'Name',

  /**
   * URL template for each patient. Replace with your real URL from Practice Fusion or elsewhere.
   * Example: `https://example.com/chart?name={{encodedName}}`
   */
  urlTemplate:
    'https://REPLACE_WITH_YOUR_BASE_URL/path?patient={{encodedName}}',

  /**
   * CSS selector for the element that contains the full plan text to capture.
   * Use DevTools (F12) → pick an element that wraps the plan body.
   */
  planSelector: 'body',

  /** Max time to wait for navigation (ms). */
  navigationTimeoutMs: 90_000,

  /** Run browser without UI so you can log in or solve MFA when false. */
  headless: false,

  /** Slow down operations (ms per Playwright action); 0 = off. */
  slowMoMs: 50,

  /** Extra pause after each step in index.js (milliseconds). */
  stepPauseMs: 5000,

  /** index.js: Log in ke baad sirf browser mein OTP/MFA ke liye intezar (terminal prompt nahi). */
  indexPostLoginWaitMs: 15_000,

  /**
   * Saved session after login: run `npm run save-auth` once, then exports reuse cookies.
   * Or: `npx playwright open <login-url> --save-storage=auth.json`
   */
  storageStatePath: './auth.json',

  /**
   * Playwright uses this folder as Chrome's user-data-dir so every run is the same browser profile.
   * (Not your normal daily Chrome profile — a dedicated copy for this project.)
   * Close other runs before starting another: only one process can use this folder at a time.
   */
  playwrightChromeUserDataDir: './.playwright-chrome-profile',

  /** If true, use installed Google Chrome; if false, bundled Chromium (still same profile folder). */
  useInstalledGoogleChrome: true,

  /**
   * index.js: DOB type ke baad dropdown/result dikhne tak max intezar (fixed seconds nahi).
   */
  indexPatientDropdownTimeoutMs: 120_000,

  /** Space+Enter ke baad "DOB:" / "PRN:" filter dropdown tak intezar (ms). */
  dobFilterDropdownAfterEnterMs: 1000,

  /** DOB chip + patient table rows dikhne tak (ms). */
  insurancePatientTableWaitMs: 30_000,

  /**
   * Optional: DevTools → patient list ke **data rows** ka CSS (har row = `tr` ya wohi node).
   * Misal: `table.some-class tbody tr` — pehle yeh try hota hai, phir auto FIRST/LAST/DOB table.
   */
  insurancePatientTableBodySelector: '',

  /**
   * Patient row / naam click jab fail ho → full-page PNG yahan (project path).
   * Dekh kar batana / inspect: kahan click hona chahiye.
   * `'off'` ya `false` = screenshots band.
   */
  insurancePatientClickFailScreenshotDir: './debug-pf-screenshots',

  /**
   * Patient search box dikh raha ho to Charts dubara click skip — itna ms tak check.
   */
  chartsSearchAlreadyVisibleTimeoutMs: 3000,

  /** index.js fallback jab Excel na mile ya pehli DOB row khali ho; batch hamesha sheet se. */
  indexPatientDobFull: '10/13/1965',

  /** index.js: patient search result — DOB substring to match (Ember ids change every build). */
  indexPatientDobFragment: '10/13',

  /** index.js: pick row that also shows this name (case-insensitive substring). */
  indexPatientNamePart: 'Rey',

  /**
   * Plan / notes field — khali chhoro = dialog mein auto (textarea → inputs, payer/member/group skip).
   * Sirf tab comma list use karo jab ek hi stable CSS ho; purana `contenteditable` + `.first()` = 15s timeout pe atak jata tha.
   */
  indexPrimaryInsuranceFieldSelectors: '',
};
