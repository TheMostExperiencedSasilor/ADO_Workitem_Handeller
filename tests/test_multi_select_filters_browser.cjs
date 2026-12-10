const assert = require('node:assert/strict');
const { test } = require('node:test');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const browserEnabled = process.env.RUN_BROWSER_TESTS === '1' || Boolean(process.env.TEST_CHROMIUM_PATH);
const screenshotDir = process.env.FILTER_SCREENSHOTS;

async function serveFrontend() {
  const frontend = path.resolve(__dirname, '../frontend');
  const contentTypes = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
  const server = http.createServer(async (request, response) => {
    const file = path.basename(new URL(request.url, 'http://localhost').pathname) || 'index.html';
    try {
      const content = await fs.readFile(path.join(frontend, file));
      response.writeHead(200, { 'Content-Type': contentTypes[path.extname(file)] || 'application/octet-stream' });
      response.end(content);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server;
}
const suiteUrl = 'https://dev.azure.com/example/project/_testPlans/execute?planId=2&suiteId=3';
const examples = [
  ['Dynamics', 'Not Executed', 'Alex', 'alex@example.test', 'UFT Developer', 'Failed', 'Passed'],
  ['Heat Exchanger', 'Not Executed', 'Blair', 'blair@example.test', 'Silk4Net', 'Timeout', 'Passed'],
  ['LNG', 'Not Executed', 'Alex', 'alex@example.test', 'UFT Developer', 'Passed', 'Passed'],
  ['Dynamics', 'Failed', 'Alex', 'alex@example.test', 'UFT Developer', 'Failed', 'Failed'],
  ['Hydrocracker', 'Not Executed', 'Blair', 'blair@example.test', 'Silk4Net', 'Aborted', 'Passed'],
  ['', 'Passed', '', '', '', '', ''],
];
const entries = [...examples, ...Array.from({ length: 78 }, (_, i) =>
  [`Utility Area ${String(i + 1).padStart(2, '0')}`, 'Passed', 'Casey', 'casey@example.test', 'UFT Developer',
    'Passed', 'Passed'])];
const title = (area, id) => `${area || 'General'} regression check ${id}`;
const points = entries.map(([area, outcome, tester, testerEmail], i) => ({
  testCaseId: 1001 + i, testPointId: 2001 + i, configurationId: 7, configuration: 'Windows',
  title: title(area, 1001 + i), tester, testerId: tester?.toLowerCase() || null, testerEmail, testerKnown: true, outcome
}));
const rows = points.map(p => ({
  id: p.testCaseId, key: `${p.testCaseId}:${p.testPointId}:7`, title: p.title, configuration: p.configuration,
  testPointId: p.testPointId, tester: p.tester, testerId: p.testerId, testerEmail: p.testerEmail,
  testerKnown: true, script: `VSTS${p.testCaseId}`,
}));
const cycle = { id: 'one', planId: 2, suiteId: 3, name: 'Regression Cycle', revision: 1, showRound3: true, roundRuns: {},
  records: Object.fromEntries(rows.map((row, i) => {
    const first = entries[i][5], second = entries[i][6];
    return [row.key, { overrides: {}, snapshots: {
      ...(first && { round1: { source: 'CSV', outcome: first } }),
      ...(second && { round2: { source: 'ADO', outcome: second } }),
      ...(i === 0 && { round3: { source: 'CSV', outcome: 'Blocked' } }) } }];
  })) };
const families = ['HYSYS Family', 'Heat Transfer Family', 'HYSYS Family', 'HYSYS Family', 'Utility Family', ''];
const workItems = entries.map(([area, , , , tool], i) => ({
  id: 1001 + i,
  fields: {
    'System.Title': points[i].title,
    'Custom.ProductFamilyCode': 'Internal code',
    'AspenTech.ProductFamily': i === 1 ? { displayName: families[i] } : families[i] ?? 'Utility Family',
    'Custom.ProductArea': i === 4 ? 'Sample Files_HYSYS' : area,
    'Custom.AutomationTestTool': tool,
  },
}));
const awaitMatch = (page, selector, literal) => page.waitForFunction(
  ([selector, literal]) => document.querySelector(selector).textContent.includes(literal), [selector, literal]);
test('Planner and Tracker compact filters work with full suite data in Chromium',
  { skip: !browserEnabled && 'Enable real-browser tests with RUN_BROWSER_TESTS=1' }, async t => {
    const { chromium } = require('playwright');
    const server = await serveFrontend();
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1500, height: 1050 }, deviceScaleFactor: 1 });
    page.setDefaultTimeout(6000);
    const calls = [];
    const apiWrites = () => calls.filter(call => call.method !== 'GET').length;
    const guardRequests = () => calls.filter(call => !call.path.endsWith('/status') && !call.path.endsWith('/health')).length;
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', async route => {
      const request = route.request(), method = request.method(), path = new URL(request.url()).pathname;
      calls.push({ path, method });
      let json = { status: 'ok' };
      if (path === '/api/setup/status') json = { adoConnected: true, sessionGeneration: 7 };
      if (path === '/api/test-plans/read-suite') json = { planId: 2, suiteId: 3, suiteName: 'Example Regression Suite',
        planName: 'Release Plan', sessionGeneration: 7, testPoints: points };
      if (path === '/api/work-items/read') json = { workItems };
      if (path === '/api/result-tracker/load-suite') json = { planId: 2, suiteId: 3, suiteName: 'Example Regression Suite', contexts: [cycle] };
      if (path === '/api/result-tracker/contexts/one') {
        if (method === 'PUT') Object.assign(cycle, request.postDataJSON(), { revision: cycle.revision + 1 });
        json = cycle;
      }
      if (path === '/api/result-tracker/contexts/one/data') json = { context: cycle, rows, warnings: [], baseUrl: 'https://dev.azure.com/example/project' };
      await route.fulfill({ json });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    const resultsTab = page.getByRole('tab', { name: 'Test Results', exact: true });
    if (await resultsTab.count()) await resultsTab.click();
    await page.locator('#testResultsPlannerTab').click();
    await page.locator('#plannerTestPlanUrl').fill(suiteUrl);
    await page.locator('#plannerLoadSuiteButton').click();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 84 of 84');
    const beforePlanner = guardRequests();
    const planner = page.locator('#testResultsPlannerPanel');
    const family = page.locator('#plannerFilterProductFamily');
    const familyMenu = page.locator('#plannerFilterProductFamily-menu');
    const product = page.locator('#plannerFilterProductArea');
    const productMenu = page.locator('#plannerFilterProductArea-menu');
    const products = productMenu.locator('.multi-filter-options label');
    const search = productMenu.getByRole('searchbox');
    const table = page.locator('.planner-table-wrap');
    const filterHeight = await planner.locator('.planner-filter-row').evaluate(node => node.getBoundingClientRect().height);
    assert.equal(await product.getAttribute('aria-expanded'), 'false');
    assert.equal(await planner.locator('select[multiple]').count(), 0);
    assert.deepEqual((await planner.locator('.planner-header-row th').allTextContents()).slice(3, 7),
      ['Status', 'Product Family', 'Product Area', 'Current Tester']);
    const familyCells = planner.locator('#plannerRows [data-column="productFamily"]');
    assert.deepEqual((await familyCells.allTextContents()).slice(0, 6),
      [...families.slice(0, 5), 'Unspecified']);
    await family.click();
    await familyMenu.getByRole('checkbox', { name: 'Unspecified', exact: true }).check();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 1 of 84');
    assert.deepEqual(await familyCells.allTextContents(), ['Unspecified']);
    await planner.locator('#plannerClearFiltersButton').click();
    assert.equal(await family.textContent(), 'All product families');
    await planner.getByRole('button', { name: 'Select Test Cases' }).click();
    await planner.getByRole('checkbox', { name: 'Select test case 1005', exact: true }).check();
    await product.click();
    assert.equal(await product.getAttribute('aria-expanded'), 'true');
    assert.equal(await products.count(), 83);
    const labels = (await products.allTextContents()).map(s => s.trim());
    assert.deepEqual(labels, [...new Set(labels)].sort((a, b) => a.localeCompare(b)));
    assert.ok(labels.includes('Unspecified'));
    assert.equal(await search.evaluate(e => e === document.activeElement), true);
    for (const [query, name] of [['dYna', 'Dynamics'], ['EXCHAN', 'Heat Exchanger'], ['lng', 'LNG']]) {
      const prev = await page.locator('#plannerRows tr').count();
      await search.fill(query);
      assert.equal(await page.locator('#plannerRows tr').count(), prev);
      await productMenu.getByRole('checkbox', { name, exact: true }).check();
    }
    await productMenu.getByRole('button', { name: 'Done' }).click();
    assert.equal(await product.textContent(), '3 product areas selected');
    assert.equal(await product.evaluate(e => e === document.activeElement), true);
    const status = page.locator('#plannerFilterStatus');
    await status.click();
    await page.locator('#plannerFilterStatus-menu').getByRole('checkbox', { name: 'Active' }).check();
    await page.keyboard.press('Escape');
    assert.equal(await status.getAttribute('aria-expanded'), 'false');
    assert.equal(await status.evaluate(e => e === document.activeElement), true);
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 3 of 84');
    await family.click();
    const familySearch = familyMenu.getByRole('searchbox');
    await familySearch.fill('hySys');
    await familyMenu.getByRole('checkbox', { name: 'HYSYS Family', exact: true }).check();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 2 of 84');
    await familySearch.fill('transfer');
    await familyMenu.getByRole('checkbox', { name: 'Heat Transfer Family', exact: true }).check();
    await familyMenu.getByRole('button', { name: 'Done' }).click();
    assert.equal(await family.textContent(), '2 product families selected');
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 3 of 84');
    await family.click();
    await familyMenu.getByRole('button', { name: 'Clear Selection' }).click();
    await familyMenu.getByRole('button', { name: 'Done' }).click();
    await product.click();
    for (const name of ['Dynamics', 'Heat Exchanger', 'LNG']) {
      assert.equal(await productMenu.getByRole('checkbox', { name, exact: true }).isChecked(), true);
    }
    assert.equal(await planner.locator('.planner-filter-row').evaluate(node => node.getBoundingClientRect().height), filterHeight);
    assert.ok(await productMenu.evaluate(menu => {
      const rect = menu.getBoundingClientRect();
      return menu.parentElement === document.body && rect.top >= 0 && rect.bottom <= innerHeight;
    }));
    await search.fill('lng');
    await productMenu.getByRole('checkbox', { name: 'Select All' }).check();
    assert.equal(await product.textContent(), 'All product areas');
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 4 of 84');
    await productMenu.getByRole('button', { name: 'Clear Selection' }).click();
    assert.equal(await productMenu.getByRole('checkbox', { name: 'LNG', exact: true }).isChecked(), false);
    await productMenu.getByRole('checkbox', { name: 'LNG', exact: true }).check();
    await search.fill('');
    await productMenu.getByRole('checkbox', { name: 'Dynamics', exact: true }).check();
    await productMenu.getByRole('checkbox', { name: 'Heat Exchanger', exact: true }).check();
    await search.fill('LNG');
    if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/planner-product-area-filter.jpg`, quality: 78, clip: { x: 42, y: 580, width: 1400, height: 440 } });
    await page.locator('#plannerFilterTitle').click();
    assert.equal(await product.getAttribute('aria-expanded'), 'false');
    const tester = page.locator('#plannerFilterTester');
    await tester.click();
    const testerMenu = page.locator('#plannerFilterTester-menu');
    await testerMenu.getByRole('searchbox').fill('ALEX@');
    await testerMenu.getByRole('checkbox', { name: 'Alex', exact: true }).check();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 2 of 84');
    await testerMenu.getByRole('searchbox').fill('blair');
    await testerMenu.getByRole('checkbox', { name: 'Blair', exact: true }).check();
    await testerMenu.getByRole('button', { name: 'Done' }).click();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 3 of 84');
    const tool = page.locator('#plannerFilterAutomationTestTool');
    await tool.click();
    const toolMenu = page.locator('#plannerFilterAutomationTestTool-menu');
    await toolMenu.getByRole('checkbox', { name: 'Silk4Net' }).check();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 1 of 84');
    await toolMenu.getByRole('checkbox', { name: 'UFT Developer' }).check();
    await toolMenu.getByRole('button', { name: 'Done' }).click();
    await status.click();
    await page.locator('#plannerFilterStatus-menu').getByRole('checkbox', { name: 'Failed' }).check();
    await page.keyboard.press('Escape');
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 4 of 84');
    await page.locator('#plannerClearFiltersButton').click();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 84 of 84');
    assert.equal(await planner.getByRole('checkbox', { name: 'Select test case 1005', exact: true }).isChecked(), true);
    assert.equal(await planner.getByRole('combobox', { name: 'Automation framework' }).inputValue(), 'uft');
    await planner.getByRole('button', { name: 'Generate Playlist' }).click();
    await planner.getByRole('button', { name: 'Open Preview' }).click();
    const playlist = await planner.locator('#playlistPreviewText').textContent();
    assert.match(playlist, /VSTS1005/);
    assert.match(playlist, /ClassSampleTest/);
    await page.keyboard.press('Escape');
    await planner.getByRole('button', { name: 'Unselect All', exact: true }).click();
    await planner.getByRole('button', { name: 'Select All', exact: true }).click();
    await awaitMatch(page, '#plannerSelectedCount', '84 selected');
    assert.equal(guardRequests(), beforePlanner);
    await product.scrollIntoViewIfNeeded();
    await table.evaluate(el => { el.scrollTop = 300; });
    await product.click();
    const beforeX = (await productMenu.boundingBox()).x;
    await table.evaluate(el => { el.scrollLeft -= 90; });
    await page.waitForFunction(x => Math.abs(document.querySelector('#plannerFilterProductArea-menu').getBoundingClientRect().x - x) > 20, beforeX);
    await page.keyboard.press('Escape');
    const resizeHandle = planner.locator('th[data-label="Product Area"] .test-resize-handle').first();
    const grip = await resizeHandle.boundingBox();
    assert.ok(grip);
    const wide = (await product.boundingBox()).width;
    await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2);
    await page.mouse.down();
    await page.mouse.move(grip.x - 100, grip.y + grip.height / 2, { steps: 6 });
    await page.mouse.up();
    assert.ok((await product.boundingBox()).width < wide);
    await product.click();
    assert.ok((await productMenu.boundingBox()).width >= 230);
    await page.keyboard.press('Escape');

    await page.locator('#regressionTrackerTab').click();
    await page.locator('#rtSuiteUrl').fill(suiteUrl);
    await page.locator('#rtLoadSuiteButton').click();
    await awaitMatch(page, '#rtCount', 'Showing 84 of 84');
    const beforeTracker = guardRequests(), beforeWrites = apiWrites();
    const outcome = stage => page.locator(`#rtFilter-${stage}`);
    const menu = stage => page.locator(`#rtFilter-${stage}-menu`);
    const matches = count => awaitMatch(page, '#rtCount', `Showing ${count} of 84`);
    const counts = await page.locator('#rtRoundCounts').textContent();
    const trackerHeight = await page.locator('#rtHeaders').evaluate(e => e.getBoundingClientRect().height);
    assert.equal(await page.locator('#rtHeaders select[multiple]').count(), 0);
    await outcome('round1').click();
    const trackerScroll = page.locator('.rt-table-wrap');
    const pinnedTop = (await outcome('round1').boundingBox()).y;
    await trackerScroll.evaluate(el => { el.scrollTop = 300; });
    await page.waitForFunction(() => document.querySelector('.rt-table-wrap').scrollTop > 0);
    assert.ok(Math.abs((await outcome('round1').boundingBox()).y - pinnedTop) < 2);
    await menu('round1').getByRole('checkbox', { name: 'Failed', exact: true }).check();
    await menu('round1').getByRole('checkbox', { name: 'Timeout', exact: true }).check();
    await menu('round1').getByRole('button', { name: 'Done' }).click();
    await outcome('round2').click();
    await menu('round2').getByRole('checkbox', { name: 'Passed', exact: true }).check();
    await matches(2);
    assert.equal(await page.locator('#rtHeaders').evaluate(e => e.getBoundingClientRect().height), trackerHeight);
    assert.equal(await page.locator('#rtRoundCounts').textContent(), counts);
    if (screenshotDir) await page.screenshot({ path: `${screenshotDir}/tracker-outcome-filters.jpg`, quality: 78, clip: { x: 42, y: 620, width: 1400, height: 420 } });
    await page.keyboard.press('Escape');
    const trackerTester = page.locator('#rtFilter-tester');
    await trackerTester.click();
    const assigned = page.locator('#rtFilter-tester-menu');
    await assigned.getByRole('searchbox').fill('alex@');
    await assigned.getByRole('checkbox', { name: 'Alex', exact: true }).check();
    await matches(1);
    await assigned.getByRole('searchbox').fill('blair@');
    await assigned.getByRole('checkbox', { name: 'Blair', exact: true }).check();
    await matches(2);
    await assigned.getByRole('button', { name: 'Done' }).click();
    assert.equal(guardRequests(), beforeTracker);
    assert.equal(apiWrites(), beforeWrites);
    await page.locator('#rtClear').click();
    await matches(84);
    await outcome('round3').click();
    await menu('round3').getByRole('checkbox', { name: 'Blocked', exact: true }).check();
    await matches(1);
    await page.locator('#rtRound3').uncheck();
    await matches(84);
    await page.locator('#rtRound3').check();
    await matches(1);
    await page.locator('#rtClear').click();
    for (const stage of ['single', 'manual']) {
      await outcome(stage).click();
      await menu(stage).getByRole('checkbox', { name: 'Passed', exact: true }).check();
      await matches(0);
      await menu(stage).getByRole('checkbox', { name: 'Not Executed', exact: true }).check();
      await matches(84);
      await menu(stage).getByRole('button', { name: 'Clear Selection' }).click();
      await menu(stage).getByRole('button', { name: 'Done' }).click();
    }
    await outcome('round1').click();
    await menu('round1').getByRole('checkbox', { name: 'Other outcomes', exact: true }).check();
    await matches(1);
    await menu('round1').getByRole('button', { name: 'Done' }).click();
    const legacy = page.locator('#rtRows tr:first-child td[data-key="round1"] select');
    assert.equal(await legacy.locator('option:checked').textContent(), 'Aborted');
    assert.equal(await legacy.evaluate(s => s.multiple), false);
    assert.deepEqual(await legacy.locator('option:not([hidden]):not([disabled])').allTextContents(),
      ['Not Executed', 'Passed', 'Failed', 'Timeout', 'Blocked']);
    const payload = key => cycle.records['1005:2005:7'][key];
    assert.equal(payload('snapshots').round1.outcome, 'Aborted');
    await legacy.selectOption('Blocked');
    await matches(84);
    assert.equal(payload('overrides').round1, 'Blocked');
    assert.equal(payload('snapshots').round1.outcome, 'Aborted');
    assert.equal(payload('snapshots').round2.outcome, 'Passed');
    assert.deepEqual(errors, []);
  });

