const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { performance } = require('node:perf_hooks');

const GUID = '62a9f1bd-6a09-6642-93a0-01d15fd46498';

async function loadPlanner() {
  const nodes = new Map();
  const windowListeners = new Map();
  let renderCount = 0;
  const element = (tag = 'div') => ({
    tagName: tag.toUpperCase(), value: '', style: {}, dataset: {}, children: [],
    disabled: false, hidden: false, textContent: '', listeners: {},
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    setAttribute() {}, removeAttribute(name) { delete this[name]; },
    querySelector(selector) { return get(selector); },
    querySelectorAll(selector) {
      return this.children.filter((child) => selector === 'span' ? child.tagName === 'SPAN'
        : selector === 'tr' ? child.tagName === 'TR' : false);
    },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    appendChild(child) { this.children.push(child); this.observer?.(); },
    append(...children) { this.children.push(...children); this.observer?.(); },
    before() {}, insertAdjacentElement() {}, closest() { return null; },
    replaceChildren(...children) {
      this.children = children.flatMap((child) => child.tagName === 'FRAGMENT' ? child.children : [child]);
      if (this === get('#plannerRows')) renderCount += 1;
      this.observer?.();
    },
    getBoundingClientRect() { return { height: 50 }; },
    showModal() { this.open = true; }, close() { this.open = false; },
  });
  const get = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, element());
    return nodes.get(selector);
  };
  const points = [0, 1].map((index) => ({
    testPointId: 9000 + index, testCaseId: 24155, title: 'Sample',
    configurationId: index + 1, configuration: `Config ${index + 1}`,
    tester: '', testerId: null, testerKnown: true, outcome: 'Passed', order: index,
  }));
  const suite = { planId: 218969, planName: 'Release Plan', suiteId: 218977, suiteName: 'Samples', sessionGeneration: 7,
    testPoints: points, summary: { total: 2, passed: 2, failed: 0, other: 0 } };
  const calls = [];
  let assignmentResponse;
  let resolveAssignment;
  const context = vm.createContext({
    AbortController, performance, console: { info() {} }, setTimeout() {}, requestAnimationFrame(callback) { callback(); },
    window: {
      setInterval() {},
      addEventListener(name, callback) {
        const listeners = windowListeners.get(name) || [];
        listeners.push(callback);
        windowListeners.set(name, listeners);
      },
      dispatchEvent(event) {
        for (const listener of windowListeners.get(event.type) || []) listener(event);
      },
    }, navigator: {},
    CustomEvent: class {
      constructor(type, options = {}) { this.type = type; this.detail = options.detail; }
    },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(node) { node.observer = this.callback; }
    },
    document: {
      querySelector: get, querySelectorAll() { return []; }, addEventListener() {},
      createElement: element, createDocumentFragment() { return element('fragment'); },
      createTextNode(text) { return { textContent: text }; },
    },
    fetch: async (path, options = {}) => {
      if (path === '/api/test-plans/assign-tester') {
        calls.push(JSON.parse(options.body));
        return new Promise((resolve) => { resolveAssignment = () => resolve({ ok: true, json: async () => assignmentResponse }); });
      }
      const data = path === '/api/setup/status' ? { adoConnected: true, sessionGeneration: 7 }
        : path === '/api/test-plans/verify-tester' ? {
          identity: { id: GUID, displayName: 'Intended tester', email: 'tester@example.test' }, sessionGeneration: 7,
        } : path === '/api/test-plans/read-suite' ? structuredClone(suite)
          : path === '/api/work-items/read' ? { workItems: [] } : { status: 'ok' };
      return { ok: true, json: async () => data };
    },
  });
  get('#plannerColumns').children = Array.from({ length: 8 }, () => element('col'));
  for (const file of ['ai-page-context.js', 'multi-select-filter.js', 'app.js', 'test-results-context.js', 'test-planner.js', 'test-result-charts.js', 'test-results-summary.js']) {
    vm.runInContext(fs.readFileSync(`frontend/${file}`, 'utf8'), context);
  }
  await new Promise((resolve) => setImmediate(resolve));
  get('#testPlanUrl').value = 'https://dev.azure.com/org/project/_testPlans/execute?planId=218969&suiteId=218977';
  get('#testPlanUrl').listeners.input();
  const submit = (selector) => get(selector).listeners.submit({ preventDefault() {} });
  await submit('#testSuiteForm');
  await submit('#plannerSuiteForm');
  get('#testChartsUrl').value = 'https://dev.azure.com/org/project/_testPlans/execute?planId=218969&suiteId=218977';
  await submit('#testChartsForm');
  get('#plannerSelectModeButton').listeners.click();
  get('#plannerSelectAllButton').listeners.click();
  get('#plannerAssignTesterButton').listeners.click();
  get('#assignTesterEmail').value = 'tester@example.test';
  get('#assignTesterEmail').listeners.input();
  await get('#assignTesterVerifyButton').listeners.click();
  return { context, get, calls, suite,
    renders: () => renderCount,
    complete(data) { assignmentResponse = { ...suite, ...data }; resolveAssignment(); },
  };
}

