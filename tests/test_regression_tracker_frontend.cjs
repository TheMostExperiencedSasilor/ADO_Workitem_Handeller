const { test } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');
const fs = require('node:fs');
const vm = require('node:vm');
const M = require('../frontend/regression-tracker-model.js');

function dataset(count = 60) {
  return Array.from({ length: count }, (_, index) => ({
    key: `${index + 1}:1:7`, id: index + 1, title: index % 2 ? 'Beta Case' : 'ALPHA case',
    script: index % 2 ? 'VSTS_B' : '', configuration: 'Config', testPointId: 1, configurationId: 7,
    tester: index < 4 ? 'QA Tester' : '',
    testerId: index < 4 ? (index % 2 ? 'tester-a' : 'tester-b') : null,
    testerKnown: index < 5,
    executions: { round1: [{ runId: 10, resultId: index + 100, outcome: index % 2 ? 'Passed' : 'Failed' }] },
  }));
}
const context = records => ({ records: records || {}, showRound3: false, roundRuns: { round1: 10 } });
const clean = count => M.normalize(dataset(count), context());

test('local outcome override choices are limited to exportable result values', () => {
  assert.deepEqual(M.overrideOutcomes, ['Passed', 'Failed', 'Blocked', 'Timeout']);
});

test('round outcome counts include only Passed, Failed and Timeout for each round', () => {
  const counts = M.roundOutcomeCounts(clean(4));
  assert.deepEqual(counts.round1, { Passed: 2, Failed: 2, Timeout: 0 });
  assert.deepEqual(counts.round2, { Passed: 0, Failed: 0, Timeout: 0 });
});

test('explicit imported results, missing results, local overrides and ambiguous selections', () => {
  const rows = dataset(2);
  rows[0].executions.round1.push({ runId: 10, resultId: 999, outcome: 'Blocked' });
  let normalized = M.normalize(rows, context());
  assert.equal(normalized[0].round1, 'Unassigned (multiple results)');
  assert.equal(normalized[0].round2, 'Not Executed');
  assert.equal(normalized[1].sources.round1, 'ADO');
  const saved = context({ [rows[0].key]: { comments: '注释\n"quoted"', solution: 'Rerun', defects: [123],
    selections: { round1: { runId: 10, resultId: 999 } }, overrides: { round3: 'Passed', manual: 'Blocked' } } });
  normalized = M.normalize(rows, saved);
  assert.equal(normalized[0].round1, 'Blocked');
  assert.equal(normalized[0].round3, 'Passed');
  assert.equal(normalized[0].sources.manual, 'Local override');
  saved.showRound3 = true; saved.showRound3 = false;
  assert.equal(M.normalize(rows, saved)[0].round3, 'Passed');
  assert.equal(M.normalize(dataset(2), saved)[0].comments, '注释\n"quoted"');
  saved.roundRuns.round1 = 20;
  assert.equal(M.normalize(rows, saved)[0].round1, 'Not Executed');
});

test('local script names, including explicit blanks, drive filtering and sorting without changing imported data', () => {
  const rows = dataset(2);
  const saved = context({ [rows[0].key]: { scriptOverride: 'Custom_脚本' }, [rows[1].key]: { scriptOverride: '' } });
  rows[0].script = 'Original script';
  const normalized = M.normalize(rows, saved);
  assert.equal(normalized[0].script, 'Custom_脚本');
  assert.equal(normalized[0].importedScript, 'Original script');
  assert.equal(normalized[0].sources.script, 'Local override');
  assert.equal(normalized[1].script, '');
  assert.equal(rows[0].script, 'Original script');
  assert.equal(M.process(normalized, { script: { text: 'custom_' } }).length, 1);
  assert.equal(M.process(normalized, {}, { key: 'script', direction: 'asc' })[0].id, 2);
  rows[0].script = 'Refreshed ADO script';
  assert.equal(M.normalize(rows, saved)[0].script, 'Custom_脚本');
  saved.records[rows[0].key].scriptOverride = null;
  assert.equal(M.normalize(rows, saved)[0].script, 'Refreshed ADO script');
});

