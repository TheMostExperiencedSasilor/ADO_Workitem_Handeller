const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFile } = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');
const {
  localDay, formatDay, parseDay, detectRounds, loggerColor, dailyActivity,
} = require('../frontend/test-suite-execution-model.js');

const day = value => parseDay(`2026/12/${String(value).padStart(2, '0')}`);
const timestamp = value => `${formatDay(day(value)).replaceAll('/', '-')}T12:00:00Z`;
const record = (date, extra = {}) => ({
  loggedAt: timestamp(date), resultId: String(date), runId: '1', testPointId: '9',
  loggerId: 'alex', loggerName: 'Alex', loggerSource: 'creation', ...extra,
});
const detect = (records, today, options = {}) => detectRounds(records, {
  threshold: 5, coverageStart: day(1) - 10, observedDay: day(today), ...options,
});

test('five full days close a round at last activity, grouping multiple ADO runs', () => {
  const entries = [record(1), record(2, { runId: '2' }), record(4)];
  const [pending] = detect(entries, 9);
  assert.equal(pending.status, 'In Progress');
  assert.equal(pending.end, null);
  const [closed] = detect(entries, 10);
  assert.equal(closed.status, 'Inactive');
  assert.equal(closed.start, day(1));
  assert.equal(closed.end, day(4));
  assert.equal(closed.confirmation, day(9));
  assert.equal(closed.duration, 4);
  assert.equal(closed.activeDays, 3);
  assert.equal(closed.uniquePoints, 1);
  assert.equal(closed.completion, null);
});

test('four inactive days continue the same round and a later gap starts another', () => {
  const entries = [record(1), record(6, { testPointId: '10' }), record(12)];
  const [first, second] = detect(entries, 15);
  assert.equal(first.records.length, 2);
  assert.equal(first.uniquePoints, 2);
  assert.equal(first.duration, 6);
  assert.equal(second.start, day(12));
  assert.equal(second.status, 'In Progress');
  assert.equal(second.duration, 4);
  assert.equal(detect(entries, 15, { threshold: 6 }).length, 1);
});

test('verified Active transition wins when observed before the inactivity deadline', () => {
  const [completed] = detect([record(1)], 10, {
    activeObservations: [{ at: '2026-12-01T10:00:00Z', activeCount: 1 }, { at: timestamp(1), activeCount: 0 }],
  });
  assert.equal(completed.status, 'Completed');
  assert.equal(completed.duration, 1);
  assert.equal(completed.completion, 100);
  const [alreadyInactive] = detect([record(1)], 10, {
    activeObservations: [{ at: timestamp(1), activeCount: 1 }, { at: timestamp(7), activeCount: 0 }],
  });
  assert.equal(alreadyInactive.status, 'Inactive');
});

test('detects left-censored rounds without inventing a true start or denominator', () => {
  const [round] = detect([record(1, { testPointId: null })], 2, { coverageStart: day(1) });
  assert.equal(round.partialStart, true);
  assert.equal(round.uniquePoints, null);
  assert.equal(round.completion, null);
  assert.deepEqual(detect([], 2), []);
});

test('daily bins preserve gaps, stable contributor identities and unfiltered daily totals', () => {
  const records = [record(1), record(1, { loggerId: 'blair' }), record(3, { loggerId: null })];
  const bins = dailyActivity(records, day(1), day(3), () => true);
  assert.deepEqual(bins.map(bin => bin.total), [2, 0, 1]);
  assert.deepEqual([...bins[0].segments.keys()], ['alex', 'blair']);
  assert.deepEqual([...bins[2].segments.keys()], ['unknown']);
  assert.equal(loggerColor('unknown'), '#778395');
  assert.equal(loggerColor('alex'), loggerColor('alex'));
  assert.notEqual(loggerColor('alex'), loggerColor('blair'));
  const filtered = dailyActivity(records, day(1), day(3), id => id === 'alex');
  assert.equal(filtered[0].total, 2);
  assert.equal(filtered[0].visibleTotal, 1);
});