test('loading Planner retains the shared URL and displays plan and suite names', async () => {
  const app = await loadPlanner();
  assert.equal(app.get('#plannerTestPlanUrl').value, app.get('#testPlanUrl').value);
  assert.equal(app.get('#testChartsUrl').value, app.get('#testPlanUrl').value);
  assert.equal(app.get('#testResultsContext').textContent,
    'Test Plan: Release Plan (218969) · Test Suite: Samples (218977)');
});

test('changing the shared URL requires a suite reload before assigning the selected points', async () => {
  const app = await loadPlanner();
  const urlInput = app.get('#testPlanUrl');
  urlInput.value = urlInput.value.replace('suiteId=218977', 'suiteId=218978');
  urlInput.listeners.input();

  await app.get('#assignTesterConfirmButton').listeners.click();

  assert.equal(app.calls.length, 0);
  assert.match(app.get('#assignTesterResult').textContent, /load the changed Test Plan URL/);
});

test('contradictory fresh GET keeps Summary, Planner and Charts Unassigned; one refresh and no double submit', async () => {
  const app = await loadPlanner();
  app.get('#plannerFilterId').value = '24155';
  const before = app.renders();
  const pending = app.get('#assignTesterConfirmButton').listeners.click();
  await app.get('#assignTesterConfirmButton').listeners.click();
  assert.equal(app.calls.length, 1);
  assert.equal(app.get('#assignTesterCloseButton').disabled, true);
  assert.match(app.get('#assignTesterProgressText').textContent, /verifying/);
  assert.equal(app.get('#assignTesterProgress').value, undefined);
  app.complete({ assigned: [], alreadyAssigned: [], failed: [{ testPointId: 9000 }, { testPointId: 9001 }],
    unverified: [], counts: { targeted: 2, assigned: 0, alreadyAssigned: 0, failed: 2, unverified: 0 },
    message: 'Assignment verification failed.' });
  await pending;
  assert.equal(app.renders() - before, 1);
  assert.equal(app.get('#plannerFilterId').value, '24155');
  assert.equal(app.get('#plannerRows').children[0].children[6].textContent, 'Unassigned');
  assert.equal(app.get('#testSuiteRows').children[0].children[3].textContent, 'Unassigned');
  assert.equal(app.get('#testerChart').children[1].children[0].textContent, 'Unassigned');
  assert.equal(app.get('#summaryAttention').children[2].children[0].textContent, '2');
  assert.match(app.get('#assignTesterResult').textContent, /Failed: 2/);
  assert.equal(app.get('#assignTesterCloseButton').disabled, false);
});

test('Summary tester totals use all server-confirmed points, not filtered table rows', async () => {
  const app = await loadPlanner();
  app.get('#testFilterTester').value = 'No such tester';
  app.get('#testFilterTester').listeners.input();
  assert.equal(app.get('#testSuiteRows').children.length, 0);
  assert.equal(app.get('#summaryAttention').children[2].children[0].textContent, '2');
  const pending = app.get('#assignTesterConfirmButton').listeners.click();
  app.complete({
    testPoints: [{ ...app.suite.testPoints[0], tester: 'Actual server name', testerId: GUID }, app.suite.testPoints[1]],
    assigned: [{ testPointId: 9000 }], alreadyAssigned: [], failed: [{ testPointId: 9001 }], unverified: [],
    counts: { targeted: 2, assigned: 1, alreadyAssigned: 0, failed: 1, unverified: 0 },
  });
  await pending;
  assert.equal(app.get('#testFilterTester').value, 'No such tester');
  assert.equal(app.get('#summaryAttention').children[2].children[0].textContent, '1');
  assert.equal(app.get('#summaryTesterOverview').children.length, 2);
});