test('exact/partial IDs, case-insensitive title/script, multi-outcome OR and column AND', () => {
  const rows = clean();
  assert.deepEqual(M.process(rows, { id: { mode: 'exact', text: '12' } }).map(row => row.id), [12]);
  assert.equal(M.process(rows, { id: { text: '1' } }).length, 15);
  assert.equal(M.process(rows, { title: { text: 'alpha' } }).length, 30);
  assert.equal(M.process(rows, { script: { text: 'vsts_b' } }).length, 30);
  assert.equal(M.process(rows, { round1: { values: ['Passed', 'Failed'] } }).length, 60);
  assert.equal(M.process(rows, { round1: { values: [] } }).length, 0);
  assert.equal(M.process(rows, {}).length, 60);
  assert.equal(M.process(rows, { round1: { values: ['Failed'] }, title: { text: 'alpha' },
    round2: { values: ['Not Executed'] }, defects: { mode: 'unlinked' } }).length, 30);
  assert.equal(M.process(rows, { round1: { values: ['Passed'] }, title: { text: 'alpha' } }).length, 0);
});

test('comments/solutions empty, nonempty and text filters; defects linked and ID filters', () => {
  const rows = clean(3);
  rows[0].comments = 'Environment issue'; rows[0].solution = 'Retry';
  rows[0].defects = [123, 456]; rows[1].defects = [789];
  assert.equal(M.process(rows, { comments: { mode: 'empty' } }).length, 2);
  assert.equal(M.process(rows, { comments: { mode: 'notEmpty' } }).length, 1);
  assert.equal(M.process(rows, { comments: { text: 'ENVIRONMENT' }, solution: { text: 'retry' } }).length, 1);
  assert.equal(M.process(rows, { defects: { mode: 'linked' } }).length, 2);
  assert.equal(M.process(rows, { defects: { text: '456' } }).length, 1);
  assert.equal(M.process(rows, { defects: { text: '45' } }).length, 0);
  assert.equal(M.process(rows, { defects: { mode: 'unlinked' } }).length, 1);
  assert.deepEqual(M.parseDefects('123, 456;123'), [123, 456]);
  for (const text of ['abc', '0', '-1', '2147483648', '12.4']) assert.throws(() => M.parseDefects(text));
});

test('numeric, alphabetical, statuses, defect sorting; stable ties and three-state reset', () => {
  const rows = clean(12);
  assert.deepEqual(M.process(rows, {}, { key: 'id', direction: 'desc' }).map(row => row.id),
    [12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]);
  const byTitle = M.process(rows, {}, { key: 'title', direction: 'asc' });
  assert.deepEqual(byTitle.slice(0, 6).map(row => row.id), [1, 3, 5, 7, 9, 11]);
  assert.equal(M.process(rows, {}, { key: 'round1', direction: 'asc' })[0].round1, 'Passed');
  rows[0].defects = [100, 2]; rows[1].defects = [10]; rows[2].defects = [2, 3];
  assert.deepEqual(M.process(rows.slice(0, 3), {}, { key: 'defects', direction: 'asc' }).map(row => row.id), [3, 1, 2]);
  let sort = M.nextSort(null, 'id'); assert.equal(sort.direction, 'asc');
  sort = M.nextSort(sort, 'id'); assert.equal(sort.direction, 'desc');
  sort = M.nextSort(sort, 'id'); assert.equal(sort, null);
  assert.equal(M.process(rows, {}, sort)[0].id, 1);
  assert.equal(M.process(rows, {}, { key: 'script', direction: 'asc' })[0].script, '');
});

test('filter and sort precede pagination, all page sizes, clamps and empty datasets', () => {
  const rows = M.process(clean(120), { round1: { values: ['Passed'] } }, { key: 'id', direction: 'desc' });
  assert.equal(rows.length, 60); assert.equal(rows[0].id, 120);
  for (const size of [10, 20, 30, 50, 100]) {
    assert.equal(M.page(rows, 1, size).rows.length, Math.min(size, 60));
    assert.equal(M.page(rows, 999, size).current, Math.ceil(60 / size));
  }
  assert.equal(M.page(rows, 2, 20).rows[0].id, 80);
  assert.equal(M.page(rows, 0, 20).current, 1);
  assert.deepEqual(M.page([], 99, 20), { current: 1, total: 0, rows: [] });
});

