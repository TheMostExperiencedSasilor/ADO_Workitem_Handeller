const healthBadge = document.querySelector('#healthBadge');
const healthStatusText = document.querySelector('#healthStatusText');
const adoConnectionBadge = document.querySelector('#adoConnectionBadge');
const adoConnectionText = document.querySelector('#adoConnectionText');
const adoConnectionProgress = document.querySelector('#adoConnectionProgress');
const setupStatus = document.querySelector('#setupStatus');
const setupError = document.querySelector('#setupError');
const adoOrganizationInput = document.querySelector('#adoOrganization');
const adoProjectInput = document.querySelector('#adoProject');
const adoPatInput = document.querySelector('#adoPat');
const connectAdoButton = document.querySelector('#connectAdoButton');

let adoConnecting = false;

function setupPayload() {
  return {
    adoOrganization: adoOrganizationInput.value.trim(),
    adoProject: adoProjectInput.value.trim(),
    adoPat: adoPatInput.value.trim(),
  };
}

function updateConnectAdoButtonState() {
  const allFieldsFilled = Boolean(
    adoOrganizationInput.value.trim()
    && adoProjectInput.value.trim()
    && adoPatInput.value.trim()
  );
  connectAdoButton.disabled = adoConnecting || !allFieldsFilled;
}

function markSetupDirty() {
  setSetupStatus('Changes not verified');
  setAdoConnection('Connection details changed');
  setSetupError();
  adoPatInput.removeAttribute('aria-invalid');
  updateConnectAdoButtonState();
}

function setSetupStatus(text, state = '') {
  setupStatus.textContent = text;
  setupStatus.classList.remove('ok', 'error');
  if (state) setupStatus.classList.add(state);
}

function setSetupError(message = '') {
  setupError.textContent = message;
  setupError.hidden = !message;
}

function setAdoConnection(text, state = '') {
  adoConnectionText.textContent = text;
  adoConnectionBadge.classList.remove('ok', 'error', 'connecting');
  adoConnectionProgress.hidden = state !== 'connecting';
  if (state) adoConnectionBadge.classList.add(state);
  if (typeof window.dispatchEvent === 'function') {
    window.dispatchEvent(new CustomEvent('ado-connection-changed', { detail: { connected: state === 'ok' } }));
  }
}

function activateWorkTab(tabName) {
  document.querySelectorAll('.work-tab').forEach((tab) => {
    const active = tab.dataset.workTab === tabName;
    tab.classList.toggle('active', active);
    tab.setAttribute('aria-selected', String(active));
  });

  document.querySelectorAll('.work-page').forEach((page) => {
    const active = page.dataset.workPage === tabName;
    page.classList.toggle('active', active);
    page.hidden = !active;
  });
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || data.message || `Request failed: ${response.status}`);
  }
  return data;
}

async function checkHealth() {
  try {
    const response = await fetch('/api/health', { cache: 'no-store' });
    if (!response.ok) throw new Error('Health check failed');
    const data = await response.json().catch(() => ({}));
    if (data.status !== 'ok') throw new Error('Backend is not ready');
    healthStatusText.textContent = 'App is running';
    healthBadge.classList.remove('checking', 'error');
    healthBadge.classList.add('ok');
  } catch (error) {
    healthStatusText.textContent = 'App is stopped';
    healthBadge.classList.remove('checking', 'ok');
    healthBadge.classList.add('error');
  }
}

async function checkSetup() {
  try {
    const status = await api('/api/setup/status');
    adoOrganizationInput.value = status.adoOrganization || 'aspentechnology';
    adoProjectInput.value = status.adoProject || 'AspenTech SAFe';
    adoPatInput.value = '';
    adoPatInput.placeholder = 'Enter your Personal Access Token';
    updateConnectAdoButtonState();
    setSetupError();

    if (status.adoConnected) {
      setSetupStatus('Connected', 'ok');
      setAdoConnection('ADO Connected', 'ok');
    } else {
      setSetupStatus('Not connected');
      setAdoConnection('ADO not connected', 'error');
    }
  } catch (error) {
    setSetupStatus('Setup check failed', 'error');
    setAdoConnection('ADO not connected', 'error');
    setSetupError(error.message);
  }
}