test('server-confirmed names, not intended names, update both views; retry targets only unresolved points', async () => {
  const app = await loadPlanner();
  const pending = app.get('#assignTesterConfirmButton').listeners.click();
  app.complete({
    testPoints: [{ ...app.suite.testPoints[0], tester: 'Actual server name', testerId: GUID }, app.suite.testPoints[1]],
    assigned: [{ testPointId: 9000 }], alreadyAssigned: [], failed: [{ testPointId: 9001 }], unverified: [],
    counts: { targeted: 2, assigned: 1, alreadyAssigned: 0, failed: 1, unverified: 0 },
  });
  await pending;
  assert.equal(app.get('#plannerRows').children[0].children[6].textContent, 'Actual server name');
  assert.equal(app.get('#testSuiteRows').children[0].children[3].textContent, 'Actual server name');
  assert.equal(app.get('#assignTesterRetryButton').hidden, false);
  const retry = app.get('#assignTesterRetryButton').listeners.click();
  assert.equal(app.calls.length, 2);
  assert.deepEqual(app.calls[1].targets.map((point) => point.testPointId), [9001]);
  app.complete({ assigned: [{ testPointId: 9001 }], alreadyAssigned: [], failed: [], unverified: [],
    counts: { targeted: 1, assigned: 1, alreadyAssigned: 0, failed: 0, unverified: 0 } });
  await retry;
});

test('missing verification data is unknown, not an optimistic assignment', async () => {
  const app = await loadPlanner();
  const pending = app.get('#assignTesterConfirmButton').listeners.click();
  app.complete({ testPoints: [], assigned: [], alreadyAssigned: [], failed: [],
    unverified: [{ testPointId: 9000 }, { testPointId: 9001 }],
    counts: { targeted: 2, assigned: 0, alreadyAssigned: 0, failed: 0, unverified: 2 } });
  await pending;
  assert.equal(app.get('#plannerRows').children[0].children[6].textContent, 'Unknown / unverified');
  assert.equal(app.get('#testSuiteRows').children[0].children[3].textContent, 'Unknown / unverified');
  assert.match(app.get('#assignTesterResult').textContent, /Unverified: 2/);
});

test('incomplete execution details never reset the existing outcome or configuration', async () => {
  const app = await loadPlanner();
  const pending = app.get('#assignTesterConfirmButton').listeners.click();
  app.complete({
    testPoints: app.suite.testPoints.map((point) => ({
      ...point, tester: 'Actual name', testerId: GUID, outcome: 'Unspecified',
      outcomeKnown: false, configurationId: null, configurationKnown: false,
    })),
    assigned: [{ testPointId: 9000 }, { testPointId: 9001 }], alreadyAssigned: [], failed: [], unverified: [],
    counts: { targeted: 2, assigned: 2, alreadyAssigned: 0, failed: 0, unverified: 0 },
  });

  await pending;
  const suite = app.context.window.TestSuiteState.get(app.context.window.TestPlannerSuiteContext());
  assert.equal(suite.testPoints[0].outcome, 'Passed');
  assert.equal(suite.testPoints[0].configurationId, 1);
  assert.equal(app.get('#plannerRows').children[0].children[3].children[0].textContent, 'Passed');
});

test('changing ADO context during assignment prevents stale results from updating the views', async () => {
  const app = await loadPlanner();
  const pending = app.get('#assignTesterConfirmButton').listeners.click();
  app.context.window.dispatchEvent({ type: 'ado-connection-changed', detail: { connected: false } });
  app.complete({
    testPoints: app.suite.testPoints.map((point) => ({ ...point, tester: 'Old session name', testerId: GUID })),
    assigned: [{ testPointId: 9000 }, { testPointId: 9001 }], alreadyAssigned: [], failed: [], unverified: [],
    counts: { targeted: 2, assigned: 2, alreadyAssigned: 0, failed: 0, unverified: 0 },
  });
  await pending;
  assert.equal(app.get('#plannerRows').children[0].children[6].textContent, 'Unassigned');
  assert.equal(app.get('#testSuiteRows').children[0].children[3].textContent, 'Unassigned');
  assert.equal(app.get('#plannerAssignTesterButton').disabled, true);
});