function ui() {
  const nodes = new Map(), calls = [], exports = [];
  class Element {
    constructor(tag = 'div', text = '') {
      this.tag = tag; this.children = []; this._text = text; this.dataset = {}; this.value = '';
      this.style = {};
      this.attributes = {}; this.listeners = {}; this.classes = new Set(); this.open = false;
      this.classList = { toggle: (name, active) => active ? this.classes.add(name) : this.classes.delete(name) };
    }
    set id(value) { this._id = value; nodes.set(value, this); }
    get id() { return this._id; }
    set className(value) { this.classes = new Set(value.split(' ')); }
    get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
    set textContent(value) { this._text = String(value); this.children = []; }
    append(...children) {
      for (const child of children) this.children.push(...(child.tag === '#fragment' ? child.children : [child]));
    }
    prepend(child) { this.children.unshift(child); }
    replaceChildren(...children) { this._text = ''; this.children = []; this.append(...children); }
    add(child) { this.append(child); }
    setAttribute(key, value) { this.attributes[key] = value; }
    addEventListener(key, handler) { this.listeners[key] = handler; }
    showModal() { this.open = true; }
    close() { this.open = false; }
    hidePopover() { this.open = false; }
    getBoundingClientRect() { return { left: 400, top: 100, bottom: 130 }; }
    remove() {}
    click() {}
    focus() {}
    querySelectorAll(selector) {
      const all = this.children.flatMap(child => [child, ...child.querySelectorAll(selector)]);
      return all.filter(child => selector === '[data-outcome]' ? child.dataset.outcome
        : selector === '[data-format]' ? child.dataset.format : false);
    }
    set innerHTML(value) {
      for (const match of value.matchAll(/id="([^"]+)"/g)) {
        const element = new Element(); element.id = match[1];
      }
      for (const match of value.matchAll(/<[^>]+id="([^"]+)"[^>]*>([^<]*)</g)) {
        $(match[1]).textContent = match[2];
      }
      $('rtSize').value = '20';
      for (const format of ['xlsx', 'csv']) for (const subset of ['all', 'filtered']) {
        const button = new Element('button'); button.dataset = { format, subset }; this.append(button);
      }
    }
  }
  class Option extends Element {
    constructor(text, value) { super('option', text); this.value = value; }
  }
  const $ = id => nodes.get(id);
  const panel = new Element(); panel.id = 'regressionTrackerPanel';
  const context1 = { id: 'one', planId: 2, suiteId: 3, revision: 1, name: 'Cycle 1',
    records: {}, roundRuns: { round1: 10 }, showRound3: false };
  const context2 = { ...context1, id: 'two', name: 'Cycle 2', records: {} };
  const otherSuite = { ...context1, id: 'other', suiteId: 4, name: 'Other suite cycle', records: {} };
  const contexts = new Map([['one', context1], ['two', context2], ['other', otherSuite]]);
  let respond = async (path, options) => {
    if (path === '/load-suite') {
      const url = new URL(JSON.parse(options.body).url), suiteId = Number(url.searchParams.get('suiteId'));
      return { planId: 2, suiteId, suiteName: `Suite ${suiteId}`,
        contexts: [contexts.get(suiteId === 4 ? 'other' : 'one')] };
    }
    if (path.startsWith('/contexts?')) return { contexts: [contexts.get('one'), contexts.get('two')] };
    const id = path.split('/')[2], old = contexts.get(id);
    if (path.endsWith('/runs')) return { runs: [{ id: 20, name: 'Regression', state: 'Completed' }] };
    if (path.endsWith('/data')) {
      const rows = dataset().map(row => ({ ...row, executions: Object.fromEntries(
        Object.entries(old.roundRuns).filter(([, runId]) => runId != null).map(([stage, runId]) =>
          [stage, row.executions.round1.map(item => ({ ...item, runId }))])
      ) }));
      return { context: old, rows, baseUrl: 'https://dev.azure.com/org/project', warnings: [] };
    }
    if (path === '/defects/validate') return { defects: JSON.parse(options.body).ids.map(id => ({ id, valid: true, accessible: true })) };
    if (path === '/export') { exports.push(JSON.parse(options.body)); return {}; }
    if (options.method === 'PUT') {
      const saved = { ...old, ...JSON.parse(options.body), revision: old.revision + 1 }; contexts.set(id, saved); return saved;
    }
    return old;
  };
  const sandbox = vm.createContext({
    window: { innerWidth: 1280, innerHeight: 900, RegressionTrackerModel: M, confirm: () => true, addEventListener() {} },
    document: { getElementById: $, createElement: tag => new Element(tag),
      createElementNS: (_, tag) => new Element(tag), createDocumentFragment: () => new Element('#fragment'),
      createTextNode: text => new Element('#text', text), body: new Element('body') },
    Option, console, URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    fetch: async (url, options = {}) => {
      const path = url.replace('/api/result-tracker', ''); calls.push([path, options]);
      const data = await respond(path, options);
      return { ok: !data.error, json: async () => structuredClone(data),
        blob: async () => 'file', headers: { get: () => 'attachment; filename="Result_Tracker.xlsx"' } };
    },
  });
  vm.runInContext(fs.readFileSync('frontend/regression-tracker.js', 'utf8'), sandbox);
  const flush = () => new Promise(resolve => setImmediate(resolve));
  async function load(suiteId = 3) {
    $('rtSuiteUrl').value = `https://dev.azure.com/org/project/_testPlans/execute?planId=2&suiteId=${suiteId}`;
    await $('rtSuiteForm').listeners.submit({ preventDefault() {} });
  }
  function header(key) {
    return $('rtHeaders').children[0].children.find(th => th.dataset.key === key).children[0].children;
  }
  return { $, calls, exports, contexts, load, flush, header, respond: handler => { respond = handler; },
    currentRespond: () => respond, exportButtons: panel.querySelectorAll('[data-format]') };
}

