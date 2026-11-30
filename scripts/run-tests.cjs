#!/usr/bin/env node
'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');

const SEQUENTIAL_FRAMEWORK_TESTS = [
  'tests/dsh-local-extensions.test.cjs',
  'tests/questionnaire-form-framework.test.cjs',
  'tests/member-applications.test.cjs',
  'tests/member-application-writes.test.cjs',
  'tests/activity-registration-note-batch.test.cjs',
  'tests/activity-batch-checkin.test.cjs',
  'tests/activity-registration-inspect.test.cjs',
  'tests/activity-registration-agenda.test.cjs',
  'tests/activity-registration-tags.test.cjs',
  'tests/activity-print-settings.test.cjs',
  'tests/activity-registration-reminder.test.cjs',
  'tests/activity-registration-answers.test.cjs',
  'tests/activity-payment-inspect.test.cjs',
  'tests/activity-registration-review.test.cjs',
];

const BROWSER_TESTS = new Set([
  'captcha-slider.test.cjs',
  'patchright-login.test.cjs',
  'shy-api.test.cjs',
  'sms-form.test.cjs',
  'tests/site-carousel.test.cjs',
  'tests/site-links.test.cjs',
  'tests/site-page-audit.test.cjs',
  'tests/site-style-dependency.test.cjs',
  'tests/site-svg.test.cjs',
  'tests/site-w4-closeout.test.cjs',
]);

const SUBPROJECT_TEST_DIRS = [
  'cert-image-update/tests',
  'declare/tests',
  'offer-import/tests',
];

function collect(dir, relPrefix = '') {
  const full = path.join(ROOT, dir);
  if (!fs.existsSync(full)) return [];
  return fs.readdirSync(full, { withFileTypes: true })
    .filter(e => e.isFile() && e.name.endsWith('.test.cjs'))
    .map(e => (relPrefix ? relPrefix + '/' : '') + e.name)
    .sort();
}

const DEFAULT_FILE_TIMEOUT_MS = Number(process.env.XHY_TEST_FILE_TIMEOUT_MS) || 600000;
const DEFAULT_SUITE_TIMEOUT_MS = Number(process.env.XHY_TEST_SUITE_TIMEOUT_MS) || 900000;
// Native interpreter/JobHost startup is also exercised inside test files; bound process-level fan-out.
const SUITE_CONCURRENCY = 4;

function runSuite(label, files, extraArgs = [], options = {}) {
  if (!files.length) return 0;
  const { perFile = false, timeoutMs = perFile ? DEFAULT_FILE_TIMEOUT_MS : DEFAULT_SUITE_TIMEOUT_MS } = options;
  console.error(`[run-tests] ${label} (${files.length} files, concurrency=${perFile ? 1 : SUITE_CONCURRENCY}, timeout=${Math.round(timeoutMs / 1000)}s${perFile ? '/file' : '/suite'})`);
  if (perFile) {
    let failed = 0;
    for (const file of files) {
      console.error(`[run-tests]   -> ${file}`);
      const result = spawnSync(process.execPath, ['--test', ...extraArgs, file], {
        cwd: ROOT,
        stdio: 'inherit',
        windowsHide: true,
        timeout: timeoutMs,
      });
      if (result.error && result.error.code === 'ETIMEDOUT') {
        console.error(`[run-tests] TIMEOUT (${Math.round(timeoutMs / 1000)}s): ${file}`);
        failed = failed || 124;
      } else if ((result.status ?? 1) !== 0) {
        failed = failed || (result.status ?? 1);
      }
    }
    return failed;
  }
  const result = spawnSync(process.execPath, ['--test', `--test-concurrency=${SUITE_CONCURRENCY}`, ...extraArgs, ...files], {
    cwd: ROOT,
    stdio: 'inherit',
    windowsHide: true,
    timeout: timeoutMs,
  });
  if (result.error && result.error.code === 'ETIMEDOUT') {
    console.error(`[run-tests] TIMEOUT (${Math.round(timeoutMs / 1000)}s): ${label}`);
    return 124;
  }
  return result.status ?? 1;
}

function main(argv = process.argv.slice(2)) {
  const mode = argv[0] || '--all';
  if (!['--all', '--unit', '--browser', '--extra', '--list'].includes(mode)) {
    console.error('用法：node scripts/run-tests.cjs [--all|--unit|--browser|--extra|--list]');
    process.exit(2);
  }

  const seqSet = new Set(SEQUENTIAL_FRAMEWORK_TESTS);
  const rootTests = collect('.').filter(f => !seqSet.has(f));
  const testsDir = collect('tests', 'tests').filter(f => !seqSet.has(f));
  const extraTests = SUBPROJECT_TEST_DIRS.flatMap(d => collect(d, d));
  const allParallel = [...rootTests, ...testsDir];

  const unitParallel = allParallel.filter(f => !BROWSER_TESTS.has(f));
  const browserOnly = allParallel.filter(f => BROWSER_TESTS.has(f));

  if (mode === '--list') {
    console.log(JSON.stringify({
      sequential: SEQUENTIAL_FRAMEWORK_TESTS.filter(f => fs.existsSync(path.join(ROOT, f))),
      unit: unitParallel,
      browser: browserOnly,
      extra: extraTests,
    }, null, 2));
    return;
  }

  const seqExisting = SEQUENTIAL_FRAMEWORK_TESTS.filter(f => fs.existsSync(path.join(ROOT, f)));

  if (mode === '--browser') {
    process.exitCode = runSuite('browser', browserOnly);
    return;
  }
  if (mode === '--extra') {
    process.exitCode = runSuite('subprojects', extraTests);
    return;
  }
  if (mode === '--unit') {
    const s1 = runSuite('sequential-framework', seqExisting, ['--test-concurrency=1'], { perFile: true });
    const s2 = runSuite('unit', unitParallel);
    const s3 = runSuite('subprojects', extraTests);
    process.exitCode = s1 || s2 || s3;
    return;
  }

  const s1 = runSuite('sequential-framework', seqExisting, ['--test-concurrency=1'], { perFile: true });
  const s2 = runSuite('parallel-root-and-tests', allParallel);
  const s3 = runSuite('subprojects', extraTests);
  process.exitCode = s1 || s2 || s3;
}

if (require.main === module) main();