async function connectToAdo() {
  if (connectAdoButton.disabled) return;

  adoConnecting = true;
  updateConnectAdoButtonState();
  setAdoConnection('Connecting to ADO…', 'connecting');
  adoPatInput.removeAttribute('aria-invalid');
  setSetupError();

  try {
    await api('/api/setup', {
      method: 'POST',
      body: JSON.stringify(setupPayload()),
    });
    setSetupStatus('Connected', 'ok');
    setAdoConnection('ADO Connected', 'ok');

    // PAT exists only in backend process memory after a successful connection.
    adoPatInput.value = '';
  } catch (error) {
    setSetupStatus('Not connected', 'error');
    setAdoConnection('ADO not connected', 'error');
    setSetupError(error.message);
    // Only mark the PAT field when authentication specifically failed.
    if (/authentication failed|check your ADO PAT/i.test(error.message)) {
      adoPatInput.setAttribute('aria-invalid', 'true');
    }
  } finally {
    adoConnecting = false;
    updateConnectAdoButtonState();
  }
}

document.querySelectorAll('.work-tab').forEach((tab) => {
  tab.addEventListener('click', () => activateWorkTab(tab.dataset.workTab));
});

connectAdoButton.addEventListener('click', connectToAdo);
for (const input of [adoOrganizationInput, adoProjectInput, adoPatInput]) {
  input.addEventListener('input', markSetupDirty);
}
updateConnectAdoButtonState();

checkHealth();
window.setInterval(checkHealth, 2000);
checkSetup();

// Test Plan / Suite data is rendered within the Test Results tab.
let testSuitePoints = [];
let summaryContext = null;
window.TestSuiteState = (() => {
  const suites = new Map();
  const listeners = new Map();
  const key = (data) => `${data.sessionGeneration}:${data.planId}:${data.suiteId}`;
  const testerLabel = (point) => point.testerKnown === false ? 'Unknown / unverified' : (point.tester || 'Unassigned');
  return {
    testerLabel,
    subscribe(view, listener) { listeners.set(view, listener); },
    clear() { suites.clear(); },
    get(context) { return context ? suites.get(key(context)) : null; },
    publish(view, data, patch = false) {
      window.TestSuiteStateGeneration = data.sessionGeneration;
      let suite = data;
      if (patch) {
        const existing = suites.get(key(data));
        if (!existing) return;
        const updates = new Map(data.testPoints.map((point) => [String(point.testPointId), point]));
        suite = { ...existing, testPoints: existing.testPoints.map((point) => {
          const update = updates.get(String(point.testPointId));
          return update ? { ...point,
            tester: update.testerKnown === false ? point.tester : update.tester,
            testerId: update.testerKnown === false ? point.testerId : update.testerId,
            testerEmail: update.testerKnown === false ? point.testerEmail : update.testerEmail,
            testerKnown: update.testerKnown,
            outcome: update.outcomeKnown === false ? point.outcome : update.outcome,
            configurationId: update.configurationKnown === false ? point.configurationId : update.configurationId,
            configuration: update.configurationKnown === false ? point.configuration : update.configuration } : point;
        }) };
        const passed = suite.testPoints.filter((point) => point.outcome === 'Passed').length;
        const failed = suite.testPoints.filter((point) => point.outcome === 'Failed').length;
        suite.summary = { total: suite.testPoints.length, passed, failed,
          other: suite.testPoints.length - passed - failed };
      }
      suites.set(key(data), suite);
      for (const [name, listener] of listeners) {
        if (name !== view) listener(suite);
      }
    },
  };
})();
let visibleTestPoints = [];
const testRowHeights = new Map();
const testColumnWidths = [150, 600, 150, 220, 100];
const testSuiteStatus = document.querySelector('#testSuiteStatus');
const testSuiteResults = document.querySelector('#testSuiteResults');
const loadTestSuiteButton = document.querySelector('#loadTestSuiteButton');
const copyTestSuiteButton = document.querySelector('#copyTestSuiteButton');
const copyFailedTestsButton = document.querySelector('#copyFailedTestsButton');

function setTestSuiteStatus(message, error = false) {
  testSuiteStatus.textContent = message;
  testSuiteStatus.classList.toggle('error', error);
}

function testPointsMarkdown(points, failedOnly = false) {
  const escapeCell = (value) => String(value ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/\\/g, '\\\\').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
  const rows = failedOnly ? points.filter((point) => point.outcome === 'Failed') : points;
  return [
    '| Test Case ID | Title | Outcome | Tester | Order |',
    '|---:|---|---|---|---:|',
    ...rows.map((point) => `| ${[point.testCaseId, point.title, point.outcome, point.tester, point.order].map(escapeCell).join(' | ')} |`),
  ].join('\n');
}