test('UI independent filtering/sorting, active indicators, pagination and all/filtered exports before pagination', async () => {
  const { $, calls, exports, load, header, exportButtons } = ui();
  await load();
  assert.equal($('rtRows').children.length, 20);
  const before = calls.length;
  const id = $('rtFilter-id');
  $('rtFilterMode-id').value = 'exact'; $('rtFilterMode-id').onchange();
  assert.match($('rtCount').textContent, /Showing 60 of 60/);
  id.value = '12'; id.oninput();
  assert.equal($('rtFilter-id'), id);
  assert.equal($('rtRows').children.length, 1);
  assert.equal($('rtFilterMode-id').value, 'exact');
  $('rtClear').onclick(); assert.equal(id.value, '');
  assert.equal($('rtFilterMode-id').value, 'contains');
  header('id')[0].onclick(); header('id')[0].onclick();
  $('rtNext').onclick(); assert.equal($('rtPageInfo').textContent, 'Page 2 of 3');
  $('rtPage').value = '999'; $('rtGo').onclick(); assert.match($('rtPageError').textContent, /whole page/);
  $('rtSize').value = '50'; $('rtSize').onchange(); assert.equal($('rtRows').children.length, 50);
  $('rtFilter-round1').onclick();
  $('rtFilterOptions-round1').querySelectorAll('[data-outcome]').forEach(input => { input.checked = false; });
  $('rtFilterApply-round1').onclick(); assert.match($('rtRows').textContent, /No test cases match/);
  $('rtClear').onclick();
  $('rtFilter-round1').onclick();
  $('rtFilterOptions-round1').querySelectorAll('[data-outcome]').forEach(input => { input.checked = input.value === 'Passed'; });
  $('rtFilterApply-round1').onclick();
  assert.equal($('rtFilter-round1').textContent, 'Passed');
  assert.equal($('rtFilter-round1').classes.has('active'), true);
  $('rtFilter-title').value = 'be';
  $('rtFilter-title').oninput();
  $('rtFilter-title').value = 'beta';
  $('rtFilter-title').oninput();
  assert.match($('rtCount').textContent, /Showing 30 of 60/);
  assert.equal(calls.length, before);
  await exportButtons.find(button => button.dataset.format === 'xlsx' && button.dataset.subset === 'all').onclick();
  await exportButtons.find(button => button.dataset.format === 'csv' && button.dataset.subset === 'filtered').onclick();
  assert.equal(exports[0].rows.length, 60); assert.equal(exports[0].rows[0].id, 1);
  assert.equal(exports[1].rows.length, 30); assert.equal(exports[1].rows[0].id, 60);
  assert.equal(calls.slice(before).filter(([path]) => path !== '/export').length, 0);
});