test('Planner generates and downloads Silk4Net XML from the selected work items',
  { skip: !browserEnabled && 'Enable real-browser tests with RUN_BROWSER_TESTS=1' }, async t => {
    const { chromium } = require('playwright');
    const server = await serveFrontend();
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
    page.setDefaultTimeout(6000);
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    const calls = [];
    const ids = [32055, 32054, 32056, 32057, 32055];
    const scriptFields = [
      { 'Custom.AutomationScriptName': ' VSTS32055 ' },
      { 'Custom.ScriptName': 'VSTS32054' },
      { 'Microsoft.VSTS.TCM.AutomatedTestName': 'VSTS32056' },
      { 'Custom.AutomationScriptName': '', 'Microsoft.VSTS.TCM.AutomatedTestName': 'VSTS32057' },
    ];
    const testPoints = ids.map((testCaseId, i) => ({
      testCaseId, testPointId: 5000 + i, title: `Case ${testCaseId}`, outcome: 'Passed',
      configuration: `Config ${i}`, tester: '',
    }));
    await page.route('**/api/**', async route => {
      const routePath = new URL(route.request().url()).pathname;
      calls.push(routePath);
      const payloads = {
        '/api/setup/status': { adoConnected: true, sessionGeneration: 7 },
        '/api/test-plans/read-suite': { planId: 2, suiteId: 3, suiteName: 'Silk4Net Suite', sessionGeneration: 7, testPoints },
        '/api/work-items/read': { workItems: scriptFields.map((fields, i) => ({
          id: ids[i], fields: { 'System.Title': `Case ${ids[i]}`, ...fields },
        })) },
      };
      await route.fulfill({ json: payloads[routePath] || { status: 'ok' } });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.getByRole('tab', { name: 'Test Results', exact: true }).click();
    await page.locator('#testResultsPlannerTab').click();
    await page.locator('#plannerTestPlanUrl').fill(suiteUrl);
    await page.locator('#plannerLoadSuiteButton').click();
    const planner = page.locator('#testResultsPlannerPanel');
    const framework = planner.getByRole('combobox', { name: 'Automation framework' });
    const generate = planner.getByRole('button', { name: 'Generate Playlist', exact: true });
    const preview = planner.getByRole('button', { name: 'Open Preview' });
    const acknowledge = planner.getByRole('checkbox', { name: /Exclude the listed test cases/ });
    const selectCase = id => planner.getByRole('checkbox', { name: `Select test case ${id}`, exact: true });
    const filter = planner.locator('#plannerFilterTitle');
    await framework.waitFor();
    assert.equal(await framework.inputValue(), 'uft');
    assert.equal(await generate.isDisabled(), true);
    await planner.getByRole('button', { name: 'Select Test Cases' }).click();

    // All-invalid selections cannot expose a preview.
    await framework.selectOption('silk4net');
    await selectCase(32057).check();
    await generate.click();
    assert.match(await planner.locator('#silk4netPlaylistWarning').textContent(), /None of the selected test cases/);
    assert.match(await planner.locator('#silk4netPlaylistExclusions').textContent(), /32057: Automation Script Name is missing/);
    assert.equal(await acknowledge.isVisible(), false);
    assert.equal(await preview.isVisible(), false);

    // A filter hides some selected rows. Their selection survives switching frameworks.
    await selectCase(32055).first().check();
    await selectCase(32054).check();
    await selectCase(32056).check();
    await filter.fill('Case 32055');
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 1 of 4 test cases (2 of 5 test points)');
    await framework.selectOption('uft');
    await generate.click();
    await preview.click();
    const uftXml = await planner.locator('#playlistPreviewText').textContent();
    assert.match(uftXml, /Project" Value="AspenHYSYS"/);
    assert.match(uftXml, /TestCases\.ProductTestCase\.VSTS32057/);
    await page.keyboard.press('Escape');
    await framework.selectOption('silk4net');
    assert.equal(await filter.inputValue(), 'Case 32055');
    assert.equal(await selectCase(32055).first().isChecked(), true);
    await awaitMatch(page, '#plannerSelectedCount', '4 selected');

    // Mixed selections require acknowledgment, which expires on selection changes.
    await generate.click();
    await generate.click();
    assert.equal(await preview.isVisible(), false);
    await acknowledge.check();
    await selectCase(32055).last().check();
    await generate.click();
    assert.equal(await acknowledge.isChecked(), false);
    assert.equal(await preview.isVisible(), false);
    await filter.clear();
    if (process.env.SILK4NET_SCREENSHOT) await planner.screenshot({ path: process.env.SILK4NET_SCREENSHOT });
    await acknowledge.check();
    await generate.click();
    await preview.click();
    await planner.getByRole('heading', { name: 'Silk4Net Playlist Preview' }).waitFor();

    const xml = await planner.locator('#playlistPreviewText').textContent();
    const downloadEvent = page.waitForEvent('download');
    await planner.getByRole('button', { name: 'Export Playlist' }).click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(), 'Silk4Net_Playlist.playlist');
    const downloaded = await fs.readFile(await download.path());
    assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(downloaded), xml);
    const reference = await fs.readFile(path.join(__dirname, 'fixtures/Silk4NetPlayListSample.playlist'), 'utf8');
    const [actual, expected] = await page.evaluate(([actual, expected]) => {
      const tree = element => [element.tagName, Object.fromEntries([...element.attributes].map(a => [a.name, a.value])),
        [...element.children].map(tree)];
      const parser = new DOMParser();
      return [actual, expected].map(text => tree(parser.parseFromString(text, 'application/xml').documentElement));
    }, [xml, reference]);
    assert.deepEqual(actual, expected);
    assert.equal(calls.filter(prefix => prefix === '/api/test-plans/read-suite').length, 1);
    assert.equal(calls.filter(prefix => prefix === '/api/work-items/read').length, 1);
    assert.equal(calls.filter(prefix => prefix.startsWith('/api/test-plans/') && !prefix.endsWith('/read-suite')).length, 0);
  });

test('Silk4Net generation handles selections of 1, 10, 100, 500 and 1,000 cases',
  { skip: !browserEnabled && 'Enable real-browser tests with RUN_BROWSER_TESTS=1' }, async t => {
    const { chromium } = require('playwright');
    const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage();
    await page.addScriptTag({ path: path.join(__dirname, '../frontend/silk4net-playlist.js') });
    for (const count of [1, 10, 100, 500, 1000]) {
      const result = await page.evaluate(count => {
        const rows = Array.from({ length: count }, (_, i) => ({
          testCaseId: i + 1, automationScriptName: `VSTS${i + 1}`,
        }));
        const start = performance.now();
        const { methods } = window.Silk4NetPlaylist.validateSelection([...rows, rows[0]]);
        const { xml, total } = window.Silk4NetPlaylist.buildPlaylist(methods);
        const ms = performance.now() - start;
        const document = new DOMParser().parseFromString(xml, 'application/xml');
        const names = [...document.querySelectorAll('Property[Name="TestWithNormalizedFullyQualifiedName"]')]
          .map(test => test.getAttribute('Value'));
        return { ms, total, names };
      }, count);
      assert.equal(result.total, count);
      assert.deepEqual(result.names, Array.from({ length: count }, (_, i) =>
        `AHProject.TestCases.ProductTestCase.VSTS${i + 1}`));
      t.diagnostic(`${count} case(s): ${result.ms.toFixed(1)} ms for validation and generation`);
    }
  });

test('AI receives the live table counts and refreshes context across selection, paging and suite changes',
  { skip: !browserEnabled && 'Enable real-browser tests with RUN_BROWSER_TESTS=1' }, async t => {
    const { chromium } = require('playwright');
    const server = await serveFrontend();
    t.after(() => server.close());
    const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_PATH });
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1500, height: 1050 } });
    page.setDefaultTimeout(6000);
    const prompts = [];
    let completeLoad;
    await page.route('**/api/**', async route => {
      const request = route.request(), path = new URL(request.url()).pathname;
      let json = { status: 'ok' };
      if (path === '/api/setup/status') json = { adoConnected: true, sessionGeneration: 7 };
      if (path === '/api/chat/status') json = { connected: true };
      if (path === '/api/chat') {
        prompts.push(request.postDataJSON());
        json = { answer: `Mock reply ${prompts.length}`, contextIds: [] };
      }
      if (path === '/api/test-plans/read-suite') {
        const id = Number(new URL(request.postDataJSON().url).searchParams.get('suiteId'));
        if (id !== 3) await new Promise(resolve => { completeLoad = resolve; });
        json = { planId: 2, planName: 'Release Plan', suiteId: id, suiteName: `Suite ${id}`,
          sessionGeneration: 7, testPoints: id === 3 ? points : [] };
      }
      if (path === '/api/work-items/read') json = { workItems };
      if (path === '/api/result-tracker/load-suite') json = { planId: 2, suiteId: 3, suiteName: 'Suite 3',
        sessionGeneration: 7, contexts: [cycle] };
      if (path === '/api/result-tracker/contexts/one/data') json = {
        context: cycle, rows, warnings: [], sessionGeneration: 7, baseUrl: 'https://dev.azure.com/example/project',
      };
      await route.fulfill({ json });
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/`);
    await page.locator('#main-tab-1').click();
    await page.locator('#testResultsPlannerTab').click();
    await page.locator('#chatToggle').click();
    const ask = async message => {
      const turn = prompts.length + 1;
      await page.locator('#chatInput').fill(message);
      await page.locator('#chatSend').click();
      await page.locator('#chatMessages').getByText(`Mock reply ${turn}`, { exact: true }).waitFor();
      return prompts.at(-1);
    };
    const first = await ask('How many cases are there?');
    assert.equal(first.pageContext.dataState, 'unloaded');
    assert.equal(first.pageContext.statistics, undefined);

    await page.locator('#plannerTestPlanUrl').fill(suiteUrl);
    await page.locator('#plannerLoadSuiteButton').click();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 84 of 84');
    await page.locator('#plannerSelectModeButton').click();
    await page.locator('#plannerRows input').first().check();
    await page.locator('#plannerFilterTitle').fill('Dynamics');
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 2 of 84 test cases');
    assert.equal(await page.locator('#plannerFilterStatusText').isVisible(), true);
    const selected = await ask('Count the selected and filtered cases.');
    assert.equal(selected.pageContext.statistics.selectedTestCases, 1);
    assert.equal(selected.pageContext.statistics.filteredTestCases, 2);
    assert.equal(selected.pageContext.filters.title.text, 'Dynamics');
    if (screenshotDir) {
      await page.screenshot({ path: `${screenshotDir}/planner-page-context.jpg`, quality: 82 });
    }
    await page.locator('#plannerUnselectAllButton').click();
    const cleared = await ask('How many are selected now?');
    assert.equal(cleared.pageContext.statistics.selectedTestCases, 0);
    assert.equal(cleared.pageContext.statistics.filteredTestCases, 2);
    assert.equal(cleared.history.length, 2);
    await page.locator('#plannerClearFiltersButton').click();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 84 of 84 test cases');

    await page.locator('#plannerTestPlanUrl').fill(suiteUrl.replace('suiteId=3', 'suiteId=4'));
    await page.locator('#plannerLoadSuiteButton').click();
    const loading = await ask('Any results in the next suite?');
    assert.equal(loading.pageContext.dataState, 'loading');
    assert.equal(loading.pageContext.statistics, undefined);
    assert.deepEqual(loading.history, []);
    completeLoad();
    await awaitMatch(page, '#plannerFilterStatusText', 'Showing 0 of 0 test cases');
    const empty = await ask('How many cases in the new suite?');
    assert.equal(empty.pageContext.testSuite.id, 4);
    assert.equal(empty.pageContext.statistics.totalTestCases, 0);

    await page.locator('#regressionTrackerTab').click();
    await page.locator('#rtSuiteUrl').fill(suiteUrl);
    await page.locator('#rtLoadSuiteButton').click();
    await awaitMatch(page, '#rtCount', 'Showing 84 of 84 test cases');
    await page.locator('#rtFilter-title').fill('Utility Area');
    await awaitMatch(page, '#rtCount', 'Showing 78 of 84 test cases');
    assert.equal(await page.locator('#rtCount').isVisible(), true);
    await page.locator('#rtSize').selectOption('10');
    await page.locator('#rtNext').click();
    const tracker = await ask('What is showing on this page?');
    assert.equal(tracker.pageContext.currentPage.tab, 'Result Tracker');
    assert.equal(tracker.pageContext.statistics.filteredTestCases, 78);
    assert.equal(tracker.pageContext.statistics.visibleTestCases, 10);
    assert.equal(tracker.pageContext.pagination.currentPage, 2);
    assert.deepEqual(tracker.history, []);
    if (screenshotDir) {
      await page.locator('#rtCount').scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${screenshotDir}/tracker-page-context.jpg`, quality: 82 });
    }
  });
