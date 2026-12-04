const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('frontend/test-assignment-workbook.js', 'utf8');
const tabs = fs.readFileSync('frontend/main-tabs.js', 'utf8');

test('Result Tracker follows ADO -> import -> sync -> preview -> publish', () => {
  assert.match(source, /Update from ADO/);
  assert.match(source, /Sync with ADO/);
  assert.match(source, /Bring in results/);
  assert.match(source, /Ready-to-log preview/);
  assert.match(source, /Result Logging/);
});

test('only Passed preview rows are sent to publishing outputs', () => {
  assert.match(source, /row\.action === 'Passed'/);
  assert.match(source, /Create ADO Test Run/);
  assert.match(source, /Transfer to OTE/);
  assert.match(source, /Skipped and Need Analysis rows will not be included/);
});

test('legacy editable tracker workflow assets are no longer loaded', () => {
  assert.doesNotMatch(tabs, /result-tracker-workflow\.js/);
  assert.doesNotMatch(tabs, /result-tracker-logged-ado\.js/);
  assert.doesNotMatch(tabs, /ote-transfer\.js/);
});


test('Update from ADO is retryable after invalid or incomplete input', () => {
  assert.match(source, /let updateInFlight = false/);
  assert.match(source, /function refreshUpdateButton\(\)/);
  assert.match(source, /urlInput\.addEventListener\('input', handleAssignmentInputChanged\)/);
  assert.match(source, /testerInput\.addEventListener\('input', handleAssignmentInputChanged\)/);
  assert.match(source, /Input changed\. Click Update from ADO to try again\./);
  assert.match(source, /finally \{[\s\S]*updateInFlight = false;[\s\S]*refreshUpdateButton\(\)/);
});

test('CSV import accepts headerless VSTS result rows and preserves header-based imports', () => {
  const context = { window: {}, document: { querySelector: () => null } };
  vm.runInNewContext(source, context);

  const headerless = context.window.ResultStagingUtils.parseResultCsv(
    'VSTS129551,Failed,12/2/2026 6:16:10 AM\r\n' +
    'VSTS24155,Passed,12/2/2026 7:09:02 AM\r\n' +
    'VSTS24890,Timeout,12/2/2026 7:30:00 AM'
  );
  assert.deepEqual(JSON.parse(JSON.stringify(headerless)), [
    { testCaseId: '129551', result: 'Failed' },
    { testCaseId: '24155', result: 'Passed' },
  ]);

  const withHeaders = context.window.ResultStagingUtils.parseResultCsv(
    'TestCaseId,Outcome\r\nVSTS24155,Passed'
  );
  assert.deepEqual(JSON.parse(JSON.stringify(withHeaders)), [
    { testCaseId: '24155', result: 'Passed' },
  ]);
});

test('ADO sync treats unexecuted outcomes as Active without bypassing duplicate protection', async () => {
  const nodes = new Map();
  const element = () => ({
    value: '', checked: false, children: [], listeners: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    querySelector(selector) {
      if (!nodes.has(selector)) nodes.set(selector, element());
      return nodes.get(selector);
    },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    setAttribute() {}, removeAttribute() {},
    appendChild(child) { this.children.push(child); },
    replaceChildren(fragment) { this.children = fragment?.children || []; },
  });
  const trackerPanel = element();
  const points = [
    ['Unspecified', 'Active', 'Passed'],
    ['Not Executed', 'Active', 'Passed'],
    ['Not Run', 'Active', 'Passed'],
    ['not_executed', 'Active', 'Passed'],
    ['Active', 'Active', 'Passed'],
    ['Passed', 'Passed', 'Skipped'],
    ['Failed', 'Failed', 'Skipped'],
    ['Blocked', 'Blocked', 'Skipped'],
    ['Not Applicable', 'N/A', 'Skipped'],
    ['Unspecified', 'Active', 'Need Analysis'],
  ].map(([outcome, status, action], index) => ({
    testCaseId: 24155 + index, testPointId: 100 + index,
    title: `Sample ${index}`, tester: 'Tester', outcome, status, action,
  }));
  const calls = [];
  vm.runInNewContext(source, {
    window: {},
    document: {
      querySelector(selector) {
        if (selector === '.test-plan-panel') return element();
        if (selector === '#testResultsTrackerPanel') return trackerPanel;
        return null;
      },
      createElement: element, createDocumentFragment: element,
    },
    fetch: async (path, options) => {
      calls.push({ path, body: JSON.parse(options.body) });
      const data = path.endsWith('/assignment-preview')
        ? { rows: points.map((point) => ({ ...point, testPointIds: [point.testPointId] })) }
        : path.endsWith('/read-suite') ? { testPoints: points }
          : { runId: 77 };
      return { ok: true, json: async () => data };
    },
  });
  const get = (selector) => nodes.get(selector);
  get('#assignmentWorkbookUrl').value = 'https://dev.azure.com/org/project/_testPlans/execute?planId=1&suiteId=2';
  get('#assignmentWorkbookTester').value = 'Tester';
  await get('#updateAssignmentFromAdo').listeners.click();
  get('#testResultPaste').value = points.map((point) =>
    `VSTS${point.testCaseId} ${point.action === 'Need Analysis' ? 'Failed' : 'Passed'}`
  ).join('\n');
  get('#applyPastedResults').listeners.click();
  await get('#syncResultsWithAdo').listeners.click();

  const preview = get('#stagingPreviewRows').children;
  assert.equal(preview.length, points.length);
  points.forEach((point, index) => {
    assert.equal(preview[index].children[3].textContent, point.status, point.outcome);
    assert.equal(preview[index].children[4].children[0].textContent, point.action, point.outcome);
  });
  assert.equal(get('#createAdoTestRun').disabled, false);
  assert.equal(get('#transferAssignmentToOte').disabled, false);

  get('#createAdoTestRun').listeners.click();
  await get('#publishAdoTestRun').listeners.click();
  const published = calls.find((call) => call.path.endsWith('/publish-test-run')).body;
  assert.deepEqual(published.rows.map((row) => row.testCaseId),
    points.filter((point) => point.action === 'Passed').map((point) => point.testCaseId));
  assert.equal(published.allowDuplicateLogging, false);
});