test('Assigned Tester uses current point identities and combines with a status filter', async () => {
  const { $, calls, exports, load, exportButtons } = ui();
  await load();
  const requestCount = calls.length;
  assert.equal($('rtHeaders').children[0].children.some(cell => cell.dataset.key === 'tester'), false);
  const testers = $('rtFilter-tester');
  assert.equal(testers.children[0].textContent, 'All');
  assert.deepEqual(testers.children.slice(1).map(option => option.textContent),
    ['QA Tester (tester-a)', 'QA Tester (tester-b)', 'Unassigned', 'Unknown / unverified']);
  testers.value = 'tester-a';
  testers.onchange();
  assert.match($('rtCount').textContent, /Showing 2 of 60/);
  $('rtFilter-round1').onclick();
  $('rtFilterOptions-round1').querySelectorAll('[data-outcome]').forEach(input => {
    input.checked = input.value === 'Passed';
  });
  $('rtFilterApply-round1').onclick();
  assert.match($('rtCount').textContent, /Showing 2 of 60/);
  assert.equal(calls.length, requestCount);
  await exportButtons.find(button => button.dataset.format === 'xlsx' && button.dataset.subset === 'filtered').onclick();
  assert.deepEqual(Array.from(exports[0].rows, row => row.id), [2, 4]);
  assert.equal('tester' in exports[0].rows[0], false);
  $('rtClear').onclick();
  assert.equal(testers.value, '');
  assert.match($('rtCount').textContent, /Showing 60 of 60/);
});

test('UI editing, persistence errors retain drafts, round 3 preservation and refresh preserve local information', async () => {
  const app = ui(), { $, load, contexts } = app;
  await load();
  const originalRespond = app.currentRespond();
  const comments = $('rtRows').children[0].children.find(td => td.dataset.key === 'comments').children[0];
  comments.onclick(); $('rtEdit_comments').value = '环境,\n"quote"'; $('rtEdit_solution').value = 'Fix';
  $('rtEdit_defects').value = '123, 456';
  app.respond(async (path, options) => options.method === 'PUT' ? { error: 'Disk unavailable' } : originalRespond(path, options));
  await $('rtEditSave').onclick(); assert.equal($('rtEditDialog').open, true);
  assert.equal($('rtEdit_comments').value, '环境,\n"quote"'); assert.match($('rtEditStatus').textContent, /Disk unavailable/);
  app.respond(originalRespond); await $('rtEditSave').onclick();
  assert.equal($('rtEditDialog').open, false); assert.equal(contexts.get('one').records['1:1:7'].comments, '环境,\n"quote"');
  $('rtRound3').checked = true; await $('rtRound3').onchange();
  const round3 = () => $('rtRows').children[0].children.find(td => td.dataset.key === 'round3').children[0];
  round3().value = 'Passed'; await round3().onchange();
  $('rtRound3').checked = false; await $('rtRound3').onchange();
  $('rtRound3').checked = true; await $('rtRound3').onchange();
  assert.equal(round3().value, 'Passed');
  round3().value = ''; await round3().onchange();
  assert.equal(contexts.get('one').records['1:1:7'].overrides.round3, undefined);
  await $('rtRefresh').onclick(); assert.match($('rtRows').textContent, /环境/);
  await $('rtManageCycles').onclick();
  await $('rtCycleList').children.find(button => button.textContent === 'Cycle 2').onclick();
  assert.doesNotMatch($('rtRows').textContent, /环境/);
});

test('ADO runs are explicitly associated, changed and removed per stage', async () => {
  const { $, load, contexts, calls } = ui();
  contexts.get('one').roundRuns = { round1: null };
  await load();
  assert.equal(calls.some(([path]) => path.endsWith('/runs')), false);

  await $('rtManageRuns').onclick();
  assert.equal($('rtRunChoices').children[0].value, '20');
  assert.equal($('rtRun-round1').value, '');
  await $('rtRunSave').onclick();
  assert.equal(calls.some(([, options]) => options.method === 'PUT'), false);

  await $('rtManageRuns').onclick();
  $('rtRun-round2').value = 'wrong';
  await $('rtRunSave').onclick();
  assert.match($('rtRunStatus').textContent, /positive ADO run ID/);
  assert.equal($('rtRunDialog').open, true);
  $('rtRun-round2').value = '20';
  $('rtRun-round3').value = '20';
  $('rtRun-single').value = '20';
  $('rtRun-manual').value = '20';
  await $('rtRunSave').onclick();
  assert.deepEqual(contexts.get('one').roundRuns, { round1: null, round2: 20, round3: 20, single: 20, manual: 20 });
  assert.equal($('rtRoundCounts').children[1].children[1].textContent, '30');
  assert.match($('rtRows').textContent, /Passed/);

  await $('rtManageRuns').onclick();
  $('rtRun-round2').value = '';
  await $('rtRunSave').onclick();
  assert.equal(contexts.get('one').roundRuns.round2, null);
  assert.equal(contexts.get('one').roundRuns.round3, 20);
});