function renderTestSuite(data, preserveFilters = false) {
  const summary = document.querySelector('#testSuiteSummary');
  summary.replaceChildren();
  for (const [label, value] of [
    ['Test Plan', data.planId], ['Suite', data.suiteId], ['Total', data.summary.total],
    ['Passed', data.summary.passed], ['Failed', data.summary.failed], ['Other / Not Run', data.summary.other],
  ]) {
    const item = document.createElement('span');
    item.textContent = `${label}: ${value}`;
    summary.appendChild(item);
  }
  const resultFilter = document.querySelector('#testFilterResult');
  const previousResult = resultFilter.value;
  resultFilter.replaceChildren();
  for (const result of ['', ...new Set(data.testPoints.map((point) => point.outcome))]) {
    const option = document.createElement('option');
    option.value = result;
    option.textContent = result || 'All results';
    resultFilter.appendChild(option);
  }
  if (preserveFilters) {
    resultFilter.value = previousResult;
    renderFilteredTests();
  } else clearTestFilters();
  testSuiteResults.hidden = false;
}

function filterTestPoints(points, filters) {
  const includes = (value, query) => String(value ?? '').toLowerCase().includes(query.trim().toLowerCase());
  return points.filter((point) => includes(point.testCaseId, filters.id)
    && includes(point.title, filters.title) && includes(window.TestSuiteState.testerLabel(point), filters.tester)
    && (!filters.result || point.outcome === filters.result));
}

function renderFilteredTests() {
  visibleTestPoints = filterTestPoints(testSuitePoints, {
    id: document.querySelector('#testFilterId').value,
    title: document.querySelector('#testFilterTitle').value,
    result: document.querySelector('#testFilterResult').value,
    tester: document.querySelector('#testFilterTester').value,
  });
  document.querySelector('#testSuiteFilterStatus').textContent = visibleTestPoints.length
    ? `Showing ${visibleTestPoints.length} of ${testSuitePoints.length} test points.`
    : 'No test points match the filters.';
  copyTestSuiteButton.disabled = visibleTestPoints.length === 0;
  copyFailedTestsButton.disabled = !visibleTestPoints.some((point) => point.outcome === 'Failed');
  const body = document.querySelector('#testSuiteRows');
  const fragment = document.createDocumentFragment();
  for (const point of visibleTestPoints) {
    const row = document.createElement('tr');
    for (const key of ['testCaseId', 'title', 'outcome', 'tester', 'order']) {
      const cell = document.createElement('td');
      if (key === 'outcome') {
        const badge = document.createElement('span');
        const state = point.outcome === 'Passed' ? 'passed' : point.outcome === 'Failed' ? 'failed' : 'neutral';
        badge.className = `test-outcome ${state}`;
        badge.textContent = point.outcome;
        cell.appendChild(badge);
      } else {
        cell.textContent = key === 'tester' ? window.TestSuiteState.testerLabel(point) : point[key] ?? '';
      }
      row.appendChild(cell);
    }
    if (testRowHeights.has(point)) row.style.height = `${testRowHeights.get(point)}px`;
    const handle = makeResizeHandle('row', 'Resize row height',
      () => row.getBoundingClientRect().height,
      (size) => { row.style.height = `${size}px`; testRowHeights.set(point, size); }, 40);
    row.children[0].appendChild(handle);
    fragment.appendChild(row);
  }
  body.replaceChildren(fragment);
  testSuiteResults.hidden = false;
}