test('calendar arithmetic rejects invalid dates and keeps the displayed format', () => {
  assert.equal(parseDay('2026/02/30'), null);
  assert.equal(parseDay('2026-12-01'), null);
  assert.equal(formatDay(day(1)), '2026/12/01');
  assert.equal(localDay(timestamp(1)), localDay(new Date(timestamp(1))));
});

const browserEnabled = process.env.RUN_BROWSER_TESTS === '1' || Boolean(process.env.TEST_CHROMIUM_PATH);
test('one Charts URL load fetches only its suite and displays the interactive histogram', {
  skip: !browserEnabled && 'Enable Chromium tests with RUN_BROWSER_TESTS=1',
}, async t => {
  const { chromium } = require('playwright');
  const historyPath = '/api/test-plans/execution-analytics/history';
  const metadata = { observedAt: '2026-12-15T08:00:00Z', historicalActiveAvailable: false };
  let releaseOlderHistory;
  const olderHistory = new Promise(resolve => { releaseOlderHistory = resolve; });
  t.after(releaseOlderHistory);
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === historyPath && url.searchParams.get('suiteId') === '8') {
      response.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      response.write(JSON.stringify({ ...metadata, records: [record(1, { loggerName: 'New suite logger' })] }) + '\n');
      await olderHistory;
      const olderRecord = record(1, { resultId: '23', loggedAt: '2026-10-10T12:00:00Z', loggerName: 'New suite logger' });
      response.end(JSON.stringify({ ...metadata, records: [olderRecord], warnings: {}, complete: true }) + '\n');
      return;
    }
    const file = path.basename(url.pathname) || 'index.html';
    const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
    try {
      const content = await readFile(path.join(__dirname, '../frontend', file));
      response.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream' });
      response.end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
  t.after(() => browser.close());
  const page = await browser.newPage({ timezoneId: 'Asia/Shanghai', viewport: { width: 1500, height: 1100 } });
  page.setDefaultTimeout(7000);
  await page.clock.setFixedTime(new Date('2026-12-15T08:00:00Z'));
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const analyticsRequests = [];
  const rows = [
    record(1, { loggedAt: '2026-11-30T17:00:00Z' }),
    record(1, { resultId: '2', loggerId: 'blair', loggerName: 'Blair', loggerSource: 'lastUpdate' }),
    record(3), record(3, { resultId: '4', loggerId: 'blair', loggerName: 'Blair', loggerSource: 'lastUpdate' }),
    record(3, { resultId: '5', loggerId: 'casey', loggerName: 'Casey' }), record(4), record(6),
    record(13), record(14, { loggerId: 'blair', loggerName: 'Blair', loggerSource: 'lastUpdate' }),
  ];
  await page.route('**/api/**', async route => {
    const url = new URL(route.request().url());
    let json = { status: 'ok' };
    if (url.pathname === '/api/setup/status') json = { adoConnected: true };
    if (url.pathname.startsWith('/api/test-plans/execution-analytics/')) analyticsRequests.push(url);
    if (url.pathname.endsWith('/execution-analytics/history')) {
      assert.equal(url.searchParams.has('start'), false);
      if (url.searchParams.get('suiteId') === '8') return route.continue();
      return route.fulfill({ contentType: 'application/x-ndjson', body: [
        JSON.stringify({ ...metadata, records: rows }),
        JSON.stringify({ ...metadata, records: [], warnings: {}, complete: true }),
      ].join('\n') + '\n' });
    }
    if (url.pathname === '/api/test-plans/read-suite') {
      const scope = new URL(route.request().postDataJSON().url).searchParams;
      if (!scope.has('suiteId')) return route.fulfill({ status: 400, json: { error: 'suiteId is missing' } });
      json = {
        planId: Number(scope.get('planId')), suiteId: Number(scope.get('suiteId')),
        testPoints: [{ outcome: 'Passed', tester: 'Assigned tester' }],
      };
    }
    await route.fulfill({ json });
  });

  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.getByRole('tab', { name: 'Test Results', exact: true }).click();
  await page.locator('#testResultsChartsTab').click();
  const chartsUrl = page.locator('#testChartsUrl');
  const loadCharts = page.locator('#loadTestChartsButton');
  const suiteUrl = 'https://dev.azure.com/example/project/_testPlans/charts';
  await chartsUrl.fill(suiteUrl + '?planId=2&suiteId=3');
  const from = page.locator('#executionFrom');
  assert.equal(await from.inputValue(), '');
  assert.equal(analyticsRequests.length, 0);
  assert.equal(await page.locator('#executionPlan, #executionSuite').count(), 0);
  await loadCharts.click();
  await page.getByText('Outcome distribution', { exact: true }).waitFor();
  await page.getByRole('button', { name: '2026/12/01 · Blair · 1 results' }).hover();
  assert.equal(await from.inputValue(), '2026/12/01');
  const tooltip = page.locator('#executionTooltip');
  assert.match(await tooltip.innerText(), /Result Logger: Blair[\s\S]*Results Logged: 1[\s\S]*Daily Total: 2[\s\S]*Contribution: 50.0%[\s\S]*Last updater/);
  await page.locator('#executionAnalyticsHeading').hover();
  assert.equal(await tooltip.isVisible(), false);
  const idleToggle = page.getByRole('checkbox', { name: 'Hide trailing idle days' });
  assert.equal(await idleToggle.isChecked(), true);
  assert.equal(await page.locator('.execution-day').count(), 14);
  assert.equal(await page.locator('.execution-day').nth(1).locator('.execution-segment').count(), 0);
  const metrics = await page.locator('#executionMetrics').innerText();
  await idleToggle.uncheck();
  assert.equal(await page.locator('.execution-day').count(), 15);
  assert.equal(await page.locator('#executionMetrics').innerText(), metrics);
  await idleToggle.check();
  assert.equal(await page.locator('.execution-day').count(), 14);
  await page.evaluate(() => {
    const showPicker = HTMLInputElement.prototype.showPicker;
    HTMLInputElement.prototype.showPicker = function () {
      showPicker.call(this);
      this.dataset.opened = 'true';
    };
  });
  for (const [field, date, expectedDays] of [['Through', '2026-12-05', 4], ['From', '2026-12-02', 3]]) {
    await page.getByRole('button', { name: `Open ${field} calendar` }).click();
    const picker = page.locator(`#execution${field}Picker`);
    assert.equal(await picker.getAttribute('data-opened'), 'true');
    await page.keyboard.press('Escape');
    await picker.fill(date);
    assert.equal(await page.locator(`#execution${field}`).inputValue(), date.replaceAll('-', '/'));
    assert.equal(await page.locator('.execution-day').count(), expectedDays);
  }
  await page.locator('#executionThroughPicker').fill('2026-12-15');
  await from.fill('');
  await from.blur();
  assert.equal(await from.inputValue(), '2026/12/01');
  assert.equal(await page.locator('#executionPlot table').count(), 0);
  assert.equal(await page.getByRole('table', { name: 'Testing round history' }).count(), 0);
  const dayColumn = page.locator('.execution-day').filter({ has: page.getByRole('button', { name: 'Focus on 2026/12/03' }) });
  const bar = dayColumn.locator('.execution-bar');
  await bar.hover({ position: { x: 4, y: 12 } });
  assert.equal(await bar.evaluate(node => node.getBoundingClientRect().height), 380);
  assert.notEqual(await dayColumn.evaluate(node => getComputedStyle(node, '::after').borderColor), 'rgba(0, 0, 0, 0)');
  await bar.click({ position: { x: 4, y: 12 } });
  assert.equal(await page.locator('.execution-day').count(), 1);
  assert.equal(await page.locator('#executionDaySummary').innerText(), '2026/12/03 · 3 results logged');
  const timeline = page.locator('#executionTimeline');
  const expanded = page.locator('.execution-segment').first();
  assert.ok((await expanded.boundingBox()).width >= (await timeline.boundingBox()).width * 0.8);
  assert.deepEqual(await page.locator('.execution-segment-label').allTextContents(), ['Alex · 1', 'Blair · 1', 'Casey · 1']);
  const dayLegend = page.getByRole('button', { name: 'Blair · 1 result', exact: true });
  await dayLegend.click();
  assert.equal(await page.locator('#executionDaySummary').innerText(), '2026/12/03 · 3 results logged · 2 visible');
  await dayLegend.click();
  await page.getByRole('button', { name: 'Back to timeline' }).click();
  assert.equal(await page.locator('.execution-day').count(), 14);
  const dateButton = page.getByRole('button', { name: 'Focus on 2026/12/03' });
  await dateButton.press('Enter');
  assert.equal(await page.locator('.execution-day').count(), 1);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.execution-day').count(), 14);
  assert.equal(await dateButton.evaluate(node => document.activeElement === node), true);

  const roundFilter = page.locator('#executionRound');
  await roundFilter.selectOption({ label: 'Round 1 · 2026/12/01 · Inactive' });
  assert.match(await page.locator('#executionMetrics').innerText(), /Round Duration \(days\)\s*6/);
  await page.locator('#executionLoggers').click();
  await page.locator('#executionLoggers-menu').getByText('Alex', { exact: true }).click();
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  assert.equal(await page.getByRole('button', { name: /· Blair ·/ }).count(), 0);
  assert.match(await page.locator('#executionMetrics').innerText(), /Round Duration \(days\)\s*6/);
  await page.getByRole('button', { name: 'Alex', exact: true }).click();
  assert.equal(await page.locator('.execution-segment').count(), 0);
  await page.getByRole('button', { name: 'Alex', exact: true }).click();
  assert.equal(await page.locator('.execution-segment').count(), 4);
  const fromFilter = page.locator('#executionFrom');
  await fromFilter.fill('2026/12/02');
  await fromFilter.blur();
  assert.equal(await page.locator('.execution-day').count(), 5);
  await page.locator('#executionThreshold').fill('8');
  assert.equal(await roundFilter.locator('option').count(), 2);
  const requestSummary = () => analyticsRequests.map(url => [
    url.pathname, url.searchParams.get('planId'), url.searchParams.get('suiteId'),
  ]);
  assert.deepEqual(requestSummary(), [[historyPath, '2', '3']]);

  if (process.env.EXECUTION_ANALYTICS_SCREENSHOT) {
    await fromFilter.fill('2026/12/01');
    await fromFilter.blur();
    await page.locator('#executionThreshold').fill('5');
    await page.locator('#executionRound').selectOption('');
    await page.locator('#executionLoggers').click();
    await page.getByRole('button', { name: 'Clear Selection', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();
    await page.getByRole('button', { name: 'Focus on 2026/12/03' }).click();
    await page.getByRole('heading', { name: 'Daily Result Logging Activity' }).hover();
    await page.locator('.execution-analytics').screenshot({ path: process.env.EXECUTION_ANALYTICS_SCREENSHOT });
  }

  await from.fill('2026/12/01');
  await from.blur();
  await chartsUrl.fill(suiteUrl + '?planId=7');
  assert.equal(await page.locator('#executionContent').isVisible(), false);
  assert.equal(await page.locator('#executionRefresh').isDisabled(), true);
  await loadCharts.click();
  await page.getByText('suiteId is missing', { exact: true }).waitFor();
  assert.deepEqual(requestSummary(), [[historyPath, '2', '3']]);

  await chartsUrl.fill(suiteUrl + '?suiteId=8&planId=7');
  await loadCharts.click();
  await page.getByRole('button', { name: '2026/12/01 · New suite logger · 1 results' }).waitFor();
  assert.equal(await from.inputValue(), '2026/12/01');
  assert.equal(await page.locator('#executionLoading').isVisible(), true);
  releaseOlderHistory();
  await page.getByRole('button', { name: '2026/10/10 · New suite logger · 1 results' }).waitFor();
  assert.equal(await from.inputValue(), '2026/10/10');
  await page.locator('#executionRefresh').click();
  await page.getByRole('button', { name: '2026/10/10 · New suite logger · 1 results' }).waitFor();
  assert.equal(await from.inputValue(), '2026/10/10');
  assert.deepEqual(requestSummary(), [[historyPath, '2', '3'], [historyPath, '7', '8'], [historyPath, '7', '8']]);
  assert.deepEqual(errors, []);
});