test('refresh uses the server revision and suspends a hidden Round 3 filter and sort', async () => {
  const app = ui(), { $, load, contexts, header } = app;
  await load();
  const saved = contexts.get('one');
  saved.revision = 2;
  saved.showRound3 = true;
  saved.roundRuns = { round1: 10, round3: 20 };
  await $('rtRefresh').onclick();
  assert.equal($('rtRound3').checked, true);
  header('round3')[0].onclick();
  $('rtFilter-round3').onclick();
  $('rtFilterOptions-round3').querySelectorAll('[data-outcome]').forEach(input => {
    input.checked = input.value === 'Passed';
  });
  $('rtFilterApply-round3').onclick();
  assert.match($('rtCount').textContent, /Showing 30 of 60/);
  $('rtRound3').checked = false;
  await $('rtRound3').onchange();
  assert.match($('rtCount').textContent, /Showing 60 of 60/);
  assert.equal(JSON.parse(app.calls.find(([, options]) => options.method === 'PUT')[1].body).revision, 2);
  $('rtRound3').checked = true;
  await $('rtRound3').onchange();
  assert.match($('rtCount').textContent, /Showing 30 of 60/);
});

test('a cell dropdown saves only its point and stage and reverts if a save fails', async () => {
  const app = ui(), { $, load, contexts } = app;
  await load();
  const cell = (row, stage) => $('rtRows').children[row].children.find(td => td.dataset.key === stage);
  const firstRound = () => cell(0, 'round1').children[0];
  assert.equal(firstRound().tag, 'select');
  firstRound().value = 'Blocked'; await firstRound().onchange();
  assert.equal($('rtExecutionDialog').open, false);
  assert.equal(firstRound().value, 'Blocked');
  assert.equal(cell(0, 'round2').children[0].value, '');
  assert.equal(cell(1, 'round1').children[0].value, '');
  assert.equal($('rtFilter-round1').textContent, 'All statuses');
  assert.deepEqual(contexts.get('one').records['1:1:7'].overrides, { round1: 'Blocked' });

  const originalRespond = app.currentRespond();
  app.respond((path, options) => options.method === 'PUT' ? { error: 'Disk unavailable' } : originalRespond(path, options));
  firstRound().value = 'Passed'; await firstRound().onchange();
  assert.equal(firstRound().value, 'Blocked');
  assert.match($('rtStatus').textContent, /Disk unavailable/);
  app.respond(originalRespond);
  await $('rtRefresh').onclick();
  assert.equal(firstRound().value, 'Blocked');

  cell(0, 'round1').children.find(node => node.tag === 'button').onclick();
  assert.equal($('rtExecutionDialog').open, true);
  $('rtExecutionClose').onclick();
  firstRound().value = ''; await firstRound().onchange();
  assert.equal(firstRound().children[0].textContent, 'Failed');
  assert.equal(contexts.get('one').records['1:1:7'].overrides.round1, undefined);
});

test('editable columns have editors; script edits survive refresh, export, clearing and resetting', async () => {
  const app = ui(), { $, load, contexts, exportButtons, exports } = app;
  await load();
  $('rtRound3').checked = true; await $('rtRound3').onchange();
  const row = $('rtRows').children[1];
  for (const cell of row.children) {
    const buttons = cell.children.filter(child => child.tag === 'button');
    if (['id', 'title'].includes(cell.dataset.key)) assert.equal(buttons.length, 0);
    else if (M.stages.includes(cell.dataset.key)) assert.equal(cell.children[0].tag, 'select');
    else {
      assert.ok(buttons.length, `Missing editor for ${cell.dataset.key}`);
      buttons[0].onclick();
      assert.equal($('rtEditDialog').open, true);
      $('rtEditClose').onclick();
    }
  }
  const scriptCell = () => $('rtRows').children[1].children.find(cell => cell.dataset.key === 'script');
  scriptCell().children[0].onclick(); $('rtEdit_script').value = 'Custom_脚本'; await $('rtEditSave').onclick();
  assert.equal(contexts.get('one').records['2:1:7'].scriptOverride, 'Custom_脚本');
  assert.match(scriptCell().textContent, /Custom_脚本Local override/);
  await $('rtRefresh').onclick(); assert.match(scriptCell().textContent, /Custom_脚本/);
  await exportButtons.find(button => button.dataset.format === 'csv' && button.dataset.subset === 'all').onclick();
  assert.equal(exports[0].rows[1].script, 'Custom_脚本');
  scriptCell().children[0].onclick(); $('rtEdit_script').value = ''; await $('rtEditSave').onclick();
  assert.equal(contexts.get('one').records['2:1:7'].scriptOverride, '');
  scriptCell().children[0].onclick(); $('rtScriptReset').onclick(); await $('rtEditSave').onclick();
  assert.equal(contexts.get('one').records['2:1:7'].scriptOverride, null);
  assert.match(scriptCell().textContent, /VSTS_BADO/);
});

