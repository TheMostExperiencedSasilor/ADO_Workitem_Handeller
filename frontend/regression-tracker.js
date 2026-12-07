(() => {
  'use strict';
  const panel = document.getElementById('regressionTrackerPanel');
  if (!panel) return;
  const M = window.RegressionTrackerModel;
  panel.innerHTML = `
    <h2>Result Tracker</h2>
    <p class="mini-status">Edits to results and investigation fields are saved locally.</p>
    <form id="rtSuiteForm" class="rt-suite-form">
      <label for="rtSuiteUrl">Azure DevOps Test Plan URL</label>
      <input id="rtSuiteUrl" type="text" placeholder="https://dev.azure.com/.../_testPlans/execute?planId=...&suiteId=..." required>
      <button id="rtLoadSuiteButton" type="submit">Load Test Suite</button>
    </form>
    <div id="rtScope" class="rt-scope" hidden>
      <strong id="rtScopeText"></strong>
      <button id="rtManageCycles" type="button" class="secondary-button" disabled>Manage cycles</button>
    </div>
    <div class="rt-controls">
      <button id="rtRefresh" type="button" disabled>Refresh</button>
      <button id="rtManageRuns" type="button" disabled>Associate ADO Runs</button>
      <label class="rt-checkbox"><input id="rtRound3" type="checkbox" disabled>Show Round 3</label>
      <button id="rtClear" type="button" class="secondary-button">Clear Filters</button>
      <details id="rtExportMenu" class="rt-export">
        <summary class="secondary-button">Export</summary>
        <div>${['xlsx', 'csv'].map(format => `
          <strong>${format === 'xlsx' ? 'Excel (.xlsx)' : 'CSV (.csv)'}</strong>
          <button type="button" data-format="${format}" data-subset="all" disabled>All Results</button>
          <button type="button" data-format="${format}" data-subset="filtered" disabled>Filtered Results</button>`).join('')}</div>
      </details>
    </div>
    <div id="rtLoading" class="tc-loading" role="progressbar" aria-label="Loading Result Tracker" hidden><span></span></div>
    <p id="rtStatus" class="mini-status" role="status" aria-live="polite">Paste a Test Plan URL to load its suite using your ADO setup.</p>
    <details id="rtWarnings" hidden><summary>Mapping information</summary><ul id="rtWarningList"></ul></details>
    <p id="rtCount" class="mini-status"></p>
    <div id="rtTesterFilter" class="rt-tester-filter"></div>
    <section class="rt-round-summary" aria-labelledby="rtRoundSummaryHeading">
      <div><h3 id="rtRoundSummaryHeading">Outcome counts by round</h3>
        <p class="mini-status">Counts cover all test points/configurations, regardless of filters or pagination.</p></div>
      <div class="rt-round-summary-content">
        <table class="rt-round-count-table"><caption class="visually-hidden">Passed, failed, and timeout counts by round</caption>
          <thead><tr><th scope="col">Round</th><th scope="col">Passed</th><th scope="col">Failed</th><th scope="col">Timeout</th></tr></thead>
          <tbody id="rtRoundCounts"></tbody></table>
        <div id="rtRoundChart" class="rt-round-chart" role="img" aria-label="Outcome distribution by round"></div>
      </div>
    </section>
    <div class="rt-table-wrap" tabindex="0" role="region" aria-label="Regression results">
      <table class="rt-table"><caption class="visually-hidden">Regression results, separate identities for each test point and configuration</caption>
        <thead id="rtHeaders"></thead><tbody id="rtRows"></tbody></table>
    </div>
    <div class="tc-history-pagination">
      <label>Results per page<select id="rtSize">${[10, 20, 30, 50, 100].map(size =>
        `<option${size === 20 ? ' selected' : ''}>${size}</option>`).join('')}</select></label>
      <button id="rtFirst" type="button" class="secondary-button">First</button>
      <button id="rtPrev" type="button" class="secondary-button">Previous</button>
      <span id="rtPageInfo"></span>
      <button id="rtNext" type="button" class="secondary-button">Next</button>
      <button id="rtLast" type="button" class="secondary-button">Last</button>
      <label>Jump to page<input id="rtPage" type="number" min="1" step="1"></label>
      <button id="rtGo" type="button" class="secondary-button">Go</button><span id="rtPageError" role="alert"></span>
    </div>
    <dialog id="rtEditDialog" class="rt-dialog"><h3 id="rtEditHeading"></h3>
      <div id="rtEditFields"></div><p id="rtEditStatus" role="status" aria-live="polite"></p>
      <div class="rt-controls"><button id="rtEditSave" type="button">Save locally</button>
        <button id="rtEditClose" type="button" class="secondary-button">Cancel</button></div>
    </dialog>
    <dialog id="rtExecutionDialog" class="rt-dialog"><h3 id="rtExecutionHeading"></h3>
      <div id="rtExecutionList"></div><div id="rtExecutionDetail"></div>
      <p id="rtExecutionStatus" role="status" aria-live="polite"></p>
      <div class="rt-controls"><button id="rtExecutionClose" type="button" class="secondary-button">Close</button></div>
    </dialog>
    <dialog id="rtRunDialog" class="rt-dialog" aria-labelledby="rtRunHeading">
      <h3 id="rtRunHeading">Associate ADO Runs</h3>
      <p class="mini-status">Select a run for each stage or enter its ADO run ID. A blank field leaves the stage unassigned.</p>
      <datalist id="rtRunChoices"></datalist>
      <div class="rt-controls rt-run-fields">
        ${M.columns.filter(([key]) => M.stages.includes(key)).map(([key, label]) =>
          `<label>${label}<input id="rtRun-${key}" type="text" inputmode="numeric" maxlength="10" list="rtRunChoices"></label>`).join('')}
      </div>
      <p id="rtRunStatus" class="mini-status" role="status" aria-live="polite"></p>
      <div class="rt-controls">
        <button id="rtRunSave" type="button">Save associations</button>
        <button id="rtRunClose" type="button" class="secondary-button">Cancel</button>
      </div>
    </dialog>
    <dialog id="rtNewDialog" class="rt-dialog"><h3>Regression cycles</h3>
      <div id="rtCycleList" class="rt-cycle-list"></div>
      <label>New cycle name<input id="rtNewName" type="text" maxlength="120"></label>
      <p id="rtNewStatus" role="status"></p><div class="rt-controls">
        <button id="rtNewSave" type="button">Create new cycle</button><button id="rtNewClose" type="button" class="secondary-button">Close</button>
      </div>
    </dialog>`;
  const $ = id => document.getElementById(id);
  let context = null, adoRows = [], normalized = [], filtered = [], filters = {}, sort = null, page = 1;
  let generation = 0, busy = false, saving = false, exporting = false, loaded = false;
  let editingRow = null, detailGeneration = 0;
  let editingBusy = false;
  let outcomeEditors = [];
  let suiteScope = null, cycles = [], requestedUrl = '';
  const exportButtons = [...panel.querySelectorAll('[data-format]')];
  function node(tag, text, className) {
    const element = document.createElement(tag);
    if (text != null) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function message(id, text, error = false) {
    $(id).textContent = text; $(id).classList.toggle('error', error);
  }
  async function request(path, options = {}) {
    const response = await fetch('/api/result-tracker' + path, {
      ...options, headers: { 'Content-Type': 'application/json' }, cache: 'no-store',
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'Result Tracker request failed.');
    return data;
  }
  const body = value => JSON.stringify(value);
  const urlChanged = () => Boolean(suiteScope && $('rtSuiteUrl').value.trim() !== suiteScope.url);
  function controls() {
    $('rtLoading').hidden = !busy;
    $('rtSuiteUrl').disabled = saving;
    $('rtLoadSuiteButton').disabled = saving || (busy && $('rtSuiteUrl').value.trim() === requestedUrl);
    $('rtManageCycles').disabled = !suiteScope || busy || saving || urlChanged();
    $('rtRefresh').disabled = !context || busy || saving || urlChanged();
    $('rtManageRuns').disabled = !context || busy || saving || urlChanged();
    $('rtRunSave').disabled = $('rtRunClose').disabled = saving;
    M.stages.forEach(stage => { $('rtRun-' + stage).disabled = saving; });
    $('rtRound3').disabled = !context || busy || saving || urlChanged();
    $('rtEditClose').disabled = saving || editingBusy;
    $('rtExecutionClose').disabled = saving;
    const lockOutcomes = busy || saving || urlChanged();
    for (const editor of outcomeEditors) editor.disabled = lockOutcomes;
    for (const button of exportButtons) {
      button.disabled = exporting || saving || busy || !loaded || urlChanged() || !(button.dataset.subset === 'all' ? normalized.length : filtered.length);
    }
  }
  function loadMappings() {
    $('rtRound3').checked = Boolean(context?.showRound3);
  }
  function reset() {
    generation++; context = null; adoRows = []; normalized = []; filtered = []; loaded = false; busy = false; page = 1;
    filters = {}; sort = null; detailGeneration++;
    for (const id of ['rtEditDialog', 'rtExecutionDialog', 'rtNewDialog', 'rtRunDialog']) $(id).close();
    $('rtWarnings').hidden = true; loadMappings(); render();
  }
  function renderScope() {
    $('rtScope').hidden = !suiteScope;
    $('rtScopeText').textContent = suiteScope
      ? `Test Plan: ${suiteScope.planId} | Suite: ${suiteScope.suiteName} (${suiteScope.suiteId})${context ? ` | Cycle: ${context.name}` : ''}` : '';
  }
  function openCycles() {
    $('rtCycleList').replaceChildren();
    for (const cycle of cycles) {
      const button = node('button', cycle.name, 'secondary-button');
      button.type = 'button'; button.setAttribute('aria-pressed', String(cycle.id === context?.id));
      button.onclick = () => { $('rtNewDialog').close(); return selectCycle(cycle.id); };
      $('rtCycleList').append(button);
    }
    $('rtNewName').value = ''; message('rtNewStatus', 'Choose a saved cycle or create a separate one.');
    $('rtNewDialog').showModal();
  }
  async function loadSuite(event) {
    event?.preventDefault();
    if (saving) return;
    const url = $('rtSuiteUrl').value.trim(), previousId = context?.id;
    suiteScope = null; cycles = []; reset(); renderScope();
    requestedUrl = url;
    const token = generation; busy = true; controls(); message('rtStatus', 'Loading Test Suite...');
    try {
      const data = await request('/load-suite', { method: 'POST', body: body({ url }) });
      if (token !== generation) return;
      if (url !== $('rtSuiteUrl').value.trim()) { message('rtStatus', 'URL changed. Click Load Test Suite again.'); return; }
      suiteScope = { planId: data.planId, suiteId: data.suiteId, suiteName: data.suiteName, url };
      cycles = data.contexts;
      const selected = cycles.find(cycle => cycle.id === previousId) || (cycles.length === 1 ? cycles[0] : null);
      if (selected) { context = selected; loadMappings(); renderScope(); await refresh(token); }
      else { renderScope(); message('rtStatus', 'Suite loaded. Choose a saved regression cycle.'); openCycles(); }
    } catch (error) { if (token === generation) message('rtStatus', error.message, true); }
    finally { if (token === generation) { busy = false; controls(); } }
  }
  $('rtSuiteForm').addEventListener('submit', loadSuite);
  $('rtSuiteUrl').addEventListener('input', () => {
    controls();
    if (urlChanged()) message('rtStatus', 'URL changed. Click Load Test Suite to load the new scope.');
  });
  $('rtManageCycles').onclick = async () => {
    const token = generation;
    try {
      const data = await request(`/contexts?planId=${suiteScope.planId}&suiteId=${suiteScope.suiteId}`);
      if (token !== generation) return;
      cycles = data.contexts; openCycles();
    } catch (error) { if (token === generation) message('rtStatus', error.message, true); }
  };
  async function selectCycle(id) {
    reset(); renderScope();
    const token = generation; busy = true; controls(); message('rtStatus', 'Loading saved tracker information...');
    try {
      const data = await request('/contexts/' + id);
      if (token !== generation) return;
      context = data; loadMappings(); renderScope(); await refresh(token);
    } catch (error) { if (token === generation) message('rtStatus', error.message, true); }
    finally { if (token === generation) { busy = false; controls(); } }
  }
  async function refresh(token = ++generation) {
    if (!context) return;
    busy = true; loaded = false; adoRows = []; normalized = []; filtered = []; render();
    $('rtWarnings').hidden = true;
    message('rtStatus', 'Loading test cases and retrieving associated execution results...');
    try {
      const data = await request(`/contexts/${context.id}/data`);
      if (token !== generation) return;
      context = { ...data.context, baseUrl: data.baseUrl };
      adoRows = data.rows; loaded = true; loadMappings(); renderScope(); recompute();
      $('rtWarningList').replaceChildren(...data.warnings.map(text => node('li', text)));
      $('rtWarnings').hidden = !data.warnings.length;
      message('rtStatus', adoRows.length ? 'Tracker loaded. Investigation information is saved locally.' : 'This suite contains no test cases.');
    } catch (error) { if (token === generation) message('rtStatus', 'ADO retrieval failed: ' + error.message, true); }
    finally { if (token === generation) { busy = false; controls(); } }
  }
  $('rtRefresh').onclick = () => refresh();
  let runDialogVersion = 0;
  const loadingRunsMessage = 'Loading runs for the selected Test Plan…';
  $('rtManageRuns').onclick = async () => {
    const token = generation, dialogVersion = ++runDialogVersion;
    const dialog = $('rtRunDialog');
    const choices = $('rtRunChoices');
    choices.replaceChildren();
    for (const stage of M.stages) $('rtRun-' + stage).value = context.roundRuns[stage] ?? '';
    message('rtRunStatus', loadingRunsMessage);
    dialog.showModal();
    try {
      const { runs } = await request(`/contexts/${context.id}/runs`);
      if (token !== generation || dialogVersion !== runDialogVersion || !dialog.open) return;
      const options = runs.map(run => {
        const option = node('option');
        option.value = String(run.id);
        option.label = [run.name, run.completedDate || run.startedDate, run.state].filter(Boolean).join(' | ');
        return option;
      });
      choices.replaceChildren(...options);
      if ($('rtRunStatus').textContent === loadingRunsMessage) {
        message('rtRunStatus', runs.length ? '' : 'No runs were listed. Enter a known run ID to check it.');
      }
    } catch (error) {
      if (token === generation && dialogVersion === runDialogVersion && dialog.open
          && $('rtRunStatus').textContent === loadingRunsMessage) {
        message('rtRunStatus', `${error.message} You can still enter a known run ID.`, true);
      }
    }
  };
  $('rtRunClose').onclick = () => $('rtRunDialog').close();
  $('rtRunDialog').addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  $('rtRunSave').onclick = async () => {
    if (saving) return;
    const roundRuns = {};
    for (const stage of M.stages) {
      const value = String($('rtRun-' + stage).value).trim();
      if (value && (!/^[0-9]{1,10}$/.test(value) || Number(value) < 1 || Number(value) > 2147483647)) {
        message('rtRunStatus', 'Enter a positive ADO run ID or leave the field blank.', true);
        $('rtRun-' + stage).focus();
        return;
      }
      roundRuns[stage] = value ? Number(value) : null;
    }
    if (M.stages.every(stage => roundRuns[stage] === (context.roundRuns[stage] ?? null))) {
      $('rtRunDialog').close();
      return;
    }
    message('rtRunStatus', 'Validating and saving run associations…');
    const token = generation;
    try {
      await save(documentWith({ roundRuns }), false);
    } catch (error) {
      if (token === generation) message('rtRunStatus', error.message, true);
      return;
    }
    $('rtRunDialog').close();
    await refresh();
  };
  async function save(document, renderAfterSave = true) {
    if (saving || !context) throw new Error('A tracker save is already in progress.');
    const id = context.id, token = generation;
    saving = true; controls();
    try {
      const saved = await request('/contexts/' + id, { method: 'PUT', body: body(document) });
      if (token !== generation || context?.id !== id) throw new Error('Connection changed during saving. Reload this cycle to check the saved revision.');
      context = { ...saved, baseUrl: context.baseUrl };
      if (renderAfterSave) recompute();
      return saved;
    } finally { saving = false; controls(); }
  }
  function documentWith(patch) {
    return { name: context.name, revision: context.revision, roundRuns: context.roundRuns,
      showRound3: context.showRound3, records: context.records, ...patch };
  }
  async function saveRecord(key, patch) {
    const old = context.records[key] || { comments: '', solution: '', defects: [], overrides: {}, selections: {} };
    return save(documentWith({ records: { ...context.records, [key]: { ...old, ...patch } } }));
  }
  $('rtRound3').onchange = async () => {
    const show = $('rtRound3').checked;
    try { await save(documentWith({ showRound3: show })); }
    catch (error) { $('rtRound3').checked = context.showRound3; message('rtStatus', error.message, true); }
  };
  $('rtNewClose').onclick = () => $('rtNewDialog').close();
  $('rtNewSave').onclick = async () => {
    const token = generation; $('rtNewSave').disabled = true;
    try {
      const created = await request('/contexts', { method: 'POST', body: body({
        planId: suiteScope.planId, suiteId: suiteScope.suiteId, name: $('rtNewName').value,
      }) });
      if (token !== generation) return;
      cycles.push(created);
      $('rtNewDialog').close(); await selectCycle(created.id);
    } catch (error) { if (token === generation) message('rtNewStatus', error.message, true); }
    finally { $('rtNewSave').disabled = false; }
  };
  function recompute() {
    normalized = context ? M.normalize(adoRows, context) : [];
    applyView();
  }
  function applyView() {
    filtered = M.process(normalized, filters, sort, context?.showRound3);
    render();
  }
  function resort() { page = 1; applyView(); }
  function renderRoundSummary() {
    const counts = M.roundOutcomeCounts(normalized);
    const stages = M.roundStages.filter(stage => stage !== 'round3' || context?.showRound3);
    const body = $('rtRoundCounts');
    const chart = $('rtRoundChart');
    body.replaceChildren(); chart.replaceChildren();
    for (const stage of stages) {
      const label = M.columns.find(([key]) => key === stage)[1];
      const values = counts[stage];
      const total = M.roundOutcomes.reduce((sum, outcome) => sum + values[outcome], 0);
      const row = node('tr');
      row.append(node('th', label), ...M.roundOutcomes.map(outcome => node('td', String(values[outcome]))));
      body.append(row);
      const barRow = node('div', null, 'rt-round-chart-row');
      barRow.append(node('span', label, 'rt-round-chart-label'));
      const bar = node('div', null, 'rt-round-chart-bar');
      for (const outcome of M.roundOutcomes) {
        const segment = node('span', '', `rt-round-chart-segment rt-round-chart-${outcome.toLowerCase()}`);
        const count = values[outcome];
        segment.style.width = total ? `${(count / total) * 100}%` : '0%';
        segment.title = `${outcome}: ${count}`;
        segment.setAttribute('aria-label', `${outcome}: ${count}`);
        bar.append(segment);
      }
      barRow.append(bar, node('span', String(total), 'rt-round-chart-total'));
      chart.append(barRow);
    }
  }
  function icon(kind) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16'); svg.setAttribute('width', '14'); svg.setAttribute('height', '14');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', kind === 'asc' ? 'M8 3l6 9H2z' : kind === 'desc' ? 'M8 13l6-9H2z' : 'M8 1l4 5H4zM8 15l4-5H4z');
    path.setAttribute('fill', 'currentColor'); svg.append(path); return svg;
  }
  function link(id, text) {
    const anchor = node('a', text ?? id); anchor.href = `${context.baseUrl}/_workitems/edit/${id}`;
    anchor.target = '_blank'; anchor.rel = 'noopener noreferrer'; return anchor;
  }
  function statusClass(value) {
    return ({ Passed: 'tc-passed', Failed: 'tc-failed', Blocked: 'rt-blocked',
      'In Progress': 'rt-progress', 'Not Executed': 'rt-neutral' })[value] || 'rt-neutral';
  }
  const headerCells = new Map();
  let visibleColumns = [];
  function renderHeaders(columns) {
    for (const [key, label] of columns) {
      if (headerCells.has(key)) continue;
      const cell = node('th');
      cell.scope = 'col'; cell.dataset.key = key;
      const sortButton = node('button', label, 'rt-sort');
      sortButton.type = 'button'; sortButton.title = `Sort ${label}: ascending, descending, default`;
      sortButton.onclick = () => { sort = M.nextSort(sort, key); resort(); };
      const heading = node('div', null, 'rt-header');
      heading.append(sortButton);
      const filter = key === 'tester' ? null
        : M.stages.includes(key) ? outcomeFilter(key, label) : textFilter(key, label);
      cell.append(heading);
      if (filter) cell.append(filter.element);
      headerCells.set(key, { cell, sortButton, label, filter });
    }
    if (columns.length !== visibleColumns.length) {
      const row = node('tr');
      row.append(...columns.map(([key]) => headerCells.get(key).cell));
      $('rtHeaders').replaceChildren(row);
      visibleColumns = columns;
    }
    for (const [key] of columns) {
      const { cell, sortButton, label, filter } = headerCells.get(key);
      const direction = sort?.key === key ? sort.direction : 'none';
      if (sortButton.dataset.direction !== direction) {
        sortButton.dataset.direction = direction;
        sortButton.replaceChildren(document.createTextNode(label), icon(direction));
        cell.setAttribute('aria-sort', { asc: 'ascending', desc: 'descending', none: 'none' }[direction]);
      }
      filter?.update(filters[key]);
    }
  }

  function renderOutcome(cell, row, stage, label) {
    const override = context.records[row.key]?.overrides?.[stage] || '';
    const select = node('select', null, 'rt-result-select ' + statusClass(row[stage]));
    select.id = `rtOutcome-${row.key}-${stage}`;
    const point = row.testPointId ? `, point ${row.testPointId}` : '';
    const identity = `${label} for test case ${row.id}${point}`;
    select.setAttribute('aria-label', identity);
    const source = node('small', row.sources[stage], 'rt-point');
    source.id = `${select.id}-source`;
    select.setAttribute('aria-describedby', source.id);
    select.add(new Option(override ? 'Use ADO result' : row[stage], ''));
    const choices = override && !M.overrideOutcomes.includes(override)
      ? [...M.overrideOutcomes, override] : M.overrideOutcomes;
    for (const value of choices) {
      const option = new Option(!override && value === row[stage] ? `${value} (local)` : value, value);
      option.hidden = !M.overrideOutcomes.includes(value);
      select.add(option);
    }
    select.value = override;
    select.onchange = async () => {
      const value = select.value;
      if (value === override) return;
      if (saving || busy || urlChanged() || !context || (value && !M.overrideOutcomes.includes(value))) {
        select.value = override;
        return;
      }
      const token = generation;
      const hadFocus = document.activeElement === select;
      const overrides = { ...(context.records[row.key]?.overrides || {}) };
      if (value) overrides[stage] = value;
      else delete overrides[stage];
      try {
        await saveRecord(row.key, { overrides });
        message('rtStatus', value ? `${identity} saved as ${value}.` : `Local override cleared for ${identity}.`);
      } catch (error) {
        select.value = override;
        if (token === generation) message('rtStatus', error.message, true);
      } finally {
        if (token === generation && hadFocus && document.activeElement === document.body) {
          $(select.id)?.focus({ preventScroll: true });
        }
      }
    };
    outcomeEditors.push(select);
    cell.append(select, source);
    if (row.executions[stage]?.length) {
      const details = node('button', 'Details', 'rt-cell rt-execution-details');
      details.type = 'button';
      details.setAttribute('aria-label', `Execution details for ${identity}`);
      details.onclick = () => openExecution(row, stage);
      cell.append(details);
    }
  }

  function render() {
    assignedTester.update(filters.tester);
    renderRoundSummary();
    const columns = M.displayColumns.filter(([key]) => key !== 'round3' || context?.showRound3);
    renderHeaders(columns);
    const result = M.page(filtered, page, Number($('rtSize').value)); page = result.current;
    const fragment = document.createDocumentFragment();
    outcomeEditors = [];
    for (const row of result.rows) {
      const tr = node('tr'); tr.dataset.key = row.key;
      for (const [key, label] of columns) {
        const td = node('td'); td.dataset.key = key;
        if (key === 'id') td.append(link(row.id));
        else if (key === 'title') {
          td.append(node('div', row.title, 'rt-title'));
          td.append(node('small', `${row.configuration} | Point ${row.testPointId || 'not recorded'}`, 'rt-point'));
          td.title = row.title + '\n' + row.configuration + ' | Point ' + row.testPointId;
        } else if (M.stages.includes(key)) {
          renderOutcome(td, row, key, label);
        } else if (key === 'script' || key === 'comments' || key === 'solution') {
          const button = node('button', row[key] || 'Edit', 'rt-cell rt-text'); button.type = 'button';
          button.title = row[key] || `Edit ${key}`; button.onclick = () => openEdit(row); td.append(button);
          if (key === 'script') {
            button.setAttribute('aria-label', `Edit Automation Script Name for test case ${row.id}`);
            td.append(node('small', row.sources.script, 'rt-point'));
          }
        } else if (key === 'defects') {
          for (const id of row.defects) { td.append(link(id), document.createTextNode(' ')); }
          const button = node('button', 'Edit', 'rt-cell'); button.type = 'button'; button.onclick = () => openEdit(row); td.append(button);
        } else { td.textContent = row[key]; td.title = row[key]; }
        tr.append(td);
      }
      fragment.append(tr);
    }
    if (!result.rows.length) {
      const tr = node('tr'), td = node('td', busy ? 'Loading tracker...' : !loaded
        ? 'Load a Test Plan URL to view results.' : normalized.length ? 'No test cases match these filters.' : 'This suite contains no test cases.');
      td.colSpan = columns.length; tr.append(td); fragment.append(tr);
    }
    $('rtRows').replaceChildren(fragment);
    const totalCases = new Set(normalized.map(row => row.id)).size, matchedCases = new Set(filtered.map(row => row.id)).size;
    $('rtCount').textContent = `Showing ${matchedCases} of ${totalCases} test cases (${filtered.length} of ${normalized.length} test points/configurations)`;
    $('rtPageInfo').textContent = `Page ${result.total ? page : 0} of ${result.total}`;
    $('rtPage').value = result.total ? page : ''; $('rtPage').max = result.total;
    $('rtFirst').disabled = $('rtPrev').disabled = page <= 1;
    $('rtNext').disabled = $('rtLast').disabled = page >= result.total;
    $('rtGo').disabled = !result.total; $('rtPageError').textContent = '';
    controls();
  }
  function go(value) { page = value; render(); }
  $('rtFirst').onclick = () => go(1); $('rtPrev').onclick = () => go(page - 1);
  $('rtNext').onclick = () => go(page + 1); $('rtLast').onclick = () => go(Math.ceil(filtered.length / Number($('rtSize').value)));
  $('rtSize').onchange = () => go(1);
  function typedPage() {
    const value = Number($('rtPage').value), total = Math.ceil(filtered.length / Number($('rtSize').value));
    if (!Number.isInteger(value) || value < 1 || value > total) { $('rtPageError').textContent = 'Enter an available whole page number.'; return; }
    go(value);
  }
  $('rtGo').onclick = typedPage; $('rtPage').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); typedPage(); } };
  $('rtClear').onclick = () => { filters = {}; resort(); };
  function textFilter(key, label) {
    const element = node('div', null, 'rt-inline-filter');
    const input = node('input');
    input.id = `rtFilter-${key}`;
    input.type = 'search';
    input.placeholder = key === 'id' ? 'Filter ID' : key === 'defects' ? 'Defect ID' : 'Filter text';
    if (key === 'id' || key === 'defects') input.inputMode = 'numeric';
    input.setAttribute('aria-label', `Filter ${label}`);
    element.append(input);

    const modes = {
      id: [['contains', 'Partial'], ['exact', 'Exact']],
      defects: [['contains', 'Any link'], ['linked', 'Linked'], ['unlinked', 'Not linked']],
      comments: [['contains', 'Any text'], ['empty', 'Empty'], ['notEmpty', 'Not empty']],
      solution: [['contains', 'Any text'], ['empty', 'Empty'], ['notEmpty', 'Not empty']],
    }[key];
    const mode = modes ? node('select') : null;
    const apply = () => {
      filters[key] = { mode: mode?.value || 'contains', text: input.value };
      resort();
    };
    input.oninput = apply;
    if (mode) {
      mode.id = `rtFilterMode-${key}`;
      mode.setAttribute('aria-label', `${label} filter mode`);
      for (const [value, title] of modes) mode.add(new Option(title, value));
      mode.onchange = apply;
      element.append(mode);
    }
    return { element, update(filter = {}) {
      const { text = '', mode: choice = 'contains' } = filter;
      if (input.value !== text) input.value = text;
      if (mode && mode.value !== choice) mode.value = choice;
      input.disabled = choice !== 'contains' && choice !== 'exact';
      element.classList.toggle('active', input.disabled || Boolean(text.trim()));
    } };
  }

  function testerFilter(label) {
    const element = node('div', null, 'rt-inline-filter');
    const select = node('select');
    select.id = 'rtFilter-tester';
    select.setAttribute('aria-label', `Filter ${label}`);
    const heading = node('label', label);
    heading.htmlFor = select.id;
    element.append(heading, select);
    let sourceRows;
    let names = new Map();
    select.onchange = () => {
      const testerKey = select.value;
      if (testerKey) filters.tester = { testerKey, label: names.get(testerKey) };
      else delete filters.tester;
      resort();
    };
    return { element, update(filter) {
      if (sourceRows !== normalized) {
        sourceRows = normalized;
        names = new Map(sourceRows.map(row => [row.testerKey, row.tester]));
        if (filter && !names.has(filter.testerKey)) names.set(filter.testerKey, filter.label);
        const counts = new Map();
        for (const name of names.values()) counts.set(name, (counts.get(name) || 0) + 1);
        const choices = [...names].sort((a, b) => a[1].localeCompare(b[1]) || a[0].localeCompare(b[0]));
        select.replaceChildren(new Option('All', ''), ...choices.map(([key, name]) =>
          new Option(counts.get(name) > 1 ? `${name} (${key})` : name, key)));
      }
      const value = filter?.testerKey || '';
      if (select.value !== value) select.value = value;
      element.classList.toggle('active', Boolean(value));
    } };
  }

  function outcomeFilter(key, label) {
    const element = node('div', null, 'rt-inline-filter');
    const trigger = node('button', null, 'rt-outcome-filter');
    trigger.type = 'button';
    trigger.id = `rtFilter-${key}`;
    trigger.setAttribute('aria-label', `Filter ${label}`);

    const dropdown = node('div', null, 'rt-filter-dropdown');
    dropdown.id = `rtFilterOptions-${key}`;
    dropdown.setAttribute('popover', 'auto');
    dropdown.setAttribute('role', 'group');
    dropdown.setAttribute('aria-label', `${label} outcomes`);
    trigger.popoverTargetElement = dropdown;
    const fields = node('div', null, 'rt-filter-options');
    const actions = node('div', null, 'rt-filter-actions');
    const apply = node('button', 'Apply');
    const clear = node('button', 'Clear', 'secondary-button');
    apply.type = clear.type = 'button';
    apply.id = `rtFilterApply-${key}`;
    clear.onclick = () => { delete filters[key]; dropdown.hidePopover(); resort(); };
    apply.onclick = () => {
      const choices = [...fields.querySelectorAll('[data-outcome]')];
      filters[key] = { values: choices.filter(input => input.checked).map(input => input.value) };
      dropdown.hidePopover(); resort();
    };
    actions.append(apply, clear);
    dropdown.append(fields, actions);
    element.append(trigger, dropdown);

    trigger.onclick = () => {
      const rect = trigger.getBoundingClientRect();
      const below = window.innerHeight - rect.bottom;
      const above = rect.top;
      const openAbove = below < 300 && above > below;
      dropdown.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - 248))}px`;
      dropdown.style.top = openAbove ? 'auto' : `${rect.bottom + 4}px`;
      dropdown.style.bottom = openAbove ? `${window.innerHeight - rect.top + 4}px` : 'auto';
      dropdown.style.maxHeight = `${Math.max(80, (openAbove ? above : below) - 12)}px`;

      const available = [...new Set([...M.outcomes, ...normalized.map(row => row[key]), ...(filters[key]?.values || [])])];
      const selected = filters[key]?.values || available;
      fields.replaceChildren();
      const all = node('input');
      all.type = 'checkbox';
      const allLabel = node('label', 'Select all', 'rt-checkbox');
      allLabel.prepend(all); fields.append(allLabel);
      const choices = available.map(value => {
        const checkbox = node('input');
        checkbox.type = 'checkbox'; checkbox.value = value;
        checkbox.checked = selected.includes(value); checkbox.dataset.outcome = '1';
        const option = node('label', value, 'rt-checkbox');
        option.prepend(checkbox); fields.append(option);
        return checkbox;
      });
      const sync = () => {
        all.checked = choices.every(input => input.checked);
        all.indeterminate = !all.checked && choices.some(input => input.checked);
      };
      all.onchange = () => { choices.forEach(input => { input.checked = all.checked; }); sync(); };
      choices.forEach(input => { input.onchange = sync; });
      sync();
    };

    return { element, update(filter) {
      const selected = filter?.values;
      trigger.textContent = !selected ? 'All statuses' : selected.length === 1 ? selected[0] : `${selected.length} selected`;
      trigger.setAttribute('aria-description', trigger.textContent);
      trigger.classList.toggle('active', Boolean(selected));
    } };
  }
  function openEdit(row) {
    if (urlChanged()) { message('rtStatus', 'Load the changed Test Plan URL before editing tracker information.', true); return; }
    if (saving) { message('rtStatus', 'Wait for the current tracker save to finish.', true); return; }
    editingRow = row; $('rtEditHeading').textContent = `Edit tracker row - ${row.id} | ${row.configuration} | Point ${row.testPointId}`;
    $('rtEditFields').replaceChildren();
    for (const [key, label] of [['script', 'Automation Script Name'], ['comments', 'Comments'],
      ['solution', 'Solution'], ['defects', 'Defect IDs']]) {
      const multiline = key === 'comments' || key === 'solution';
      const input = node(multiline ? 'textarea' : 'input'); input.id = 'rtEdit_' + key;
      input.value = key === 'defects' ? row.defects.join(', ') : row[key]; input.maxLength = 30000;
      if (multiline) input.rows = 5;
      const field = node('label', label); field.append(input); $('rtEditFields').append(field);
      if (key === 'script') {
        const reset = node('button', 'Use ADO script name', 'secondary-button');
        reset.id = 'rtScriptReset'; reset.type = 'button';
        reset.onclick = () => { input.value = row.importedScript; };
        $('rtEditFields').append(reset);
      }
    }
    message('rtEditStatus', 'Edits are saved locally, not to ADO. Defects are checked read-only; inaccessible IDs can be retained with a warning.');
    $('rtEditDialog').showModal();
  }
  $('rtEditClose').onclick = () => $('rtEditDialog').close();
  $('rtEditSave').onclick = async () => {
    const row = editingRow, token = generation, comments = $('rtEdit_comments').value,
      solution = $('rtEdit_solution').value, script = $('rtEdit_script').value;
    editingBusy = true; $('rtEditSave').disabled = true; controls();
    try {
      const defects = M.parseDefects($('rtEdit_defects').value);
      let warning = '';
      if (defects.length) {
        const validation = await request('/defects/validate', { method: 'POST', body: body({ ids: defects }) });
        const wrong = validation.defects.filter(item => item.accessible && !item.valid);
        if (wrong.length) throw new Error(`Not a Bug/Post Development Bug in this project: ${wrong.map(item => item.id).join(', ')}.`);
        const inaccessible = validation.defects.filter(item => !item.accessible);
        if (inaccessible.length) warning = ' Inaccessible IDs retained: ' + inaccessible.map(item => item.id).join(', ') + '.';
      }
      if (token !== generation) return;
      await saveRecord(row.key, { comments, solution, defects,
        scriptOverride: script === row.importedScript ? null : script });
      message('rtStatus', 'Tracker row saved locally.' + warning); $('rtEditDialog').close();
    } catch (error) { if (token === generation) message('rtEditStatus', error.message, true); }
    finally { editingBusy = false; $('rtEditSave').disabled = false; controls(); }
  };
  $('rtEditDialog').addEventListener('cancel', event => { if (editingBusy || saving) event.preventDefault(); });
  $('rtExecutionDialog').addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  function openExecution(row, stage) {
    if (urlChanged()) { message('rtStatus', 'Load the changed Test Plan URL before editing execution information.', true); return; }
    if (saving) { message('rtStatus', 'Wait for the current tracker save to finish.', true); return; }
    detailGeneration++;
    $('rtExecutionHeading').textContent = `${M.columns.find(([key]) => key === stage)[1]} - ${row.id} | ${row.configuration}`;
    $('rtExecutionList').replaceChildren(); $('rtExecutionDetail').replaceChildren();
    message('rtExecutionStatus', row.sources[stage]);
    const candidates = row.executions[stage] || [];
    for (const candidate of candidates) {
      const item = node('div', null, 'rt-candidate');
      item.append(node('p', `Run ${candidate.runId} / Result ${candidate.resultId}: ${candidate.outcome} | ${candidate.date || 'Date not recorded'} | ${candidate.tester || 'Tester not recorded'}`));
      const details = node('button', 'Execution details', 'secondary-button'); details.type = 'button';
      details.onclick = () => showDetail(candidate);
      const choose = node('button', 'Use this execution locally', 'secondary-button'); choose.type = 'button';
      choose.disabled = row.selected[stage]?.resultId === candidate.resultId;
      choose.onclick = async () => {
        choose.disabled = true;
        try {
          const selections = { ...(context.records[row.key]?.selections || {}), [stage]: { runId: candidate.runId, resultId: candidate.resultId } };
          await saveRecord(row.key, { selections });
          openExecution(normalized.find(item => item.key === row.key), stage);
          message('rtExecutionStatus', 'Execution selection saved locally. Any local override still takes precedence.');
        } catch (error) { message('rtExecutionStatus', error.message, true); choose.disabled = false; }
      };
      item.append(details, choose); $('rtExecutionList').append(item);
    }
    if (!candidates.length) $('rtExecutionList').append(node('p', 'No execution is uniquely mapped to this test point. Associate a run, or record a local outcome.'));
    if (!$('rtExecutionDialog').open) $('rtExecutionDialog').showModal();
  }
  async function showDetail(candidate) {
    const token = ++detailGeneration, contextToken = generation;
    message('rtExecutionStatus', 'Loading execution details and attachment names...');
    try {
      const data = await request(`/contexts/${context.id}/executions/${candidate.runId}/${candidate.resultId}`);
      if (token !== detailGeneration || contextToken !== generation || !$('rtExecutionDialog').open) return;
      const fields = node('dl');
      for (const [label, value] of [['Run', data.runId], ['Result', data.resultId], ['Outcome', data.outcome],
        ['Executed', data.date], ['Tester', data.tester], ['Configuration', data.configuration],
        ['Failure message', data.errorMessage], ['Stack trace', data.stackTrace]]) {
        fields.append(node('dt', label), node('dd', value || 'Not recorded'));
      }
      const anchor = node('a', 'Open execution and logs in ADO'); anchor.href = data.url; anchor.target = '_blank'; anchor.rel = 'noopener noreferrer';
      const attachments = node('ul'); for (const item of data.attachments) attachments.append(node('li', item.name));
      $('rtExecutionDetail').replaceChildren(fields, anchor, node('h4', 'Available attachments (open execution in ADO to download)'), attachments);
      message('rtExecutionStatus', 'Execution details loaded.');
    } catch (error) { if (token === detailGeneration && contextToken === generation) message('rtExecutionStatus', error.message, true); }
  }
  $('rtExecutionClose').onclick = () => { detailGeneration++; $('rtExecutionDialog').close(); };
  for (const button of exportButtons) button.onclick = async () => {
    if (exporting || saving || !loaded) return;
    exporting = true; controls(); message('rtStatus', 'Preparing tracker export...');
    const token = generation, selected = button.dataset.subset === 'all' ? M.process(normalized, {}, null) : filtered;
    try {
      const response = await fetch('/api/result-tracker/export', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: body({
        format: button.dataset.format, name: context.name, showRound3: context.showRound3, sourceBaseUrl: context.baseUrl,
        rows: selected.map(row => ({ ...Object.fromEntries(M.columns.map(([key]) => [key, row[key]])),
          title: `${row.title}\n[Configuration: ${row.configuration}; Test Point: ${row.testPointId || 'not recorded'}]` })),
      }) });
      if (!response.ok) { const data = await response.json(); throw new Error(data.error || 'Export generation failed.'); }
      const blob = await response.blob(), url = URL.createObjectURL(blob), anchor = node('a');
      const disposition = response.headers.get('Content-Disposition') || '';
      const utf8 = disposition.match(/filename\*=UTF-8''([^;]+)/i);
      const plain = disposition.match(/filename="?([^";]+)"?/i);
      anchor.download = utf8 ? decodeURIComponent(utf8[1]) : plain ? plain[1] : `Result_Tracker.${button.dataset.format}`;
      anchor.href = url; document.body.append(anchor); anchor.click(); anchor.remove(); URL.revokeObjectURL(url);
      $('rtExportMenu').open = false;
      if (token === generation) message('rtStatus', `Exported ${selected.length} rows.`);
    } catch (error) { if (token === generation) message('rtStatus', 'Export failed: ' + error.message, true); }
    finally { exporting = false; controls(); }
  };
  // Every connection attempt changes the access scope, even for the same project.
  // Discard only ADO cache; persisted cycles remain in backend storage.
  $('connectAdoButton')?.addEventListener('click', () => {
    suiteScope = null; cycles = []; reset(); renderScope();
    message('rtStatus', 'ADO connection changed. Load the Test Plan URL again.');
  });
  window.addEventListener('beforeunload', event => {
    if ($('rtEditDialog').open) { event.preventDefault(); event.returnValue = ''; }
  });
  const assignedTester = testerFilter('Assigned Tester');
  $('rtTesterFilter').append(assignedTester.element);
  render();
})();
