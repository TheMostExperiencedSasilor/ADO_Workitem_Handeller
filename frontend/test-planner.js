(() => {
  'use strict';

  if (window.__testPlannerInitialized) return;
  window.__testPlannerInitialized = true;

  const CONFIG = {
    project: 'AspenHYSYS',
    namespace: 'TestCases',
    productClass: 'ProductTestCase',
    sampleClass: 'ClassSampleTest',
    solutionValue: null,
    outputFileName: 'Playlist.playlist',
  };

  const state = {
    planId: null,
    suiteId: null,
    suiteName: null,
    planName: null,
    dataState: 'unloaded',
    datasetRevision: 0,
    statistics: null,
    rows: [],
    visibleRows: [],
    selectedIds: new Set(),
    selectionMode: false,
    generatedPlaylist: '',
    generatedMeta: null,
    rowHeights: new Map(),
    columnWidths: [145, 560, 155, 200, 230, 240, 220],
    adoConnected: null,
    assignmentRunning: false,
    loadedSuiteUrl: null,
    verifiedIdentity: null,
    verifiedEmail: '',
    sessionGeneration: null,
    connectedGeneration: null,
  };

  const recentTesters = new Map();
  let verificationRequestSequence = 0;
  let retryAssignment = null;
  let connectionCheckSequence = 0;

  const plannerTab = document.querySelector('#testResultsPlannerTab');
  const plannerPanel = document.querySelector('#testResultsPlannerPanel');
  if (!plannerTab || !plannerPanel) return;

  const normalize = (value) => String(value ?? '').trim().toLowerCase().replace(/[^a-z0-9]/g, '');

  const requestJson = async (path, options = {}) => {
    const response = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || data.message || `Request failed: ${response.status}`);
    return data;
  };

  const escapeXmlValue = (value) => String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

  const testMethodName = (id) => {
    const text = String(id ?? '').trim();
    return /^VSTS[A-Za-z0-9]+$/i.test(text) ? text : `VSTS${text.replace(/\D/g, '')}`;
  };

  const isSampleTitle = (title) => /samples/i.test(String(title || ''));

  const plannerStatus = (outcome) => {
    const value = String(outcome || '').trim().toLowerCase();
    if (value === 'passed') return 'Passed';
    if (value === 'failed') return 'Failed';
    return 'Active';
  };

  const fieldValueFromFields = (fields, fieldName, exact = false, missingValue = '') => {
    const normalizedName = normalize(fieldName);
    for (const [referenceName, value] of Object.entries(fields || {})) {
      const tail = referenceName.split('.').pop() || referenceName;
      const normalizedTail = normalize(tail);
      const normalizedFull = normalize(referenceName);
      if (normalizedTail !== normalizedName && (exact || !normalizedFull.includes(normalizedName))) continue;
      if (value == null) return '';
      if (typeof value === 'object') return String(value.displayName || value.name || value.value || '');
      return String(value);
    }
    return missingValue;
  };

  const productAreaFromFields = (fields) => fieldValueFromFields(fields, 'Product Area');
  const automationTestToolFromFields = (fields) => fieldValueFromFields(fields, 'Automation Test Tool');
  const automationScriptNameFromFields = (fields) =>
    fieldValueFromFields(fields, 'Automation Script Name', true, null)
    ?? fieldValueFromFields(fields, 'Script Name', true, null)
    ?? fieldValueFromFields(fields, 'Automation Script', true, null)
    ?? fieldValueFromFields(fields, 'Automated Test Name', true);

  const buildTestRule = (methodName, className, indent) => {
    const fqn = `${CONFIG.namespace}.${className}.${methodName}`;
    return [
      `${indent}<Rule Match="All">`,
      `${indent}  <Property Name="TestWithNormalizedFullyQualifiedName" Value="${escapeXmlValue(fqn)}" />`,
      `${indent}  <Rule Match="Any">`,
      `${indent}    <Property Name="DisplayName" Value="${escapeXmlValue(methodName)}" />`,
      `${indent}  </Rule>`,
      `${indent}</Rule>`,
    ];
  };

  const buildClassRule = (items, className, indent) => {
    const lines = [
      `${indent}<Rule Match="All">`,
      `${indent}  <Property Name="Class" Value="${escapeXmlValue(className)}" />`,
      `${indent}  <Rule Match="Any">`,
    ];
    items.forEach((item) => lines.push(...buildTestRule(item.methodName, className, `${indent}    `)));
    lines.push(`${indent}  </Rule>`, `${indent}</Rule>`);
    return lines;
  };

  const buildUftPlaylistXml = (rows) => {
    const unique = new Map();
    rows.forEach((row) => {
      const methodName = testMethodName(row.testCaseId);
      if (!methodName || methodName === 'VSTS') return;
      const key = methodName.toLowerCase();
      if (!unique.has(key)) unique.set(key, { ...row, methodName, sample: isSampleTitle(row.title) });
    });

    const items = [...unique.values()];
    const normal = items.filter((item) => !item.sample);
    const samples = items.filter((item) => item.sample);
    const lines = [
      '<Playlist Version="2.0">',
      '  <Rule Name="Includes" Match="Any">',
      '    <Rule Match="All">',
    ];

    if (CONFIG.solutionValue) lines.push(`      <Property Name="Solution" Value="${escapeXmlValue(CONFIG.solutionValue)}" />`);
    else lines.push('      <Property Name="Solution" />');

    lines.push(
      '      <Rule Match="Any">',
      '        <Rule Match="All">',
      `          <Property Name="Project" Value="${escapeXmlValue(CONFIG.project)}" />`,
      '          <Rule Match="Any">',
      '            <Rule Match="All">',
      `              <Property Name="Namespace" Value="${escapeXmlValue(CONFIG.namespace)}" />`,
      '              <Rule Match="Any">',
    );

    if (normal.length) lines.push(...buildClassRule(normal, CONFIG.productClass, '                '));
    if (samples.length) lines.push(...buildClassRule(samples, CONFIG.sampleClass, '                '));

    lines.push(
      '              </Rule>',
      '            </Rule>',
      '          </Rule>',
      '        </Rule>',
      '      </Rule>',
      '    </Rule>',
      '  </Rule>',
      '</Playlist>',
    );

    return {
      xml: lines.join('\r\n') + '\r\n',
      total: items.length,
      normal: normal.length,
      samples: samples.length,
    };
  };

  plannerPanel.innerHTML = `
    <div class="test-planner-heading">
      <div>
        <h2>Test Planner</h2>
        <p>Review Execute-page planning data, select test cases, and generate a Visual Studio playlist.</p>
      </div>
      <span class="mini-status">Planning workspace</span>
    </div>

    <form id="plannerSuiteForm" class="planner-suite-form">
      <label for="plannerTestPlanUrl">Azure DevOps Test Plan URL</label>
      <input id="plannerTestPlanUrl" type="text"
             placeholder="https://dev.azure.com/.../_testPlans/execute?planId=83602&amp;suiteId=106867" required>
      <button id="plannerLoadSuiteButton" type="submit">Load Test Suite</button>
    </form>
    <p id="plannerSuiteStatus" class="mini-status" role="status" aria-live="polite">The suite URL is shared with Summary, Result Logger, and Charts.</p>

    <div id="plannerResults" hidden>
      <div id="plannerSummary" class="test-suite-summary"></div>

      <div class="planner-action-row">
        <button id="plannerSelectModeButton" type="button" class="secondary-button" aria-pressed="false">Select Test Cases</button>
        <button id="plannerSelectAllButton" type="button" class="secondary-button" disabled>Select All</button>
        <button id="plannerUnselectAllButton" type="button" class="secondary-button" disabled>Unselect All</button>
        <div class="planner-playlist-controls">
          <select id="plannerPlaylistFramework" aria-label="Automation framework">
            <option value="uft">UFT Developer</option>
            <option value="silk4net">Silk4Net</option>
          </select>
          <button id="plannerGeneratePlaylistButton" type="button" disabled>Generate Playlist</button>
        </div>
        <button id="plannerAssignTesterButton" type="button" class="secondary-button" disabled>
          <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <path d="M15 20v-2a4 4 0 0 0-4-4H7a4 4 0 0 0-4 4v2M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm11 2v6m-3-3h6"/>
          </svg>
          Assign Tester
        </button>
        <span id="plannerSelectedCount" class="planner-selected-count">0 selected</span>
      </div>

      <div id="silk4netPlaylistValidation" class="playlist-validation" hidden>
        <p id="silk4netPlaylistWarning" role="status"></p>
        <ul id="silk4netPlaylistExclusions"></ul>
        <label id="silk4netPlaylistAcknowledgment" hidden>
          <input id="silk4netAcceptExclusions" type="checkbox">
          Exclude the listed test cases, then select Generate Playlist.
        </label>
      </div>

      <div id="playlistProgressPanel" class="playlist-progress-panel" hidden>
        <div class="playlist-progress-heading">
          <strong>Generating UFT playlist</strong>
          <span id="playlistProgressText">0%</span>
        </div>
        <progress id="playlistProgress" max="100" value="0"></progress>
      </div>

      <div id="playlistReadyPanel" class="playlist-ready-panel" hidden>
        <span id="playlistReadyMessage"></span>
        <button id="openPlaylistPreviewButton" type="button" class="secondary-button">Open Preview</button>
      </div>

      <p class="mini-status planner-hint">Filters sit directly beneath each header. Select All / Unselect All act on the currently filtered rows.</p>
      <div class="planner-table-tools">
        <div>
          <button id="plannerClearFiltersButton" type="button" class="secondary-button">Clear Filters</button>
          <button id="plannerResetSizesButton" type="button" class="secondary-button">Reset Table Size</button>
        </div>
        <span id="plannerFilterStatusText" class="mini-status" role="status"></span>
      </div>

      <div class="test-suite-table-wrap planner-table-wrap" tabindex="0" role="region" aria-label="Test planner table">
        <table id="plannerTable" class="test-suite-table planner-table">
          <caption>Current Execute-page planning data</caption>
          <colgroup id="plannerColumns"><col class="planner-selection-col"><col><col><col><col><col><col><col></colgroup>
          <thead>
            <tr class="planner-header-row">
              <th class="planner-selection-cell" scope="col" aria-label="Select"></th>
              <th scope="col" data-planner-column="0" data-label="Test Case ID">Test Case ID</th>
              <th scope="col" data-planner-column="1" data-label="Title">Title</th>
              <th scope="col" data-planner-column="2" data-label="Status">Status</th>
              <th scope="col" data-planner-column="3" data-label="Product Family">Product Family</th>
              <th scope="col" data-planner-column="4" data-label="Product Area">Product Area</th>
              <th scope="col" data-planner-column="5" data-label="Current Tester">Current Tester</th>
              <th scope="col" data-planner-column="6" data-label="Automation Test Tool">Automation Test Tool</th>
            </tr>
            <tr class="planner-filter-row">
              <th class="planner-selection-cell"></th>
              <th><input id="plannerFilterId" type="search" aria-label="Filter Test Case ID" placeholder="Filter ID"></th>
              <th><input id="plannerFilterTitle" type="search" aria-label="Filter Title" placeholder="Filter title"></th>
              <th><div id="plannerFilterStatusSlot"></div></th>
              <th><div id="plannerFilterProductFamilySlot"></div></th>
              <th><div id="plannerFilterProductAreaSlot"></div></th>
              <th><div id="plannerFilterTesterSlot"></div></th>
              <th><div id="plannerFilterAutomationTestToolSlot"></div></th>
            </tr>
          </thead>
          <tbody id="plannerRows"></tbody>
        </table>
      </div>
    </div>

    <dialog id="assignTesterDialog" class="assign-tester-dialog" aria-labelledby="assignTesterTitle">
      <div class="assign-tester-card">
        <div class="assign-tester-heading">
          <div>
            <h3 id="assignTesterTitle">Assign Tester</h3>
            <p id="assignTesterPlanInfo" class="mini-status"></p>
          </div>
          <button id="assignTesterCloseButton" type="button" class="secondary-button" aria-label="Close Assign Tester">Close</button>
        </div>
        <div id="assignTesterSelectionInfo" class="assign-tester-selection"></div>
        <label for="assignTesterRecent">Recently used testers</label>
        <select id="assignTesterRecent" class="assign-tester-recent">
          <option value="">Recently used testers</option>
        </select>
        <label for="assignTesterEmail">Tester Email Address</label>
        <input id="assignTesterEmail" type="email" autocomplete="email" placeholder="Enter tester's email address">
        <div class="assign-tester-verify-row">
          <button id="assignTesterVerifyButton" type="button" class="secondary-button" disabled>Verify</button>
          <span id="assignTesterVerifyStatus" class="mini-status" role="status" aria-live="polite"></span>
        </div>
        <div id="assignTesterIdentity" class="assign-tester-identity" hidden></div>
        <div id="assignTesterProgressPanel" class="assign-tester-progress" hidden>
          <progress id="assignTesterProgress" max="100" value="0"></progress>
          <span id="assignTesterProgressText" role="status" aria-live="polite"></span>
        </div>
        <p id="assignTesterResult" class="assign-tester-result" role="status" aria-live="polite"></p>
        <div class="assign-tester-actions">
          <button id="assignTesterCancelButton" type="button" class="secondary-button">Cancel</button>
          <button id="assignTesterRetryButton" type="button" class="secondary-button" hidden>Retry unresolved</button>
          <button id="assignTesterConfirmButton" type="button" disabled>Confirm Assignment</button>
        </div>
      </div>
    </dialog>

    <dialog id="playlistPreviewDialog" class="playlist-preview-dialog">
      <form method="dialog" class="playlist-preview-card">
        <div class="playlist-preview-heading">
          <div>
            <h3 id="playlistPreviewHeading">UFT Playlist Preview</h3>
            <p id="playlistPreviewMeta" class="mini-status"></p>
          </div>
          <button type="submit" value="cancel" class="secondary-button">Close</button>
        </div>
        <pre id="playlistPreviewText" class="playlist-preview-text" tabindex="0"></pre>
        <div class="playlist-preview-actions">
          <button id="exportPlaylistButton" type="button">Export Playlist</button>
          <span id="playlistExportStatus" class="mini-status" role="status" aria-live="polite"></span>
        </div>
      </form>
    </dialog>
  `;

  const elements = {
    form: plannerPanel.querySelector('#plannerSuiteForm'),
    url: plannerPanel.querySelector('#plannerTestPlanUrl'),
    load: plannerPanel.querySelector('#plannerLoadSuiteButton'),
    status: plannerPanel.querySelector('#plannerSuiteStatus'),
    results: plannerPanel.querySelector('#plannerResults'),
    summary: plannerPanel.querySelector('#plannerSummary'),
    table: plannerPanel.querySelector('#plannerTable'),
    columns: plannerPanel.querySelector('#plannerColumns'),
    body: plannerPanel.querySelector('#plannerRows'),
    filterStatusText: plannerPanel.querySelector('#plannerFilterStatusText'),
    selectedCount: plannerPanel.querySelector('#plannerSelectedCount'),
    selectMode: plannerPanel.querySelector('#plannerSelectModeButton'),
    selectAll: plannerPanel.querySelector('#plannerSelectAllButton'),
    unselectAll: plannerPanel.querySelector('#plannerUnselectAllButton'),
    generate: plannerPanel.querySelector('#plannerGeneratePlaylistButton'),
    assign: plannerPanel.querySelector('#plannerAssignTesterButton'),
    assignDialog: plannerPanel.querySelector('#assignTesterDialog'),
    assignClose: plannerPanel.querySelector('#assignTesterCloseButton'),
    assignCancel: plannerPanel.querySelector('#assignTesterCancelButton'),
    assignConfirm: plannerPanel.querySelector('#assignTesterConfirmButton'),
    assignRetry: plannerPanel.querySelector('#assignTesterRetryButton'),
    assignEmail: plannerPanel.querySelector('#assignTesterEmail'),
    assignRecent: plannerPanel.querySelector('#assignTesterRecent'),
    assignVerify: plannerPanel.querySelector('#assignTesterVerifyButton'),
    assignVerifyStatus: plannerPanel.querySelector('#assignTesterVerifyStatus'),
    assignIdentity: plannerPanel.querySelector('#assignTesterIdentity'),
    assignPlanInfo: plannerPanel.querySelector('#assignTesterPlanInfo'),
    assignSelectionInfo: plannerPanel.querySelector('#assignTesterSelectionInfo'),
    assignProgressPanel: plannerPanel.querySelector('#assignTesterProgressPanel'),
    assignProgress: plannerPanel.querySelector('#assignTesterProgress'),
    assignProgressText: plannerPanel.querySelector('#assignTesterProgressText'),
    assignResult: plannerPanel.querySelector('#assignTesterResult'),
    progressPanel: plannerPanel.querySelector('#playlistProgressPanel'),
    progress: plannerPanel.querySelector('#playlistProgress'),
    progressText: plannerPanel.querySelector('#playlistProgressText'),
    readyPanel: plannerPanel.querySelector('#playlistReadyPanel'),
    readyMessage: plannerPanel.querySelector('#playlistReadyMessage'),
    openPreview: plannerPanel.querySelector('#openPlaylistPreviewButton'),
    preview: plannerPanel.querySelector('#playlistPreviewDialog'),
    previewText: plannerPanel.querySelector('#playlistPreviewText'),
    previewMeta: plannerPanel.querySelector('#playlistPreviewMeta'),
    exportButton: plannerPanel.querySelector('#exportPlaylistButton'),
    exportStatus: plannerPanel.querySelector('#playlistExportStatus'),
  };

  const filters = {
    id: plannerPanel.querySelector('#plannerFilterId'),
    title: plannerPanel.querySelector('#plannerFilterTitle'),
  };
  const MultiFilter = window.MultiSelectFilter;
  const pageContext = window.AiPageContext;
  const addFilter = (name, label, allLabel, searchPlaceholder, summarize) => {
    const id = `plannerFilter${name}`;
    const filter = MultiFilter.create({ id, label: `Filter ${label}`, allLabel,
      searchPlaceholder, summarize, onChange: () => renderRows() });
    plannerPanel.querySelector(`#${id}Slot`).append(filter.trigger);
    return filter;
  };
  const statusFilter = addFilter('Status', 'Status', 'All statuses');
  const familyFilter = addFilter('ProductFamily', 'Product Family', 'All product families',
    'Search product families...', count => `${count} product families selected`);
  const areaFilter = addFilter('ProductArea', 'Product Area', 'All product areas',
    'Search product areas...', count => `${count} product areas selected`);
  const testerFilter = addFilter('Tester', 'Current Tester', 'All testers', 'Search testers...');
  const toolFilter = addFilter('AutomationTestTool', 'Automation Test Tool', 'All tools');
  const categoricalFilters = [statusFilter, familyFilter, areaFilter, testerFilter, toolFilter];
  const categoryValue = value => String(value ?? '').trim() ? String(value) : '';
  const testerKey = row => {
    if (row.testerKnown === false) return 'unknown';
    if (row.testerId === '00000000-0000-0000-0000-000000000000') return 'unassigned';
    return String(row.testerId || row.testerEmail || row.tester || 'unassigned').toLowerCase();
  };

  const normalTabs = [
    ['#testResultsSummaryTab', '#testResultsSummaryPanel'],
    ['#testResultsTrackerTab', '#testResultsTrackerPanel'],
    ['#regressionTrackerTab', '#regressionTrackerPanel'],
    ['#testResultsChartsTab', '#testResultsChartsPanel'],
  ];

  const activatePlanner = () => {
    for (const [tabSelector, panelSelector] of normalTabs) {
      const tab = document.querySelector(tabSelector);
      const panel = document.querySelector(panelSelector);
      if (tab) {
        tab.classList.remove('active');
        tab.setAttribute('aria-selected', 'false');
        tab.tabIndex = -1;
      }
      if (panel) {
        panel.hidden = true;
        panel.classList.remove('active');
      }
    }
    plannerTab.classList.add('active');
    plannerTab.setAttribute('aria-selected', 'true');
    plannerTab.tabIndex = 0;
    plannerPanel.hidden = false;
    plannerPanel.classList.add('active');
  };

  plannerTab.addEventListener('click', activatePlanner);
  for (const [tabSelector] of normalTabs) {
    document.querySelector(tabSelector)?.addEventListener('click', () => {
      plannerTab.classList.remove('active');
      plannerTab.setAttribute('aria-selected', 'false');
      plannerTab.tabIndex = -1;
      plannerPanel.hidden = true;
      plannerPanel.classList.remove('active');
    });
  }

  window.TestResultsContext?.registerUrl(elements.url);

  const setStatus = (message, error = false) => {
    elements.status.textContent = message;
    elements.status.classList.toggle('error', error);
    elements.status.classList.toggle('ok', !error && Boolean(message));
  };

  const applyColumnWidths = () => {
    const cols = [...elements.columns.children];
    cols[0].style.width = state.selectionMode ? '46px' : '0px';
    state.columnWidths.forEach((width, index) => { cols[index + 1].style.width = `${width}px`; });
    elements.table.style.width = `${state.columnWidths.reduce((sum, width) => sum + width, 0) + (state.selectionMode ? 46 : 0)}px`;
  };

  const makeResizeHandle = (axis, label, getSize, setSize, minimum) => {
    const handle = document.createElement('span');
    handle.className = `test-resize-handle ${axis}`;
    handle.tabIndex = 0;
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-label', label);
    handle.setAttribute('aria-orientation', axis === 'column' ? 'vertical' : 'horizontal');
    handle.addEventListener('pointerdown', (event) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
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
  };

  plannerPanel.querySelectorAll('[data-planner-column]').forEach((header) => {
    const index = Number(header.dataset.plannerColumn);
    header.appendChild(makeResizeHandle(
      'column', `Resize ${header.dataset.label} column`,
      () => state.columnWidths[index],
      (size) => { state.columnWidths[index] = size; applyColumnWidths(); },
      80,
    ));
  });

  const updateSelectionControls = () => {
    elements.table.classList.toggle('selection-mode', state.selectionMode);
    elements.selectMode.setAttribute('aria-pressed', String(state.selectionMode));
    elements.selectMode.classList.toggle('planner-selection-active', state.selectionMode);
    elements.selectAll.disabled = !state.selectionMode || state.visibleRows.length === 0;
    elements.unselectAll.disabled = !state.selectionMode || state.selectedIds.size === 0;
    elements.generate.disabled = state.selectedIds.size === 0;
    elements.assign.disabled = state.selectedIds.size === 0
      || state.assignmentRunning
      || state.adoConnected !== true
      || state.sessionGeneration !== state.connectedGeneration;
    elements.selectedCount.textContent = `${state.selectedIds.size} selected`;
    pageContext.notify();
    applyColumnWidths();
  };

  const rowMatchesFilters = (row) => {
    const includes = (value, query) => String(value ?? '').toLowerCase().includes(String(query || '').trim().toLowerCase());
    return includes(row.testCaseId, filters.id.value)
      && includes(row.title, filters.title.value)
      && statusFilter.matches(row.status)
      && familyFilter.matches(categoryValue(row.productFamily))
      && areaFilter.matches(categoryValue(row.productArea))
      && testerFilter.matches(testerKey(row))
      && toolFilter.matches(categoryValue(row.automationTestTool));
  };

  const pointSelectionKey = (row) => row.testPointId != null
    ? String(row.testPointId) : `${row.testCaseId}:${row.pointIndex}`;
  const notifySelectionChanged = () => window.dispatchEvent(new CustomEvent('planner-selection-changed'));
  const selectedPlaylistRows = () => {
    const rowsByKey = new Map(state.rows.map((row) => [pointSelectionKey(row), row]));
    return [...state.selectedIds].map((key) => rowsByKey.get(key)).filter(Boolean);
  };

  const renderRows = () => {
    state.visibleRows = state.rows.filter(rowMatchesFilters);
    const fragment = document.createDocumentFragment();

    state.visibleRows.forEach((row) => {
      const tr = document.createElement('tr');
      const rowKey = `${row.testCaseId}:${row.testPointId ?? row.pointIndex}`;
      const pointKey = pointSelectionKey(row);

      const selectionCell = document.createElement('td');
      selectionCell.className = 'planner-selection-cell';
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.className = 'planner-case-checkbox';
      checkbox.setAttribute('aria-label', `Select test case ${row.testCaseId}`);
      checkbox.checked = state.selectedIds.has(pointKey);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) state.selectedIds.add(pointKey);
        else state.selectedIds.delete(pointKey);
        renderRows();
        notifySelectionChanged();
      });
      selectionCell.appendChild(checkbox);
      tr.appendChild(selectionCell);

      const values = {
        id: row.testCaseId,
        title: row.title,
        status: row.status,
        productFamily: categoryValue(row.productFamily) || 'Unspecified',
        productArea: row.productArea || '',
        tester: window.TestSuiteState?.testerLabel(row) || row.tester || 'Unassigned',
        automationTestTool: row.automationTestTool || '',
      };
      Object.entries(values).forEach(([key, value]) => {
        const td = document.createElement('td');
        td.dataset.column = key;
        if (key === 'status') {
          const badge = document.createElement('span');
          badge.className = `planner-status ${row.status.toLowerCase()}`;
          badge.textContent = row.status;
          td.appendChild(badge);
        } else td.textContent = value;
        tr.appendChild(td);
      });

      if (state.rowHeights.has(rowKey)) tr.style.height = `${state.rowHeights.get(rowKey)}px`;
      tr.children[1].appendChild(makeResizeHandle(
        'row', `Resize test case ${row.testCaseId} row`,
        () => tr.getBoundingClientRect().height,
        (size) => { tr.style.height = `${size}px`; state.rowHeights.set(rowKey, size); },
        40,
      ));
      fragment.appendChild(tr);
    });

    elements.body.replaceChildren(fragment);
    state.statistics = pageContext.caseCounts(state.rows, state.visibleRows, row => String(row.testCaseId));
    elements.filterStatusText.textContent = pageContext.countText(state.statistics);
    updateSelectionControls();
  };

  const clearFilters = () => {
    Object.values(filters).forEach(control => { control.value = ''; });
    categoricalFilters.forEach(filter => filter.clear());
    renderRows();
  };

  const populateFilters = () => {
    const optionsFor = key => {
      const values = new Set(state.rows.map(row => categoryValue(row[key])));
      const missing = values.has('Unspecified') ? 'Unspecified (no value)' : 'Unspecified';
      return [...values].map(value => ({ value, label: value || missing }))
        .sort((a, b) => a.label.localeCompare(b.label));
    };
    populateStatusFilter();
    familyFilter.setOptions(optionsFor('productFamily'));
    areaFilter.setOptions(optionsFor('productArea'));
    toolFilter.setOptions(optionsFor('automationTestTool'));
    populateTesterFilter();
  };

  const populateStatusFilter = () => {
    const available = new Set(state.rows.map(row => row.status));
    statusFilter.setOptions(['Passed', 'Active', 'Failed'].filter(value => available.has(value))
      .map(value => ({ value, label: value })));
  };

  const populateTesterFilter = () => {
    testerFilter.setOptions(MultiFilter.testerOptions(state.rows, testerKey,
      row => window.TestSuiteState?.testerLabel(row) || row.tester || 'Unassigned'));
  };

  const loadWorkItemMetadata = async (points) => {
    const ids = [...new Set(points.map((point) => Number(point.testCaseId)).filter(Number.isFinite))];
    const byId = new Map();
    for (let start = 0; start < ids.length; start += 200) {
      const data = await requestJson('/api/work-items/read', {
        method: 'POST',
        body: JSON.stringify({ ids: ids.slice(start, start + 200) }),
      });
      for (const item of data.workItems || []) {
        const fields = item.fields || {};
        byId.set(String(item.id), {
          title: String(fields['System.Title'] || ''),
          productFamily: fieldValueFromFields(fields, 'Product Family', true),
          productArea: productAreaFromFields(fields),
          automationTestTool: automationTestToolFromFields(fields),
          automationScriptName: automationScriptNameFromFields(fields),
        });
      }
    }
    return byId;
  };

  const outcomeCounts = () => {
    const uniqueStatus = new Map();
    for (const row of state.rows) {
      const key = String(row.testCaseId);
      const existing = uniqueStatus.get(key);
      if (!existing || row.status === 'Failed' || (row.status === 'Passed' && existing === 'Active')) uniqueStatus.set(key, row.status);
    }
    const counts = { Passed: 0, Active: 0, Failed: 0 };
    for (const status of uniqueStatus.values()) counts[status]++;
    return counts;
  };
  let outcomes = null;
  const renderSummary = () => {
    outcomes = outcomeCounts();
    const values = [
      ['Test Plan', state.planId], ['Suite', `${state.suiteName} (${state.suiteId})`],
      ['Test Cases', state.statistics.totalTestCases],
      ...Object.entries(outcomes),
    ];
    const fragment = document.createDocumentFragment();
    for (const [label, value] of values) {
      const span = document.createElement('span');
      span.textContent = `${label}: ${value}`;
      fragment.appendChild(span);
    }
    elements.summary.replaceChildren(fragment);
  };

  const contextSnapshot = () => {
    const { dataState, datasetRevision: datasetKey, sessionGeneration: adoSessionGeneration } = state;
    if (dataState !== 'loaded') return { dataState, datasetKey };
    const selected = selectedPlaylistRows();
    const selectedIds = [...new Set(selected.map(row => Number(row.testCaseId)))];
    const matching = state.visibleRows.filter(row => state.selectedIds.has(pointSelectionKey(row)));
    const active = {};
    for (const [key, control] of Object.entries(filters)) {
      if (control.value.trim()) active[key] = { text: control.value.trim() };
    }
    for (const [key, control] of Object.entries({
      status: statusFilter, productFamily: familyFilter, productArea: areaFilter,
      tester: testerFilter, automationTestTool: toolFilter,
    })) {
      const labels = control.activeLabels();
      if (labels.length) active[key] = pageContext.limitList('values', labels, 12);
    }
    const framework = plannerPanel.querySelector('#plannerPlaylistFramework').value;
    return {
      dataState, datasetKey, adoSessionGeneration,
      testPlan: { id: state.planId, name: state.planName },
      testSuite: { id: state.suiteId, name: state.suiteName },
      statistics: {
        ...state.statistics,
        selectedTestCases: selectedIds.length, selectedTestPoints: state.selectedIds.size,
        selectedMatchingTestCases: new Set(matching.map(row => String(row.testCaseId))).size,
        selectedMatchingTestPoints: matching.length,
        visibleTestCases: state.statistics.filteredTestCases, visibleTestPoints: state.statistics.filteredTestPoints,
        passed: outcomes?.Passed, active: outcomes?.Active, failed: outcomes?.Failed,
        outcomeScope: 'all distinct test cases', selectionUnit: 'test points',
      },
      filters: active,
      selection: pageContext.limitList('testCaseIds', selectedIds, 25),
      playlist: { framework, status: window.TestPlannerPlaylist?.generationStatus?.() },
    };
  };
  pageContext.register('testResultsPlannerPanel', contextSnapshot);

  elements.form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (elements.load.disabled || state.assignmentRunning) return;

    const revision = ++state.datasetRevision;
    state.dataState = 'loading';
    state.planId = state.planName = state.suiteId = state.suiteName = state.sessionGeneration = null;
    elements.load.disabled = true;
    elements.results.hidden = true;
    elements.readyPanel.hidden = true;
    elements.progressPanel.hidden = true;
    state.rows = [];
    state.visibleRows = [];
    state.selectedIds.clear();
    state.selectionMode = false;
    state.generatedPlaylist = '';
    state.generatedMeta = null;
    state.rowHeights.clear();
    window.dispatchEvent(new CustomEvent('planner-suite-loading'));
    setStatus('Loading test suite and planning fields…');
    pageContext.notify();
    const url = elements.url.value.trim();

    try {
      const suite = await requestJson('/api/test-plans/read-suite', {
        method: 'POST', body: JSON.stringify({ url }),
      });
      if (revision !== state.datasetRevision) return;
      if (!Array.isArray(suite.testPoints)) throw new Error('Invalid response from the backend.');
      window.TestResultsContext?.update(suite, url);

      const metadata = await loadWorkItemMetadata(suite.testPoints);
      if (revision !== state.datasetRevision) return;
      state.loadedSuiteUrl = url;
      state.planId = suite.planId;
      state.planName = suite.planName;
      state.suiteId = suite.suiteId;
      state.suiteName = suite.suiteName;
      state.sessionGeneration = suite.sessionGeneration;
      state.rows = suite.testPoints.map((point, index) => {
        const item = metadata.get(String(point.testCaseId)) || {};
        return {
          testCaseId: point.testCaseId,
          testPointId: point.testPointId ?? null,
          configurationId: point.configurationId ?? null,
          configuration: point.configuration || '',
          title: item.title || point.title || 'Title unavailable',
          status: plannerStatus(point.outcome),
          productFamily: item.productFamily || '',
          productArea: item.productArea || '',
          tester: point.tester || '',
          testerId: point.testerId || null,
          testerEmail: point.testerEmail || '',
          testerKnown: point.testerKnown,
          automationTestTool: item.automationTestTool || '',
          automationScriptName: item.automationScriptName || '',
          pointIndex: index,
        };
      });

      populateFilters();
      clearFilters();
      renderSummary();
      state.dataState = 'loaded';
      elements.results.hidden = false;
      pageContext.notify();
      setStatus(suite.message || 'Test suite loaded.');
      window.TestSuiteState?.publish('planner', suite);
    } catch (error) {
      if (revision !== state.datasetRevision) return;
      state.dataState = 'error';
      setStatus(error.message || 'Unable to load the test suite.', true);
      pageContext.notify();
    } finally {
      if (revision === state.datasetRevision) elements.load.disabled = false;
    }
  });

  Object.values(filters).forEach((control) => {
    control.addEventListener('input', renderRows);
  });

  plannerPanel.querySelector('#plannerClearFiltersButton').addEventListener('click', clearFilters);
  plannerPanel.querySelector('#plannerResetSizesButton').addEventListener('click', () => {
    state.columnWidths = [145, 560, 155, 200, 230, 240, 220];
    state.rowHeights.clear();
    renderRows();
  });

  elements.selectMode.addEventListener('click', () => {
    state.selectionMode = !state.selectionMode;
    updateSelectionControls();
  });

  elements.selectAll.addEventListener('click', () => {
    state.visibleRows.forEach((row) => state.selectedIds.add(pointSelectionKey(row)));
    renderRows();
    notifySelectionChanged();
  });

  elements.unselectAll.addEventListener('click', () => {
    state.visibleRows.forEach((row) => state.selectedIds.delete(pointSelectionKey(row)));
    renderRows();
    notifySelectionChanged();
  });

  const sleepFrame = () => new Promise((resolve) => requestAnimationFrame(resolve));

  elements.generate.addEventListener('click', async () => {
    const selectedRows = [];
    const added = new Set();
    for (const row of state.rows) {
      const pointKey = row.testPointId != null ? String(row.testPointId) : `${row.testCaseId}:${row.pointIndex}`;
      if (!state.selectedIds.has(pointKey) || added.has(pointKey)) continue;
      added.add(pointKey);
      selectedRows.push(row);
    }
    if (!selectedRows.length) return;

    elements.generate.disabled = true;
    elements.readyPanel.hidden = true;
    elements.progressPanel.hidden = false;
    elements.progress.value = 0;
    elements.progressText.textContent = '0%';
    setStatus(`Generating playlist for ${selectedRows.length} selected test case(s)…`);

    try {
      for (let index = 0; index < selectedRows.length; index += 1) {
        const percent = Math.max(5, Math.round(((index + 1) / selectedRows.length) * 90));
        elements.progress.value = percent;
        elements.progressText.textContent = `${percent}%`;
        if (index % 20 === 0) await sleepFrame();
      }

      const generated = buildUftPlaylistXml(selectedRows);
      state.generatedPlaylist = generated.xml;
      state.generatedMeta = generated;
      elements.progress.value = 100;
      elements.progressText.textContent = '100%';
      await sleepFrame();
      elements.readyMessage.textContent = `Playlist generated: ${generated.total} test(s) — ${generated.normal} normal, ${generated.samples} sample mode. Open Preview before export.`;
      elements.readyPanel.hidden = false;
      setStatus('UFT playlist generated successfully.');
    } catch (error) {
      setStatus(error.message || 'Could not generate the UFT playlist.', true);
    } finally {
      elements.generate.disabled = state.selectedIds.size === 0;
    }
  });

  const validEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

  const invalidateVerification = () => {
    verificationRequestSequence += 1;
    state.verifiedIdentity = null;
    state.verifiedEmail = '';
    elements.assignConfirm.disabled = true;
    elements.assignIdentity.hidden = true;
    elements.assignIdentity.replaceChildren();
    elements.assignVerifyStatus.textContent = '';
    elements.assignVerifyStatus.classList.remove('ok', 'error');
    retryAssignment = null;
    elements.assignRetry.hidden = true;
  };

  const refreshRecentTesters = () => {
    const optionFragment = document.createDocumentFragment();
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = 'Recently used testers';
    optionFragment.appendChild(placeholder);
    [...recentTesters.values()].forEach((identity) => {
      const option = document.createElement('option');
      option.value = identity.email;
      option.textContent = `${identity.displayName} — ${identity.email}`;
      optionFragment.appendChild(option);
    });
    elements.assignRecent.replaceChildren(optionFragment);
  };

  const clearPlanningData = () => {
    if (state.dataState === 'unloaded') return;
    state.datasetRevision++;
    state.dataState = 'unloaded';
    state.planId = state.planName = state.suiteId = state.suiteName = state.sessionGeneration = null;
    state.loadedSuiteUrl = null;
    state.rows = [];
    state.visibleRows = [];
    state.selectedIds.clear();
    state.selectionMode = false;
    state.generatedPlaylist = '';
    state.generatedMeta = null;
    elements.load.disabled = false;
    elements.results.hidden = true;
    setStatus('Load a test suite for the current ADO connection.');
    window.dispatchEvent(new CustomEvent('planner-suite-loading'));
    notifySelectionChanged();
    pageContext.notify();
  };

  const checkAdoConnection = async () => {
    const sequence = ++connectionCheckSequence;
    try {
      const response = await fetch('/api/setup/status', { cache: 'no-store' });
      const status = await response.json().catch(() => ({}));
      if (sequence !== connectionCheckSequence) return;
      state.adoConnected = response.ok && status.adoConnected === true;
      if (state.sessionGeneration != null
          && (!state.adoConnected || status.sessionGeneration !== state.sessionGeneration)) clearPlanningData();
      if (!state.adoConnected || state.connectedGeneration !== status.sessionGeneration) {
        state.connectedGeneration = status.sessionGeneration;
        recentTesters.clear();
        invalidateVerification();
        window.TestSuiteState?.clear();
      }
    } catch {
      if (sequence !== connectionCheckSequence) return;
      state.adoConnected = false;
    }
    if (!state.adoConnected) {
      recentTesters.clear();
      invalidateVerification();
    }
    refreshRecentTesters();
    updateSelectionControls();
  };
  window.addEventListener?.('ado-connection-changed', (event) => {
    if (event.detail.connected) {
      checkAdoConnection();
    } else {
      connectionCheckSequence += 1;
      state.adoConnected = false;
      clearPlanningData();
      recentTesters.clear();
      invalidateVerification();
      window.TestSuiteState?.clear();
      updateSelectionControls();
    }
  });

  const selectedTargetRows = () => {
    const targets = [];
    for (const row of state.rows) {
      const pointKey = row.testPointId != null ? String(row.testPointId) : `${row.testCaseId}:${row.pointIndex}`;
      if (state.selectedIds.has(pointKey)) targets.push(row);
    }
    return targets;
  };

  const openAssignDialog = () => {
    if (elements.assign.disabled) return;
    if (state.loadedSuiteUrl !== elements.url.value.trim()) {
      setStatus('Load the changed Test Plan URL before assigning a tester.', true);
      return;
    }
    const targets = selectedTargetRows();
    if (!targets.length || targets.some((target) => target.testPointId == null)) {
      setStatus('Selected Test Points are missing their Azure DevOps Test Point IDs. Reload the suite and try again.', true);
      return;
    }
    state.assignmentRunning = false;
    invalidateVerification();
    elements.assignEmail.value = '';
    elements.assignVerify.disabled = true;
    elements.assignProgressPanel.hidden = true;
    elements.assignProgress.value = 0;
    elements.assignProgressText.textContent = '';
    elements.assignResult.textContent = '';
    elements.assignPlanInfo.textContent = `Test Plan: ${state.planId} · Test Suite: ${state.suiteName} (${state.suiteId})`;
    const testCaseCount = new Set(targets.map((target) => String(target.testCaseId))).size;
    elements.assignSelectionInfo.textContent = `${testCaseCount} test case(s) selected · ${targets.length} targeted Test Point(s)`;
    refreshRecentTesters();
    if (typeof elements.assignDialog.showModal === 'function') elements.assignDialog.showModal();
    else elements.assignDialog.setAttribute('open', '');
  };

  elements.assign.addEventListener('click', openAssignDialog);

  const updateVerifyButton = () => {
    const email = elements.assignEmail.value.trim();
    elements.assignVerify.disabled = state.assignmentRunning || !validEmail(email);
  };

  elements.assignEmail.addEventListener('input', () => {
    elements.assignEmail.value = elements.assignEmail.value.trimStart();
    invalidateVerification();
    updateVerifyButton();
  });

  elements.assignRecent.addEventListener('change', () => {
    const email = elements.assignRecent.value;
    if (!email) return;
    elements.assignEmail.value = email;
    invalidateVerification();
    updateVerifyButton();
  });

  const verifyTester = async () => {
    const email = elements.assignEmail.value.trim();
    if (!validEmail(email) || state.assignmentRunning) return;
    invalidateVerification();
    const sequence = ++verificationRequestSequence;
    state.verifiedEmail = '';
    elements.assignVerify.disabled = true;
    elements.assignVerifyStatus.textContent = 'Verifying Azure DevOps identity…';
    try {
      const data = await requestJson('/api/test-plans/verify-tester', {
        method: 'POST',
        body: JSON.stringify({ email }),
      });
      if (sequence !== verificationRequestSequence) return;
      if (data.sessionGeneration !== state.sessionGeneration) {
        throw new Error('ADO session changed. Reload the suite before assignment.');
      }
      const identity = data.identity;
      state.verifiedIdentity = identity;
      state.verifiedEmail = email.toLowerCase();
      recentTesters.set(email.toLowerCase(), identity);
      refreshRecentTesters();
      elements.assignVerifyStatus.textContent = 'Verified ADO identity';
      elements.assignVerifyStatus.classList.add('ok');
      elements.assignIdentity.hidden = false;
      elements.assignIdentity.textContent = '';
      const avatar = document.createElement('span');
      avatar.className = 'assign-tester-avatar';
      const initials = String(identity.displayName || identity.email || '?')
        .split(/\s+/).slice(0, 2).map((part) => part[0]).join('').toUpperCase();
      avatar.textContent = initials;
      const details = document.createElement('span');
      details.textContent = `${identity.displayName} — ${identity.email}`;
      elements.assignIdentity.append(avatar, details);
      elements.assignConfirm.disabled = false;
    } catch (error) {
      if (sequence !== verificationRequestSequence) return;
      elements.assignVerifyStatus.textContent = error.message || 'Identity verification failed.';
      elements.assignVerifyStatus.classList.add('error');
      elements.assignConfirm.disabled = true;
    } finally {
      if (sequence === verificationRequestSequence) updateVerifyButton();
    }
  };

  elements.assignVerify.addEventListener('click', verifyTester);
  elements.assignEmail.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      verifyTester();
    }
  });

  const closeAssignDialog = () => {
    if (state.assignmentRunning) return;
    if (typeof elements.assignDialog.close === 'function') elements.assignDialog.close();
  };

  elements.assignClose.addEventListener('click', closeAssignDialog);
  elements.assignCancel.addEventListener('click', closeAssignDialog);
  elements.assignDialog.addEventListener('cancel', (event) => {
    if (state.assignmentRunning) event.preventDefault();
  });

  const performAssignment = async (retryTargets = null) => {
    const email = elements.assignEmail.value.trim();
    if (!state.verifiedIdentity
      || state.verifiedEmail !== email.toLowerCase()
      || !state.adoConnected
      || state.sessionGeneration !== state.connectedGeneration
      || state.assignmentRunning) return;
    const snapshot = (retryTargets || selectedTargetRows()).map((target) => ({
      testPointId: target.testPointId,
      testCaseId: target.testCaseId,
      configurationId: target.configurationId,
      currentTesterId: target.testerId,
    }));
    if (!snapshot.length) return;
    if (state.loadedSuiteUrl !== elements.url.value.trim()) {
      elements.assignResult.textContent = 'Close this dialog and load the changed Test Plan URL before assigning a tester.';
      return;
    }
    const assignmentContext = {
      planId: state.planId,
      suiteId: state.suiteId,
      sessionGeneration: state.sessionGeneration,
    };
    const identity = { ...state.verifiedIdentity };
    const started = performance.now();

    state.assignmentRunning = true;
    elements.assignRetry.disabled = true;
    elements.assignRetry.hidden = true;
    elements.assign.disabled = true;
    elements.assignConfirm.disabled = true;
    elements.assignCancel.disabled = true;
    elements.assignClose.disabled = true;
    elements.assignVerify.disabled = true;
    elements.assignEmail.disabled = true;
    elements.assignRecent.disabled = true;
    elements.assignProgressPanel.hidden = false;
    elements.assignProgress.removeAttribute('value');
    elements.assignProgressText.textContent = `Assigning and verifying ${snapshot.length} Test Point(s) against Azure DevOps…`;
    elements.assignResult.textContent = '';

    try {
      const data = await requestJson('/api/test-plans/assign-tester', {
        method: 'POST',
        body: JSON.stringify({
          planId: assignmentContext.planId,
          suiteId: assignmentContext.suiteId,
          email,
          identityId: identity.id,
          sessionGeneration: assignmentContext.sessionGeneration,
          targets: snapshot,
        }),
      });
      elements.assignProgress.value = 100;
      elements.assignProgressText.textContent = 'Updating Test Planner…';
      const actual = new Map(data.testPoints.map((point) => [String(point.testPointId), point]));
      for (const item of data.unverified) {
        if (!actual.has(String(item.testPointId))) {
          const previous = window.TestSuiteState?.get(assignmentContext)?.testPoints
            .find((point) => String(point.testPointId) === String(item.testPointId));
          if (previous) actual.set(String(item.testPointId), { ...previous, testerKnown: false });
        }
      }
      const uiStarted = performance.now();
      if (state.adoConnected && state.connectedGeneration === assignmentContext.sessionGeneration) {
        window.TestSuiteState?.publish('assignment', {
          ...data, testPoints: [...actual.values()],
        }, true);
      }
      console.info('[AssignTester]', { ...data.diagnostics, uiUpdateMs: Math.round(performance.now() - uiStarted) });
      const elapsedMs = Math.max(0, Math.round(performance.now() - started));
      const counts = data.counts || {
        targeted: snapshot.length,
        assigned: (data.assigned || []).length,
        alreadyAssigned: (data.alreadyAssigned || []).length,
        failed: (data.failed || []).length,
        unverified: (data.unverified || []).length,
      };
      elements.assignProgressText.textContent = 'Assignment completed.';
      elements.assignResult.textContent =
        `${data.message || 'Assignment completed.'}\n\n`
        + `Targeted: ${counts.targeted ?? snapshot.length}\n`
        + `Assigned: ${counts.assigned ?? 0}\n`
        + `Already assigned: ${counts.alreadyAssigned ?? 0}\n`
        + `Failed: ${counts.failed ?? 0}\n`
        + `Unverified: ${counts.unverified ?? 0}\n`
        + `Elapsed time: ${elapsedMs} ms`
        + [...new Set([...data.failed, ...data.unverified].map((item) => item.error).filter(Boolean))]
          .map((message) => `\n${message}`).join('');
      const unresolved = new Set([...data.failed, ...data.unverified].map((item) => String(item.testPointId)));
      retryAssignment = snapshot.filter((item) => unresolved.has(String(item.testPointId)));
      elements.assignRetry.hidden = retryAssignment.length === 0
        || !state.adoConnected || !state.verifiedIdentity
        || state.connectedGeneration !== assignmentContext.sessionGeneration;
    } catch (error) {
      elements.assignProgress.value = 100;
      elements.assignProgressText.textContent = 'Assignment ended with an error.';
      elements.assignResult.textContent = `${error.message || 'Assignment failed.'}\n`
        + `Targeted: ${snapshot.length}\nUnverified: ${snapshot.length}\n`
        + `Elapsed time: ${Math.round(performance.now() - started)} ms`;
      if (state.adoConnected && state.connectedGeneration === assignmentContext.sessionGeneration) {
        const targetedIds = new Set(snapshot.map((point) => String(point.testPointId)));
        const previous = window.TestSuiteState?.get(assignmentContext);
        if (previous) window.TestSuiteState.publish('assignment', {
          ...assignmentContext,
          testPoints: previous.testPoints.filter((point) => targetedIds.has(String(point.testPointId)))
            .map((point) => ({ ...point, testerKnown: false })),
        }, true);
      }
    } finally {
      state.assignmentRunning = false;
      elements.assignCancel.disabled = false;
      elements.assignClose.disabled = false;
      elements.assignEmail.disabled = false;
      elements.assignRecent.disabled = false;
      elements.assignRetry.disabled = false;
      updateVerifyButton();
      updateSelectionControls();
    }
  };
  elements.assignConfirm.addEventListener('click', () => performAssignment());
  elements.assignRetry.addEventListener('click', () => {
    if (retryAssignment?.length) return performAssignment(retryAssignment);
  });

  window.TestSuiteState?.subscribe('planner', (suite) => {
    if (suite.planId !== state.planId || suite.suiteId !== state.suiteId
        || suite.sessionGeneration !== state.sessionGeneration) return;
    const fresh = new Map(suite.testPoints.map((point) => [String(point.testPointId), point]));
    for (const row of state.rows) {
      const point = fresh.get(String(row.testPointId));
      if (!point) continue;
      row.tester = point.tester;
      row.testerId = point.testerId;
      row.testerEmail = point.testerEmail;
      row.testerKnown = point.testerKnown;
      row.status = plannerStatus(point.outcome);
    }
    populateStatusFilter();
    populateTesterFilter();
    renderRows();
    renderSummary();
    pageContext.notify();
  });

  elements.openPreview.addEventListener('click', () => {
    if (!state.generatedPlaylist || !state.generatedMeta) return;
    elements.previewText.textContent = state.generatedPlaylist;
    elements.previewMeta.textContent = `${state.generatedMeta.total} test(s) · ${state.generatedMeta.normal} ProductTestCase · ${state.generatedMeta.samples} ClassSampleTest`;
    elements.exportStatus.textContent = '';
    if (typeof elements.preview.showModal === 'function') elements.preview.showModal();
    else elements.preview.setAttribute('open', '');
  });

  elements.exportButton.addEventListener('click', async () => {
    if (!state.generatedPlaylist) return;
    const blob = new Blob([`\uFEFF${state.generatedPlaylist}`], { type: 'application/xml;charset=utf-8' });
    elements.exportStatus.textContent = 'Choose where to save the playlist…';
    try {
      if (typeof window.showSaveFilePicker === 'function') {
        const handle = await window.showSaveFilePicker({
          suggestedName: CONFIG.outputFileName,
          types: [{ description: 'Visual Studio Playlist', accept: { 'application/xml': ['.playlist'] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        elements.exportStatus.textContent = `Exported ${handle.name || CONFIG.outputFileName}.`;
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement('a');
        link.href = url;
        link.download = CONFIG.outputFileName;
        document.body.appendChild(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
        elements.exportStatus.textContent = 'Export started using the browser save/download flow.';
      }
    } catch (error) {
      elements.exportStatus.textContent = error?.name === 'AbortError' ? 'Export cancelled.' : (error?.message || 'Export failed.');
    }
  });

  updateSelectionControls();
  applyColumnWidths();
  checkAdoConnection();
  window.setInterval(checkAdoConnection, 5000);

  window.TestPlannerPlaylist = {
    buildUftPlaylistXml, plannerStatus, isSampleTitle, testMethodName, selectedPlaylistRows,
    hasPlaylistSelection: () => state.selectedIds.size > 0,
  };
  window.TestPlannerSuiteContext = () => ({
    planId: state.planId, suiteId: state.suiteId, sessionGeneration: state.sessionGeneration,
  });
})();