document.querySelector('#testSuiteForm').addEventListener('submit', async (event) => {
  event.preventDefault();
  if (loadTestSuiteButton.disabled) return;
  loadTestSuiteButton.disabled = true;
  copyTestSuiteButton.disabled = true;
  copyFailedTestsButton.disabled = true;
  testSuiteResults.hidden = true;
  testSuitePoints = [];
  summaryContext = null;
  visibleTestPoints = [];
  testRowHeights.clear();
  setTestSuiteStatus('Loading test suite…');
  const url = document.querySelector('#testPlanUrl').value.trim();
  try {
    const data = await api('/api/test-plans/read-suite', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    if (!Array.isArray(data.testPoints) || !data.summary) throw new Error('Invalid response from the backend.');
    testSuitePoints = data.testPoints;
    summaryContext = data;
    renderTestSuite(data);
    window.TestResultsContext?.update(data, url);
    window.TestSuiteState.publish('summary', data);
    copyTestSuiteButton.disabled = testSuitePoints.length === 0;
    copyFailedTestsButton.disabled = !testSuitePoints.some((point) => point.outcome === 'Failed');
    setTestSuiteStatus(data.message || 'Test suite loaded.');
  } catch (error) {
    setTestSuiteStatus(error.message || 'Unable to load the test suite.', true);
  } finally {
    loadTestSuiteButton.disabled = false;
  }
});

window.TestSuiteState.subscribe('summary', (suite) => {
  if (!summaryContext || suite.planId !== summaryContext.planId
      || suite.suiteId !== summaryContext.suiteId
      || suite.sessionGeneration !== summaryContext.sessionGeneration) return;
  const fresh = new Map(suite.testPoints.map((point) => [String(point.testPointId), point]));
  for (const point of testSuitePoints) {
    const update = fresh.get(String(point.testPointId));
    if (update) Object.assign(point, update);
  }
  summaryContext = suite;
  renderTestSuite({ ...suite, testPoints: testSuitePoints }, true);
});

async function copyTestSuite(failedOnly) {
  const markdown = testPointsMarkdown(visibleTestPoints, failedOnly);
  try {
    await copyTextToClipboard(markdown);
    setTestSuiteStatus(failedOnly ? 'Failed cases copied as Markdown.' : 'Table copied as Markdown.');
  } catch {
    setTestSuiteStatus('Could not copy. Allow clipboard access or open the app on localhost/HTTPS and try again.', true);
  }
}

copyTestSuiteButton.addEventListener('click', () => copyTestSuite(false));
copyFailedTestsButton.addEventListener('click', () => copyTestSuite(true));


function clearTestFilters() {
  for (const id of ['testFilterId', 'testFilterTitle', 'testFilterResult', 'testFilterTester']) {
    document.querySelector(`#${id}`).value = '';
  }
  renderFilteredTests();
}
for (const id of ['testFilterId', 'testFilterTitle', 'testFilterResult', 'testFilterTester']) {
  document.querySelector(`#${id}`).addEventListener(id === 'testFilterResult' ? 'change' : 'input', renderFilteredTests);
}
document.querySelector('#clearTestFilters').addEventListener('click', clearTestFilters);

function makeResizeHandle(axis, label, getSize, setSize, minimum) {
  const handle = document.createElement('span');
  handle.className = `test-resize-handle ${axis}`;
  handle.tabIndex = 0;
  handle.setAttribute('role', 'separator');
  handle.setAttribute('aria-label', label);
  handle.setAttribute('aria-orientation', axis === 'column' ? 'vertical' : 'horizontal');
  handle.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const start = axis === 'column' ? event.clientX : event.clientY;
    const initial = getSize();
    handle.setPointerCapture(event.pointerId);
    const move = (next) => setSize(Math.max(minimum, initial + (axis === 'column' ? next.clientX : next.clientY) - start));
    const stop = () => {
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', stop);
      handle.removeEventListener('pointercancel', stop);
      handle.removeEventListener('lostpointercapture', stop);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', stop);
    handle.addEventListener('pointercancel', stop);
    handle.addEventListener('lostpointercapture', stop);
  });
  handle.addEventListener('keydown', (event) => {
    const decrease = axis === 'column' ? 'ArrowLeft' : 'ArrowUp';
    const increase = axis === 'column' ? 'ArrowRight' : 'ArrowDown';
    if (![decrease, increase].includes(event.key)) return;
    event.preventDefault();
    setSize(Math.max(minimum, getSize() + (event.key === increase ? 10 : -10)));
  });
  return handle;
}

function applyTestColumnWidths() {
  document.querySelectorAll('#testSuiteColumns col').forEach((col, index) => {
    col.style.width = `${testColumnWidths[index]}px`;
  });
  document.querySelector('#testSuiteTable').style.width = `${testColumnWidths.reduce((sum, width) => sum + width, 0)}px`;
}
document.querySelectorAll('#testSuiteTable th').forEach((header, index) => {
  header.appendChild(makeResizeHandle('column', `Resize ${header.textContent} column`,
    () => testColumnWidths[index],
    (size) => { testColumnWidths[index] = size; applyTestColumnWidths(); }, 80));
});
document.querySelector('#resetTestSizes').addEventListener('click', () => {
  testColumnWidths.splice(0, 5, 150, 600, 150, 220, 100);
  testRowHeights.clear();
  applyTestColumnWidths();
  renderFilteredTests();
});
applyTestColumnWidths();
