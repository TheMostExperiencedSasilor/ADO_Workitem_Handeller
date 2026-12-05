// Run with: node --test tests/test_test_plan_frontend.cjs
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function loadApp() {
  const nodes = new Map();
  const element = () => ({
    style: {}, setAttribute() {}, getBoundingClientRect() { return {height: 50}; },
    value: '', textContent: '', children: [], listeners: {}, disabled: false,
    classList: { add() {}, remove() {}, toggle() {} },
    addEventListener(type, fn) { this.listeners[type] = fn; },
    appendChild(child) { this.children.push(child); },
    replaceChildren(...children) { this.children = children; },
  });
  const context = vm.createContext({
    document: {
      querySelector(selector) { if (!nodes.has(selector)) nodes.set(selector, element()); return nodes.get(selector); },
      querySelectorAll() { return []; }, createElement: element, createDocumentFragment: element,
    },
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    window: { setInterval() {}, addEventListener() {} },
    navigator: { clipboard: { writeText: async (text) => { context.copied = text; } } },
  });
  vm.runInContext(fs.readFileSync('frontend/clipboard.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('frontend/app.js', 'utf8'), context);
  vm.runInContext(fs.readFileSync('frontend/test-results-context.js', 'utf8'), context);
  return { context, nodes };
}

test('Markdown escapes pipes, backslashes, newlines and HTML; missing Order stays blank', () => {
  const { context } = loadApp();
  context.points = [{ testCaseId: 1, title: 'A\\|B\n<script>', outcome: 'Failed', order: null }];
  const markdown = vm.runInContext('testPointsMarkdown(points)', context);
  assert.equal(markdown, '| Test Case ID | Title | Outcome | Tester | Order |\n|---:|---|---|---|---:|\n| 1 | A\\\\\\|B &lt;script&gt; | Failed |  |  |');
});

test('load, safe rendering, both clipboard buttons, empty suite and failed reload', async () => {
  const { context, nodes } = loadApp();
  const data = { planId: 83602, planName: 'Release Plan', suiteId: 106867, suiteName: 'Regression', summary: { total: 2, passed: 1, failed: 1, other: 0 },
    testPoints: [{ testCaseId: 2, title: '<img onerror=alert(1)>', outcome: 'Failed', order: 21 },
      { testCaseId: 1, title: 'Passed case', outcome: 'Passed', order: 23 }] };
  nodes.get('#testPlanUrl') || context.document.querySelector('#testPlanUrl');
  nodes.get('#testPlanUrl').value = 'https://dev.azure.com/org/project/_testPlans/execute?suiteId=106867&planId=83602';
  nodes.get('#testPlanUrl').listeners.input();
  context.fetch = async (path, options) => {
    assert.equal(path, '/api/test-plans/read-suite');
    assert.deepEqual(Object.keys(JSON.parse(options.body)), ['url']);
    assert.equal(nodes.get('#loadTestSuiteButton').disabled, true);
    return { ok: true, json: async () => data };
  };
  const submit = () => nodes.get('#testSuiteForm').listeners.submit({ preventDefault() {} });
  await submit();
  assert.equal(nodes.get('#testResultsContext').textContent,
    'Test Plan: Release Plan (83602) · Test Suite: Regression (106867)');
  assert.equal(nodes.get('#copyFailedTestsButton').disabled, false);
  const cells = nodes.get('#testSuiteRows').children[0].children[0].children;
  assert.equal(cells[1].textContent, '<img onerror=alert(1)>');
  assert.equal(cells[1].children.length, 0);
  assert.equal(cells[2].children[0].className, 'test-outcome failed');
  await nodes.get('#copyFailedTestsButton').listeners.click();
  assert.match(context.copied, /Failed/);
  assert.doesNotMatch(context.copied, /Passed case/);
  await nodes.get('#copyTestSuiteButton').listeners.click();
  assert.match(context.copied, /Passed case/);
  data.testPoints = []; data.summary = { total: 0, passed: 0, failed: 0, other: 0 };
  await submit();
  assert.equal(nodes.get('#copyTestSuiteButton').disabled, true);
  assert.equal(nodes.get('#copyFailedTestsButton').disabled, true);
  context.fetch = async () => ({ ok: false, status: 504, json: async () => ({ error: 'API timeout' }) });
  await submit();
  assert.equal(nodes.get('#testSuiteResults').hidden, true);
  assert.equal(nodes.get('#testSuiteStatus').textContent, 'API timeout');
  assert.equal(nodes.get('#loadTestSuiteButton').disabled, false);
});

test('all result URLs sync in either direction, including sub-pages initialized later', () => {
  const { context, nodes } = loadApp();
  const shared = context.window.TestResultsContext;
  const summary = nodes.get('#testPlanUrl');
  const charts = nodes.get('#testChartsUrl');
  summary.value = 'https://dev.azure.com/org/project/_testPlans/execute?planId=1&suiteId=2';
  summary.listeners.input();
  const planner = context.document.createElement('input');
  const tracker = context.document.createElement('input');
  shared.registerUrl(planner);
  shared.registerUrl(tracker);
  const inputs = [summary, planner, tracker, charts];
  for (const [index, input] of inputs.entries()) {
    assert.equal(input.value, summary.value);
    input.value = `https://dev.azure.com/org/project/_testPlans/execute?planId=1&suiteId=${index + 3}`;
    input.listeners.input();
    assert.ok(inputs.every((node) => node.value === input.value));
  }
  charts.value = '';
  charts.listeners.change();
  assert.ok(inputs.every((node) => node.value === ''));
});

test('suite names clear on URL changes and ignore late responses for another URL', () => {
  const { context, nodes } = loadApp();
  const shared = context.window.TestResultsContext;
  const input = nodes.get('#testPlanUrl');
  const suite = { planId: 1, planName: '<Plan>', suiteId: 2, suiteName: 'Suite & QA' };
  input.value = 'first URL';
  input.listeners.input();
  shared.update(suite, input.value);
  assert.equal(nodes.get('#testResultsContext').textContent,
    'Test Plan: <Plan> (1) · Test Suite: Suite & QA (2)');
  input.value = 'another URL';
  input.listeners.input();
  const cleared = nodes.get('#testResultsContext').textContent;
  assert.match(cleared, /Load a suite/);
  shared.update(suite, 'first URL');
  assert.equal(nodes.get('#testResultsContext').textContent, cleared);
});


test('combined filters are case-insensitive and keep API order', () => {
  const { context } = loadApp();
  context.points = [
    {testCaseId: 12, title: 'Compressor A', outcome: 'Failed', tester: 'Jane'},
    {testCaseId: 123, title: 'Compressor B', outcome: 'Passed', tester: 'Jane'},
    {testCaseId: 124, title: 'Compressor C', outcome: 'Failed', tester: 'Alex'},
  ];
  const rows = vm.runInContext("filterTestPoints(points, {id: '12', title: ' COMPRESSOR ', result: 'Failed', tester: 'jAnE'})", context);
  assert.deepEqual(Array.from(rows, row => row.testCaseId), [12]);
  assert.equal(vm.runInContext("filterTestPoints(points, {id: '', title: '', result: '', tester: 'Nobody'}).length", context), 0);
});

test('resize handles support pointer dragging, minimum size and keyboard', () => {
  const { context } = loadApp();
  for (const axis of ['column', 'row']) {
    let size = 100;
    const handle = context.makeResizeHandle(axis, 'Resize', () => size, next => { size = next; }, 40);
    handle.setPointerCapture = () => {};
    handle.removeEventListener = type => { delete handle.listeners[type]; };
    handle.listeners.pointerdown({ button: 0, pointerId: 1, clientX: 10, clientY: 10, preventDefault() {} });
    handle.listeners.pointermove({clientX: 60, clientY: 60});
    assert.equal(size, 150);
    handle.listeners.pointermove({clientX: -300, clientY: -300});
    assert.equal(size, 40);
    handle.listeners.pointerup();
    assert.equal(handle.listeners.pointermove, undefined);
    handle.listeners.keydown({key: axis === 'column' ? 'ArrowRight' : 'ArrowDown', preventDefault() {}});
    assert.equal(size, 50);
  }
});


test('copy buttons respect filters and escape Tester in Markdown', async () => {
  const { context, nodes } = loadApp();
  context.fixture = {planId: 1, suiteId: 2, summary: {total: 2, passed: 0, failed: 2, other: 0}, testPoints: [
    {testCaseId: 10, title: 'Visible', outcome: 'Failed', tester: 'Jane | QA', order: 1},
    {testCaseId: 20, title: 'Hidden', outcome: 'Failed', tester: 'Alex', order: 2},
  ]};
  vm.runInContext('testSuitePoints = fixture.testPoints; renderTestSuite(fixture)', context);
  nodes.get('#testFilterTester').value = 'jane';
  nodes.get('#testFilterTester').listeners.input();
  await nodes.get('#copyFailedTestsButton').listeners.click();
  assert.match(context.copied, /Visible/);
  assert.doesNotMatch(context.copied, /Hidden/);
  assert.ok(context.copied.includes('Jane \\| QA'));
  nodes.get('#testFilterTester').value = 'Nobody';
  nodes.get('#testFilterTester').listeners.input();
  assert.equal(nodes.get('#copyTestSuiteButton').disabled, true);
  assert.equal(nodes.get('#copyFailedTestsButton').disabled, true);
  nodes.get('#clearTestFilters').listeners.click();
  assert.equal(nodes.get('#copyTestSuiteButton').disabled, false);
});