test('UI ignores obsolete requests when Test Plan URLs change during loading', async () => {
  const app = ui(), { $, load } = app;
  await load(); const originalRespond = app.currentRespond();
  let release;
  app.respond(async (path, options) => path === '/contexts/one/data'
    ? new Promise(resolve => { release = resolve; }) : originalRespond(path, options));
  const pending = $('rtRefresh').onclick();
  await app.load(4);
  release({ rows: [], baseUrl: 'https://dev.azure.com/old/project', warnings: [] });
  await pending;
  assert.equal($('rtRows').children.length, 20);
  assert.match($('rtStatus').textContent, /Tracker loaded/);
  assert.match($('rtScopeText').textContent, /Suite 4/);
});

test('URL loading replaces all three scope comboboxes and reports invalid URLs without losing saved data', async () => {
  const app = ui(), { $, calls, load } = app;
  assert.equal($('rtPlan'), undefined); assert.equal($('rtSuite'), undefined); assert.equal($('rtCycle'), undefined);
  assert.match($('rtStatus').textContent, /Paste a Test Plan URL/);
  await load();
  assert.deepEqual(calls.slice(0, 2).map(([path]) => path), ['/load-suite', '/contexts/one/data']);
  assert.match($('rtScopeText').textContent, /Test Plan: 2.*Suite 3 \(3\).*Cycle: Cycle 1/);
  const originalRespond = app.currentRespond();
  app.respond(async (path, options) => path === '/load-suite'
    ? { error: 'suiteId is missing from the URL.' } : originalRespond(path, options));
  $('rtSuiteUrl').value = 'https://dev.azure.com/org/project/_testPlans/execute?planId=2';
  await $('rtSuiteForm').listeners.submit({ preventDefault() {} });
  assert.match($('rtStatus').textContent, /suiteId is missing/);
  assert.equal($('rtRefresh').disabled, true);
  app.respond(originalRespond); await load(); assert.equal($('rtRows').children.length, 20);
});

test('multiple saved cycles require explicit selection through buttons, not a combobox', async () => {
  const app = ui(), { $, load } = app, originalRespond = app.currentRespond();
  app.respond(async (path, options) => path === '/load-suite'
    ? { planId: 2, suiteId: 3, suiteName: 'Suite', contexts: [...app.contexts.values()].slice(0, 2) }
    : originalRespond(path, options));
  await load();
  assert.equal($('rtNewDialog').open, true);
  assert.equal($('rtCycleList').children.length, 2);
  assert.equal($('rtRefresh').disabled, true);
  await $('rtCycleList').children[1].onclick();
  assert.match($('rtScopeText').textContent, /Cycle: Cycle 2/);
  assert.equal($('rtRows').children.length, 20);
});

for (const count of [100, 500, 1000, 5000]) test(`local table performance at ${count} cases without network`, () => {
  let start = performance.now();
  const rows = clean(count);
  const normalizeMs = performance.now() - start;
  start = performance.now();
  const filtered = M.process(rows, { round1: { values: ['Failed'] } }, { key: 'title', direction: 'asc' });
  const operationMs = performance.now() - start;
  start = performance.now();
  for (let index = 1; index <= 100; index++) M.page(filtered, index, 20);
  console.log(`Tracker ${count}: normalize=${normalizeMs.toFixed(2)}ms filter+sort=${operationMs.toFixed(2)}ms 100 pages=${(performance.now() - start).toFixed(2)}ms`);
  assert.equal(filtered.length, count / 2);
});
