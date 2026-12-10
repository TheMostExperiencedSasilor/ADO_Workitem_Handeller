(() => {
  'use strict';
  const panel = document.getElementById('regressionTrackerPanel');
  if (!panel) return;
  const M = window.RegressionTrackerModel;
  const MultiFilter = window.MultiSelectFilter;
  const pageContext = window.AiPageContext;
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
      <button id="rtSync" type="button" disabled>Sync from ADO</button>
      <button id="rtImport" type="button" disabled>Import CSV Results</button>
      <label class="rt-checkbox"><input id="rtRound3" type="checkbox" disabled>Show Round 3</label>
      <div id="rtTesterFilter" class="rt-tester-filter"></div>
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
    <p id="rtCount" class="mini-status" role="status"></p>
    <div class="rt-table-wrap" tabindex="0" role="region" aria-label="Regression results">
      <table class="rt-table"><caption class="visually-hidden">Regression results, separate identities for each test point and configuration</caption>
        <thead id="rtHeaders"></thead><tbody id="rtRows"></tbody></table>
    </div>
    <div class="tc-history-pagination">
      <label>Results per page<select id="rtSize">${[10, 20, 30, 50, 100].map(size =>
        `<option${size === 20 ? ' selected' : ''}>${size}</option>`).join('')}<option value="0">All</option></select></label>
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
    <dialog id="rtSyncDialog" class="rt-dialog" aria-labelledby="rtSyncHeading">
      <h3 id="rtSyncHeading">Sync from ADO</h3>
      <p>Synchronize currently logged ADO results into the selected regression round.</p>
      <label>Destination<select id="rtSyncDestination">
        <option value="round1">1st Round Results</option><option value="round2">2nd Round Results</option>
        <option value="round3">3rd Round Results</option></select></label>
      <fieldset><legend>Existing results</legend>
        <label class="rt-checkbox"><input id="rtSyncEmpty" type="radio" name="rtSyncPolicy" checked>Only populate empty cells</label>
        <label class="rt-checkbox"><input id="rtSyncOverwrite" type="radio" name="rtSyncPolicy">Overwrite existing results</label>
      </fieldset>
      <p id="rtSyncStatus" class="rt-acquisition-summary" role="status" aria-live="polite"></p>
      <div class="rt-controls">
        <button id="rtSyncClose" type="button" class="secondary-button">Cancel</button>
        <button id="rtSyncSave" type="button">Sync Results</button>
      </div>
    </dialog>
    <dialog id="rtImportDialog" class="rt-dialog rt-import-dialog" aria-labelledby="rtImportHeading">
      <h3 id="rtImportHeading">Import CSV Results</h3>
      <div id="rtCsvDrop" class="rt-csv-drop">Drag and drop CSV files here
        <button id="rtCsvBrowse" type="button" class="secondary-button">Browse Files</button>
        <input id="rtCsvFiles" type="file" accept=".csv,text/csv" multiple hidden>
      </div>
      <h4>Uploaded files</h4><div id="rtCsvList" class="rt-csv-list"></div>
      <p id="rtCsvSelected"></p>
      <div class="rt-controls">
        <label>Destination<select id="rtCsvDestination">
          <option value="round1">1st Round Results</option><option value="round2">2nd Round Results</option>
          <option value="round3">3rd Round Results</option><option value="single">Single Run</option>
          <option value="manual">Manual Run</option></select></label>
        <label>Existing results<select id="rtCsvPolicy"><option value="empty">Only populate empty cells</option>
          <option value="overwrite">Overwrite existing results</option></select></label>
      </div>
      <p id="rtCsvStatus" class="rt-acquisition-summary" role="status" aria-live="polite"></p>
      <h4>Validation Summary</h4><p id="rtCsvSummary" class="rt-acquisition-summary"></p>
      <label>Preview filter<select id="rtCsvFilter">
        ${['All', 'Matched', 'Unmatched', 'Invalid', 'Duplicate', 'Conflicting duplicate',
          'Ambiguous configuration', 'Existing result conflict'].map(value => `<option>${value}</option>`).join('')}
      </select></label>
      <div class="rt-csv-preview"><table><thead><tr><th>Test Case ID</th><th>Result</th>
        <th>Execution Time</th><th>Match Status / Validation</th></tr></thead><tbody id="rtCsvRows"></tbody></table></div>
      <div class="rt-controls"><button id="rtCsvClose" type="button" class="secondary-button">Close</button>
        <button id="rtCsvLog" type="button" disabled>Log Results</button></div>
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
  let dataError = false, statistics = null, pagination = null, roundOutcomes = null;
  let effectiveFilters = {}, effectiveSort = null, adoSessionGeneration;
  let editingBusy = false;
  let outcomeEditors = [];
  let suiteScope = null, cycles = [], requestedUrl = '';
  let csvFiles = [], selectedFile = null, csvButtons = [], previewSource = null, previewFilter = null;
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
    const count = $('rtCount');
    const countLabel = loaded && statistics ? pageContext.countText(statistics) : busy ? 'Loading test cases…'
      : dataError ? 'Test cases unavailable' : suiteScope ? 'Choose a regression cycle' : 'No test suite loaded';
    if (count.textContent !== countLabel) count.textContent = countLabel;
    pageContext.notify();
    $('rtSuiteUrl').disabled = saving;
    $('rtLoadSuiteButton').disabled = saving || (busy && $('rtSuiteUrl').value.trim() === requestedUrl);
    $('rtManageCycles').disabled = !suiteScope || busy || saving || urlChanged();
    $('rtRefresh').disabled = !context || busy || saving || urlChanged();
    $('rtSync').disabled = $('rtImport').disabled = !loaded || busy || saving || urlChanged();
    for (const id of ['rtSyncSave', 'rtSyncClose', 'rtSyncDestination', 'rtSyncEmpty', 'rtSyncOverwrite',
      'rtCsvClose', 'rtCsvBrowse', 'rtCsvFiles']) $(id).disabled = saving;
    for (const id of ['rtCsvDestination', 'rtCsvPolicy']) $(id).disabled = saving || !selectedFile || selectedFile.logged;
    $('rtCsvLog').disabled = saving || busy || !loaded || urlChanged() || !selectedFile
      || selectedFile.status !== 'Ready' || !selectedFile.validation?.summary.eligible || selectedFile.logged;
    for (const button of csvButtons) button.disabled = saving;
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
    dataError = false; effectiveFilters = {}; effectiveSort = null;
    statistics = pagination = roundOutcomes = null;
    clearFilters(); refreshFilterOptions(); sort = null; detailGeneration++;
    csvFiles = []; selectedFile = null;
    for (const id of ['rtEditDialog', 'rtExecutionDialog', 'rtNewDialog', 'rtSyncDialog', 'rtImportDialog']) $(id).close();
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
      suiteScope = { planId: data.planId, planName: data.planName, suiteId: data.suiteId, suiteName: data.suiteName, url };
      adoSessionGeneration = data.sessionGeneration;
      cycles = data.contexts;
      const selected = cycles.find(cycle => cycle.id === previousId) || (cycles.length === 1 ? cycles[0] : null);
      if (selected) { context = selected; loadMappings(); renderScope(); await refresh(token); }
      else { renderScope(); message('rtStatus', 'Suite loaded. Choose a saved regression cycle.'); openCycles(); }
    } catch (error) {
      if (token === generation) { dataError = true; message('rtStatus', error.message, true); }
    } finally { if (token === generation) { busy = false; controls(); } }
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
    } catch (error) {
      if (token === generation) { dataError = true; message('rtStatus', error.message, true); }
    } finally { if (token === generation) { busy = false; controls(); } }
  }
  async function refresh(token = ++generation) {
    if (!context) return;
    busy = true; loaded = false; dataError = false; adoRows = []; normalized = []; filtered = []; render();
    $('rtWarnings').hidden = true;
    message('rtStatus', 'Loading test suite metadata and saved snapshots (preserving legacy results on first load)...');
    try {
      const data = await request(`/contexts/${context.id}/data`);
      if (token !== generation) return;
      context = { ...data.context, baseUrl: data.baseUrl };
      adoSessionGeneration = data.sessionGeneration ?? adoSessionGeneration;
      adoRows = data.rows; loaded = true; loadMappings(); renderScope(); recompute();
      $('rtWarningList').replaceChildren(...data.warnings.map(text => node('li', text)));
      $('rtWarnings').hidden = !data.warnings.length;
      message('rtStatus', adoRows.length ? 'Tracker loaded. Investigation information is saved locally.' : 'This suite contains no test cases.');
    } catch (error) {
      if (token === generation) { dataError = true; loaded = false; message('rtStatus', 'ADO retrieval failed: ' + error.message, true); }
    }
    finally { if (token === generation) { busy = false; controls(); } }
  }
  $('rtRefresh').onclick = () => refresh();
  const destinationLabel = stage => M.columns.find(([key]) => key === stage)[1];
  function resultSummary(summary) {
    const groups = [
      [['records', 'Records / points retrieved'], ['valid', 'Valid'], ['matched', 'Matched']],
      [['eligible', 'Eligible / updated'], ['preserved', 'Existing results preserved'], ['existingConflicts', 'Existing conflicts']],
      [['unmatched', 'Unmatched'], ['invalid', 'Invalid'], ['unknown', 'Unknown outcomes']],
      [['duplicates', 'Duplicates'], ['conflictingDuplicates', 'Conflicting duplicates'], ['ambiguous', 'Ambiguous configurations']],
      [['unexecuted', 'Unexecuted points skipped'], ['timestampWarnings', 'Timestamp warnings']],
    ];
    return groups.map(group => group.map(([key, label]) => `${label}: ${summary[key] || 0}`).join(' | ')).join('\n');
  }
  function acquisitionPayload(destination, policy) {
    return { planId: context.planId, suiteId: context.suiteId, revision: context.revision, destination, policy };
  }
  async function acquire(path, payload) {
    if (saving || busy || !loaded || urlChanged()) throw new Error('Load a cycle and wait for the current operation to finish.');
    const id = context.id, token = generation;
    saving = true; controls();
    try {
      const data = await request(`/contexts/${id}/${path}`, { method: 'POST', body: body(payload) });
      if (token !== generation || context?.id !== id) throw new Error('Connection changed. Reload the original cycle to check its saved results.');
      context = { ...data.context, baseUrl: context.baseUrl };
      loadMappings(); recompute(); renderScope();
      return data;
    } finally { saving = false; controls(); }
  }
  $('rtSync').onclick = () => {
    $('rtSyncDestination').value = 'round1';
    $('rtSyncEmpty').checked = true; $('rtSyncOverwrite').checked = false;
    message('rtSyncStatus', 'Only the selected round will change. Results are saved locally, not published to ADO.');
    $('rtSyncDialog').showModal();
  };
  $('rtSyncClose').onclick = () => $('rtSyncDialog').close();
  $('rtSyncSave').onclick = async () => {
    if (saving) return;
    const token = generation, destination = $('rtSyncDestination').value;
    message('rtSyncStatus', 'Retrieving current ADO outcomes and saving regression results...');
    try {
      const data = await acquire('sync', acquisitionPayload(destination, $('rtSyncOverwrite').checked ? 'overwrite' : 'empty'));
      const text = `Synchronization completed.\nDestination: ${destinationLabel(destination)}\n${resultSummary(data.summary)}`
        + (data.warnings?.length ? '\n' + data.warnings.join('\n') : '');
      message('rtSyncStatus', text); message('rtStatus', text);
      await revalidateFiles();
    } catch (error) { if (token === generation) message('rtSyncStatus', error.message, true); }
  };
  for (const id of ['rtSyncDialog', 'rtImportDialog']) {
    $(id).addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  }
  function renderCsv() {
    $('rtCsvList').replaceChildren(); csvButtons = [];
    for (const file of csvFiles) {
      const entry = node('div', null, 'rt-csv-entry');
      const choose = node('button', `${file.name} | ${file.validation?.summary.records ?? '?'} records | ${file.status}`, 'secondary-button');
      choose.type = 'button'; choose.disabled = saving;
      choose.setAttribute('aria-pressed', String(file === selectedFile));
      choose.onclick = () => { if (saving) return; selectedFile = file; $('rtCsvFilter').value = 'All'; renderCsv(); };
      const remove = node('button', 'Remove', 'secondary-button');
      remove.type = 'button'; remove.disabled = saving || file.status === 'Parsing';
      remove.setAttribute('aria-label', `Remove ${file.name}`);
      remove.onclick = () => {
        if (saving || file.status === 'Parsing') return;
        csvFiles = csvFiles.filter(item => item !== file);
        if (selectedFile === file) selectedFile = csvFiles[0] || null;
        renderCsv();
      };
      csvButtons.push(choose, remove);
      entry.append(choose, remove); $('rtCsvList').append(entry);
    }
    $('rtCsvSelected').textContent = selectedFile ? `Selected file: ${selectedFile.name}` : 'Select CSV files to review. Uploading does not log results.';
    $('rtCsvDestination').value = selectedFile?.destination || 'round1';
    $('rtCsvPolicy').value = selectedFile?.policy || 'empty';
    message('rtCsvStatus', selectedFile?.message || '', selectedFile?.error || selectedFile?.status === 'Error');
    $('rtCsvSummary').textContent = selectedFile?.validation ? resultSummary(selectedFile.validation.summary) : '';
    const preview = selectedFile?.validation?.preview || null, filter = $('rtCsvFilter').value || 'All';
    if (previewSource !== preview || previewFilter !== filter) {
      previewSource = preview; previewFilter = filter;
      const rows = (preview || []).filter(item => filter === 'All' || item.status === filter);
      const fragment = document.createDocumentFragment();
      for (const item of rows) {
        const row = node('tr');
        row.append(...[item.id ?? item.rawId, item.outcome ?? item.rawOutcome, item.date || '-',
          [item.status, ...(item.issues || []), item.timestampWarning].filter(Boolean).join('; ')].map(text => node('td', text)));
        fragment.append(row);
      }
      $('rtCsvRows').replaceChildren(fragment);
    }
    controls();
  }
  async function validateFile(file) {
    if (!file.content || file.logged) return;
    const token = generation, version = file.version = (file.version || 0) + 1;
    file.status = 'Parsing'; file.message = 'Validating CSV records against the loaded suite...';
    renderCsv();
    try {
      const validation = await request(`/contexts/${context.id}/csv/preview`, { method: 'POST', body: body({
        ...acquisitionPayload(file.destination, file.policy), filename: file.name, content: file.content,
      }) });
      if (token !== generation || version !== file.version || !csvFiles.includes(file)) return;
      file.validation = validation; file.status = 'Ready'; file.error = false; file.message = 'Review this file, then click Log Results.';
    } catch (error) {
      if (token !== generation || version !== file.version) return;
      file.status = 'Error'; file.message = error.message; file.validation = null;
    }
    renderCsv();
  }
  async function stageFiles(files) {
    if (saving || !loaded || urlChanged()) return;
    const token = generation;
    const added = [...files].map(file => {
      const item = { name: file.name, destination: /second[\s_-]*round|round[\s_-]*2/i.test(file.name)
        ? 'round2' : /third[\s_-]*round|round[\s_-]*3/i.test(file.name) ? 'round3' : 'round1',
      policy: 'empty', status: 'Parsing', content: null, validation: null, logged: false, message: 'Reading UTF-8 CSV...' };
      csvFiles.push(item); return { file, item };
    });
    selectedFile ||= added[0]?.item || null; renderCsv();
    await Promise.all(added.map(async ({ file, item }) => {
      try {
        if (!/\.csv$/i.test(file.name)) throw new Error('Select a CSV file.');
        if (file.size > 10 * 1024 * 1024) throw new Error('CSV files must be at most 10 MiB.');
        item.content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
        if (token !== generation) return;
        if (!item.content.trim()) throw new Error('CSV contains no data records.');
        await validateFile(item);
      } catch (error) {
        if (token !== generation) return;
        item.status = 'Error'; item.message = error.message; renderCsv();
      }
    }));
  }
  async function revalidateFiles() {
    await Promise.all(csvFiles.filter(file => !file.logged && file.content && file.status !== 'Error').map(validateFile));
  }
  $('rtImport').onclick = () => { renderCsv(); $('rtImportDialog').showModal(); };
  $('rtCsvBrowse').onclick = () => $('rtCsvFiles').click();
  $('rtCsvFiles').onchange = async () => { await stageFiles($('rtCsvFiles').files); $('rtCsvFiles').value = ''; };
  $('rtCsvDrop').addEventListener('dragover', event => { event.preventDefault(); });
  $('rtCsvDrop').addEventListener('drop', event => { event.preventDefault(); return stageFiles(event.dataTransfer.files); });
  $('rtCsvDestination').onchange = () => {
    if (!selectedFile || selectedFile.logged || saving) return;
    selectedFile.destination = $('rtCsvDestination').value; return validateFile(selectedFile);
  };
  $('rtCsvPolicy').onchange = () => {
    if (!selectedFile || selectedFile.logged || saving) return;
    selectedFile.policy = $('rtCsvPolicy').value; return validateFile(selectedFile);
  };
  $('rtCsvFilter').onchange = renderCsv;
  $('rtCsvClose').onclick = () => $('rtImportDialog').close();
  $('rtCsvLog').onclick = async () => {
    const file = selectedFile, token = generation;
    if (!file || file.logged || file.status !== 'Ready' || saving) return;
    file.status = 'Logging'; file.error = false; file.message = 'Revalidating and saving this CSV only...'; renderCsv();
    try {
      const data = await acquire('csv/log', { ...acquisitionPayload(file.destination, file.policy),
        filename: file.name, content: file.content });
      file.validation = data; file.logged = true;
      const warnings = ['preserved', 'unmatched', 'invalid', 'unknown', 'duplicates', 'ambiguous', 'timestampWarnings'];
      file.status = warnings.some(key => data.summary[key]) ? 'Logged with warnings' : 'Logged';
      file.message = `CSV results logged successfully.\nFile: ${file.name}\nDestination: ${destinationLabel(file.destination)}\nResults logged: ${data.summary.eligible} | Existing results preserved: ${data.summary.preserved || 0}`;
      message('rtStatus', file.message);
      await revalidateFiles();
    } catch (error) {
      if (token !== generation) return;
      file.status = 'Ready'; file.error = true; file.message = `Logging failed: ${error.message}`;
      message('rtStatus', file.message, true);
    }
    if (token === generation) renderCsv();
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
    refreshFilterOptions();
    applyView();
  }
  function applyView() {
    const active = { ...filters };
    for (const [key, control] of categoricalFilters) {
      const values = control.activeValues();
      if (values.size) active[key] = { values };
    }
    if (!context?.showRound3) delete active.round3;
    effectiveFilters = active;
    effectiveSort = sort?.key === 'round3' && !context?.showRound3 ? null : sort;
    filtered = M.process(normalized, effectiveFilters, effectiveSort);
    statistics = pageContext.caseCounts(normalized, filtered, row => row.id);
    render();
  }
  function resort() { page = 1; applyView(); }
  function renderRoundSummary() {
    const counts = M.roundOutcomeCounts(normalized);
    const stages = M.roundStages.filter(stage => stage !== 'round3' || context?.showRound3);
    roundOutcomes = Object.fromEntries(stages.map(stage => [stage, counts[stage]]));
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
      Timeout: 'rt-timeout', 'In Progress': 'rt-progress', 'Not Executed': 'rt-neutral' })[value] || 'rt-neutral';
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
      const categorical = categoricalFilters.get(key);
      const filter = categorical ? null : textFilter(key, label);
      cell.append(heading);
      cell.append(categorical?.trigger || filter.element);
      headerCells.set(key, { cell, sortButton, label, filter });
    }
    if (columns.length !== visibleColumns.length) {
      if (!context?.showRound3) categoricalFilters.get('round3').close();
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
    // An affected cell can display its saved outcome even when it cannot be chosen.
    // The empty value also distinguishes a snapshot from an explicit local override.
    const current = override && M.editableOutcomes.includes(override) ? override : '';
    if (!current) {
      const saved = new Option(row[stage], '');
      saved.hidden = true;
      saved.disabled = true;
      select.add(saved);
    }
    for (const value of M.editableOutcomes) select.add(new Option(value, value));
    select.value = current;

    const restore = override ? node('button', 'Clear local override', 'rt-cell rt-execution-details') : null;
    async function persist(value, control) {
      if (saving || busy || urlChanged() || !context) {
        select.value = current;
        return;
      }
      const token = generation;
      const hadFocus = document.activeElement === control;
      const overrides = { ...(context.records[row.key]?.overrides || {}) };
      if (value) overrides[stage] = value;
      else delete overrides[stage];
      try {
        await saveRecord(row.key, { overrides });
        message('rtStatus', value ? `${identity} saved as ${value}.` : `Local override cleared for ${identity}.`);
      } catch (error) {
        select.value = current;
        if (token === generation) message('rtStatus', error.message, true);
      } finally {
        if (token === generation && hadFocus && document.activeElement === document.body) {
          $(select.id)?.focus({ preventScroll: true });
        }
      }
    }
    select.onchange = () => {
      if (M.editableOutcomes.includes(select.value) && select.value !== current) return persist(select.value, select);
      select.value = current;
    };
    outcomeEditors.push(select);
    cell.append(select, source);
    if (restore) {
      restore.type = 'button';
      restore.setAttribute('aria-label', `Clear local override for ${identity}`);
      restore.onclick = () => persist('', restore);
      outcomeEditors.push(restore);
      cell.append(restore);
    }
    if (row.executions[stage]?.length) {
      const details = node('button', 'Details', 'rt-cell rt-execution-details');
      details.type = 'button';
      details.setAttribute('aria-label', `Execution details for ${identity}`);
      details.onclick = () => openExecution(row, stage);
      cell.append(details);
    }
  }

  function render() {
    renderRoundSummary();
    const columns = M.columns.filter(([key]) => key !== 'round3' || context?.showRound3);
    renderHeaders(columns);
    const result = M.page(filtered, page, pageSize()); page = result.current;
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
    pagination = {
      currentPage: result.total ? page : 0, pageSize: pageSize(), totalPages: result.total,
      visibleTestCases: new Set(result.rows.map(row => row.id)).size, visibleTestPoints: result.rows.length,
    };
    $('rtPageInfo').textContent = `Page ${result.total ? page : 0} of ${result.total}`;
    $('rtPage').value = result.total ? page : ''; $('rtPage').max = result.total;
    $('rtFirst').disabled = $('rtPrev').disabled = page <= 1;
    $('rtNext').disabled = $('rtLast').disabled = page >= result.total;
    $('rtGo').disabled = !result.total; $('rtPageError').textContent = '';
    controls();
  }
  function go(value) { page = value; render(); }
  $('rtFirst').onclick = () => go(1); $('rtPrev').onclick = () => go(page - 1);
  const pageSize = () => Number($('rtSize').value) || Math.max(1, filtered.length);
  $('rtNext').onclick = () => go(page + 1); $('rtLast').onclick = () => go(Math.ceil(filtered.length / pageSize()));
  $('rtSize').onchange = () => go(1);
  function typedPage() {
    const value = Number($('rtPage').value), total = Math.ceil(filtered.length / pageSize());
    if (!Number.isInteger(value) || value < 1 || value > total) { $('rtPageError').textContent = 'Enter an available whole page number.'; return; }
    go(value);
  }
  $('rtGo').onclick = typedPage; $('rtPage').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); typedPage(); } };
  function clearFilters() {
    filters = {};
    for (const control of categoricalFilters.values()) control.clear();
  }
  $('rtClear').onclick = () => { clearFilters(); resort(); };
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

  function refreshFilterOptions() {
    const names = MultiFilter.testerOptions(normalized, row => row.testerKey, row => row.tester);
    assignedTester.setOptions(names);
    for (const stage of M.stages) {
      categoricalFilters.get(stage).setOptions(M.outcomeOptions(normalized, stage));
    }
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
    if (!candidates.length) $('rtExecutionList').append(node('p', 'No legacy execution is saved for this point. Sync from ADO, import CSV, or record a local outcome.'));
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
  const clearTrackerScope = () => {
    suiteScope = null; adoSessionGeneration = undefined; cycles = []; reset(); renderScope();
    message('rtStatus', 'ADO connection changed. Load the Test Plan URL again.');
  };
  $('connectAdoButton')?.addEventListener('click', clearTrackerScope);
  window.addEventListener('ado-connection-changed', event => {
    if (!event.detail.connected && (suiteScope || busy)) clearTrackerScope();
  });
  window.addEventListener('beforeunload', event => {
    if ($('rtEditDialog').open) { event.preventDefault(); event.returnValue = ''; }
  });
  const assignedTester = MultiFilter.create({ id: 'rtFilter-tester', label: 'Filter Assigned Tester',
    allLabel: 'All testers', searchPlaceholder: 'Search testers...', onChange: resort });
  const testerLabel = node('label', 'Assigned Tester');
  testerLabel.htmlFor = assignedTester.trigger.id;
  $('rtTesterFilter').append(testerLabel, assignedTester.trigger);

  const categoricalFilters = new Map([['tester', assignedTester]]);
  for (const [key, label] of M.columns) {
    if (!M.stages.includes(key)) continue;
    categoricalFilters.set(key, MultiFilter.create({
      id: `rtFilter-${key}`, label: `Filter ${label}`, allLabel: 'All statuses', onChange: resort,
    }));
  }
  pageContext.register('regressionTrackerPanel', () => {
    const dataState = loaded ? 'loaded' : busy ? 'loading' : dataError ? 'error'
      : suiteScope ? 'awaitingCycle' : 'unloaded';
    const snapshot = { dataState, datasetKey: generation, adoSessionGeneration };
    if (dataState === 'awaitingCycle' || dataState === 'loaded') {
      snapshot.testPlan = { id: suiteScope.planId, name: suiteScope.planName };
      snapshot.testSuite = { id: suiteScope.suiteId, name: suiteScope.suiteName };
    }
    if (dataState !== 'loaded') return snapshot;
    const active = {};
    for (const [key, filter] of Object.entries(effectiveFilters)) {
      if (filter.values) active[key] = pageContext.limitList('values', categoricalFilters.get(key).activeLabels(), 12);
      else if (filter.text.trim() || !['contains', 'exact'].includes(filter.mode)) {
        active[key] = { text: filter.text.trim(), mode: filter.mode };
      }
    }
    const { visibleTestCases, visibleTestPoints, ...pages } = pagination;
    return {
      ...snapshot,
      regressionCycle: { name: context.name },
      statistics: { ...statistics, visibleTestCases, visibleTestPoints, outcomeScope: 'all test points' },
      pagination: pages, roundOutcomes, filters: active, sorting: effectiveSort,
    };
  });
  refreshFilterOptions();
  render();
})();
