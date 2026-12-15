(() => {
  'use strict';

  const form = document.querySelector('#executionAnalyticsForm');
  if (!form) return;
  const {
    localDay, formatDay, parseDay, localMidnight, detectRounds, loggerKey, loggerColor, loggerOptions, dailyActivity,
  } = window.TestSuiteExecutionModel;
  const byId = name => document.getElementById('execution' + name);
  const plan = byId('Plan');
  const suite = byId('Suite');
  const from = byId('From');
  const through = byId('Through');
  const threshold = byId('Threshold');
  const roundSelect = byId('Round');
  const content = byId('Content');
  const loading = byId('Loading');
  const tooltip = byId('Tooltip');
  const timeline = byId('Timeline');
  const PAGE_DAYS = 90;
  const LOOKBACK_DAYS = 10;
  const endpoint = '/api/test-plans/execution-analytics';
  const columns = [
    ['Round', round => round.number], ['Start Date', round => round.start],
    ['End Date', round => round.end], ['Duration (days)', round => round.duration],
    ['Active Testing Days', round => round.activeDays], ['Results Logged', round => round.records.length],
    ['Completion', round => round.completion], ['Status', round => round.status],
  ];
  const sources = {
    creation: 'Identity recorded at creation',
    lastUpdate: 'Last updater · original logger unverified',
    unknown: 'Logger identity unavailable',
  };

  let planRequest;
  let suiteRequest;
  let historyRequest;
  let plansLoaded = false;
  let cache;
  let range;
  let rounds = [];
  let contributors = [];
  let visibleRounds = [];
  let hiddenLoggers = new Set();
  let page = 0;
  let sort = { column: 1, direction: -1 };
  let tooltipTarget;

  const loggerFilter = window.MultiSelectFilter.create({
    id: 'executionLoggers', label: 'Result Logger', allLabel: 'All loggers',
    searchPlaceholder: 'Search result loggers…', onChange: () => render(),
  });
  const loggerLabel = element('label', '', 'Result Logger');
  loggerLabel.htmlFor = loggerFilter.trigger.id;
  byId('LoggerFilter').append(loggerLabel, loggerFilter.trigger);

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  }

  function setStatus(message, error = false) {
    byId('Status').textContent = message;
    byId('Status').classList.toggle('error', error);
  }

  async function get(path, controller) {
    const response = await fetch(endpoint + path, { signal: controller.signal, cache: 'no-store' });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || 'Unable to read Azure DevOps execution data.');
    return data;
  }

  function setOptions(select, placeholder, options) {
    const selected = select.value;
    select.replaceChildren(new Option(placeholder, ''), ...options.map(({ id, name }) => new Option(name, id)));
    if ([...select.options].some(option => option.value === selected)) select.value = selected;
  }

  const selectionOptions = items => items.map(item => ({ id: item.id, name: `${item.name} (${item.id})` }));

  function resetHistory() {
    historyRequest?.abort();
    historyRequest = null;
    loading.hidden = true;
    content.hidden = true;
    hideTooltip();
    cache = null;
    roundSelect.value = '';
    hiddenLoggers = new Set();
    loggerFilter.clear();
  }

  async function loadPlans() {
    if (plansLoaded || planRequest) return;
    const controller = new AbortController();
    planRequest = controller;
    setStatus('Retrieving test plans…');
    try {
      const { items } = await get('/plans', controller);
      if (controller.signal.aborted) return;
      setOptions(plan, 'Select a plan', selectionOptions(items));
      plansLoaded = true;
      setStatus(items.length ? 'Select a plan and suite to load execution history.' : 'No test plans are available.');
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error.message, true);
    } finally {
      if (planRequest === controller) planRequest = null;
    }
  }

  async function loadSuites() {
    resetHistory();
    suiteRequest?.abort();
    suite.disabled = true;
    setOptions(suite, 'Select a suite', []);
    if (!plan.value) {
      setStatus('Select a test plan.');
      return;
    }
    const controller = new AbortController();
    suiteRequest = controller;
    setStatus('Retrieving test suites…');
    try {
      const { items } = await get(`/plans/${plan.value}/suites`, controller);
      if (controller.signal.aborted) return;
      setOptions(suite, 'Select a suite', selectionOptions(items));
      suite.disabled = !items.length;
      setStatus(items.length ? 'Select a test suite.' : 'This plan contains no test suites.');
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error.message, true);
    } finally {
      if (suiteRequest === controller) suiteRequest = null;
    }
  }

  function dateRange() {
    const start = parseDay(from.value.trim());
    const end = parseDay(through.value.trim());
    const today = localDay(Date.now());
    if (start == null || end == null || start < parseDay('1900/01/11') || start > end || end > today) {
      setStatus('Enter a valid date range in YYYY/MM/DD format, ending today or earlier.', true);
      return null;
    }
    return { start, end };
  }

  async function loadHistory(force = false) {
    if (!plan.value || !suite.value) return;
    range = dateRange();
    if (!range) {
      historyRequest?.abort();
      historyRequest = null;
      loading.hidden = true;
      content.hidden = true;
      return;
    }
    const coverageStart = range.start - LOOKBACK_DAYS;
    if (!force && !historyRequest && cache && cache.coverageStart <= coverageStart
        && localDay(cache.observedAt) >= range.end) {
      showHistory();
      return;
    }
    historyRequest?.abort();
    const controller = new AbortController();
    historyRequest = controller;
    content.hidden = true;
    loading.hidden = false;
    setStatus('Retrieving test runs and results from Azure DevOps…');
    const params = new URLSearchParams({ planId: plan.value, suiteId: suite.value, start: localMidnight(coverageStart) });
    try {
      const result = await get(`/history?${params}`, controller);
      if (controller.signal.aborted) return;
      cache = { ...result, coverageStart };
      showHistory();
    } catch (error) {
      if (!controller.signal.aborted) setStatus(error.message, true);
    } finally {
      if (historyRequest === controller) {
        loading.hidden = true;
        historyRequest = null;
      }
    }
  }

  function showHistory() {
    const warnings = cache.warnings || {};
    const records = cache.records;
    const notes = ['Dates use this browser’s time zone. Activity dates use creation and execution-completion times as a proxy for publication.'];
    if (!cache.historicalActiveAvailable) {
      notes.push('Historical Active counts and suite membership snapshots are unavailable. Rounds use inactivity and the completion curve is unavailable.');
    }
    if (records.some(record => record.loggerSource === 'lastUpdate')) {
      notes.push('Some contributions show the last updater because the original logger is unavailable. Hover a segment to see the attribution.');
    }
    if (warnings.unverifiedMembership) {
      notes.push(`${warnings.unverifiedMembership} plan results were excluded because a match to this suite could not be verified.`);
    }
    if (warnings.failedRuns || warnings.missingRecordData) {
      notes.push(`History is incomplete (${warnings.failedRuns || 0} unreadable runs, ${warnings.missingRecordData || 0} results without a usable date or ID). Counts and round boundaries are provisional.`);
    }
    byId('Coverage').textContent = notes.join(' ');
    contributors = loggerOptions([...records].sort((a, b) => a.loggedAt.localeCompare(b.loggedAt)));
    loggerFilter.setOptions(contributors);
    detect();
    content.hidden = false;
    setStatus(records.length ? 'Execution history loaded.' : 'No verifiable execution records were found for this suite.');
  }

  function detect() {
    if (!cache || !range) return;
    const inactivity = threshold.valueAsNumber;
    if (!Number.isInteger(inactivity) || inactivity < 1 || inactivity > 10) return;
    const completeData = !cache.warnings?.failedRuns && !cache.warnings?.missingRecordData;
    const observedDay = localDay(cache.observedAt);
    rounds = detectRounds(cache.records, {
      threshold: inactivity, observedDay, coverageStart: cache.coverageStart,
      activeObservations: completeData && cache.historicalActiveAvailable ? cache.activeObservations : undefined,
    });
    visibleRounds = rounds.filter(round => round.start <= range.end && (round.end ?? observedDay) >= range.start);
    setOptions(roundSelect, 'All Rounds', visibleRounds.map(round => ({
      id: round.id, name: `Round ${round.number} · ${formatDay(round.start)} · ${round.status}`,
    })).reverse());
    page = 0;
    render();
  }

  function addMetric(fragment, key, value) {
    const item = element('div');
    item.append(element('dt', '', key), element('dd', '', value));
    fragment.append(item);
  }

  function daysLabel(round) {
    return `${round.partialStart ? '≥ ' : ''}${round.duration}`;
  }

  function renderMetrics(selected, shown, displayedCount) {
    const metrics = document.createDocumentFragment();
    const records = shown.flatMap(round => round.records);
    const unavailable = 'Unavailable';
    if (selected) {
      addMetric(metrics, selected.status === 'In Progress' ? 'Elapsed Duration (days)' : 'Round Duration (days)', daysLabel(selected));
      addMetric(metrics, selected.partialStart ? 'First Observed Date' : 'Start Date', formatDay(selected.start));
      addMetric(metrics, 'End Date', formatDay(selected.end));
      addMetric(metrics, 'Round Status', selected.status);
      if (selected.status === 'Completed') addMetric(metrics, 'End Reason', 'All Active Cases Completed');
      if (selected.status === 'Inactive') addMetric(metrics, 'End Reason', 'Consecutive Inactive Days');
      if (selected.confirmation !== null) addMetric(metrics, 'Inactivity Confirmed', formatDay(selected.confirmation));
      addMetric(metrics, 'Active Testing Days', selected.activeDays);
    } else {
      const finished = shown.filter(round => round.end !== null && !round.partialStart);
      addMetric(metrics, 'Rounds in Range', shown.length);
      const average = finished.reduce((sum, round) => sum + round.duration, 0) / finished.length;
      addMetric(metrics, 'Average Closed Round (days)', finished.length ? average.toFixed(1) : unavailable);
      addMetric(metrics, 'Distinct Active Testing Days', new Set(records.map(record => localDay(record.loggedAt))).size);
    }
    addMetric(metrics, selected ? 'Round Results Logged' : 'Results Across Rounds', records.length);
    const points = new Set(records.map(record => record.testPointId));
    addMetric(metrics, 'Unique Test Points Executed', records.length && !points.has(null) && !points.has(undefined) ? points.size : unavailable);
    addMetric(metrics, 'Completion', selected?.completion != null ? `${selected.completion}%` : unavailable);
    addMetric(metrics, 'Visible Results in Date Range', displayedCount);
    byId('Metrics').replaceChildren(metrics);
  }

  function selectRound(id) {
    roundSelect.value = id;
    page = 0;
    render();
  }

  function renderHistory() {
    const header = element('tr');
    const body = document.createDocumentFragment();
    const ordered = [...visibleRounds].sort((a, b) => {
      const getValue = columns[sort.column][1];
      const left = getValue(a);
      const right = getValue(b);
      if (left === right) return b.start - a.start;
      if (left == null || right == null) return left == null ? 1 : -1;
      return (left > right ? 1 : -1) * sort.direction;
    });

    columns.forEach(([name], index) => {
      const th = element('th');
      th.scope = 'col';
      if (sort.column === index) th.setAttribute('aria-sort', sort.direction > 0 ? 'ascending' : 'descending');
      const button = element('button', 'execution-sort', name);
      button.type = 'button';
      button.onclick = () => {
        sort = { column: index, direction: sort.column === index ? -sort.direction : 1 };
        renderHistory();
        byId('HistoryHeaders').querySelectorAll('button')[index].focus({ preventScroll: true });
      };
      th.append(button);
      header.append(th);
    });

    for (const round of ordered) {
      const row = element('tr');
      row.classList.toggle('execution-selected', round.id === roundSelect.value);
      const label = element('button', 'execution-sort', `Round ${round.number}`);
      label.type = 'button';
      label.setAttribute('aria-pressed', String(round.id === roundSelect.value));
      row.onclick = () => {
        selectRound(round.id);
        [...byId('History').querySelectorAll('button')].find(button => button.textContent === label.textContent)
          ?.focus({ preventScroll: true });
      };
      const first = element('td');
      first.append(label);
      row.append(first);
      const status = round.partialStart ? `${round.status} · Partial start` : round.status;
      for (const value of [formatDay(round.start), formatDay(round.end), daysLabel(round),
        round.activeDays, round.records.length, round.completion == null ? 'Unavailable' : `${round.completion}%`, status]) {
        row.append(element('td', '', value));
      }
      body.append(row);
    }
    if (!ordered.length) {
      const row = element('tr');
      const cell = element('td', '', 'No rounds overlap this date range.');
      cell.colSpan = columns.length;
      row.append(cell);
      body.append(row);
    }
    byId('HistoryHeaders').replaceChildren(header);
    byId('History').replaceChildren(body);
  }

  function hideTooltip() {
    tooltipTarget?.removeAttribute('aria-describedby');
    tooltipTarget = null;
    tooltip.hidden = true;
  }

  function showTooltip(target, heading, lines) {
    hideTooltip();
    tooltipTarget = target;
    target.setAttribute('aria-describedby', tooltip.id);
    tooltip.replaceChildren(element('strong', '', heading), ...lines.map(line => element('span', '', line)));
    tooltip.hidden = false;
    const targetRect = target.getBoundingClientRect();
    const parentRect = tooltip.offsetParent.getBoundingClientRect();
    const left = targetRect.left - parentRect.left + targetRect.width / 2;
    tooltip.style.left = Math.max(0, Math.min(parentRect.width - tooltip.offsetWidth, left - tooltip.offsetWidth / 2)) + 'px';
    tooltip.style.top = Math.max(0, targetRect.top - parentRect.top - tooltip.offsetHeight - 8) + 'px';
  }

  function renderLegend(options) {
    const active = document.activeElement?.dataset.executionLogger;
    const fragment = document.createDocumentFragment();
    for (const { value, label } of options) {
      const button = element('button', 'execution-legend-item');
      button.type = 'button';
      button.dataset.executionLogger = value;
      button.setAttribute('aria-pressed', String(!hiddenLoggers.has(value)));
      const swatch = element('span', 'chart-legend-swatch');
      swatch.style.backgroundColor = loggerColor(value);
      button.append(swatch, element('span', '', label));
      button.onclick = () => {
        if (hiddenLoggers.has(value)) hiddenLoggers.delete(value);
        else hiddenLoggers.add(value);
        render();
      };
      fragment.append(button);
    }
    byId('Legend').replaceChildren(fragment);
    if (active) [...byId('Legend').children].find(button => button.dataset.executionLogger === active)
      ?.focus({ preventScroll: true });
  }

  function renderBars(days, names, markers) {
    const maxCount = days.reduce((max, day) => Math.max(max, day.visibleTotal), 1);
    const scale = maxCount <= 4 ? maxCount : Math.ceil(maxCount / 4) * 4;
    const ticks = Array.from({ length: Math.min(scale, 4) + 1 }, (_, index) =>
      element('span', '', scale - index * (scale <= 4 ? 1 : scale / 4)));
    byId('YAxis').replaceChildren(...ticks);
    const fragment = document.createDocumentFragment();
    for (const { day, total, segments } of days) {
      const date = formatDay(day);
      const column = element('div', 'execution-day');
      const marker = markers.get(day)?.join(' · ');
      const label = element('span', 'execution-date', date);
      const bar = element('div', 'execution-bar');
      if (marker) {
        const boundary = element('button', 'execution-marker', '◆');
        boundary.type = 'button';
        boundary.setAttribute('aria-label', `${date} · ${marker}`);
        boundary.onmouseenter = boundary.onfocus = () => showTooltip(boundary, date, [marker]);
        boundary.onmouseleave = boundary.onblur = hideTooltip;
        column.classList.add('execution-boundary');
        column.append(boundary);
      }
      for (const [key, { count, sources: attribution }] of [...segments].sort(([a], [b]) => a.localeCompare(b))) {
        const name = names.get(key);
        const segment = element('button', 'execution-segment');
        segment.type = 'button';
        segment.style.height = (count / scale) * 100 + '%';
        segment.style.backgroundColor = loggerColor(key);
        segment.setAttribute('aria-label', `${date} · ${name} · ${count} results`);
        const contribution = ((count / total) * 100).toFixed(1);
        const lines = [`Result Logger: ${name}`, `Results Logged: ${count}`,
          `Daily Total: ${total}`, `Contribution: ${contribution}%`,
          ...[...attribution].map(source => sources[source]).filter(Boolean)];
        segment.onmouseenter = segment.onfocus = () => showTooltip(segment, date, lines);
        segment.onmouseleave = segment.onblur = hideTooltip;
        bar.append(segment);
      }
      column.append(bar, label);
      fragment.append(column);
    }
    byId('Bars').replaceChildren(fragment);
  }

  function render({ scrollToStart = false } = {}) {
    hideTooltip();
    const selected = visibleRounds.find(round => round.id === roundSelect.value);
    const shown = selected ? [selected] : visibleRounds;
    const start = selected ? Math.max(range.start, selected.start) : range.start;
    const end = selected ? Math.min(range.end, selected.end ?? localDay(cache.observedAt)) : range.end;
    const records = shown.flatMap(round => round.records).filter(record => {
      const day = localDay(record.loggedAt);
      return start <= day && day <= end;
    });
    const names = new Map(contributors.map(({ value, label }) => [value, label]));
    const loggerIds = new Set(records.map(loggerKey));
    const visible = key => loggerFilter.matches(key) && !hiddenLoggers.has(key);
    const markers = new Map();
    const mark = (date, name) => markers.set(date, [...(markers.get(date) || []), name]);
    for (const round of shown) {
      mark(round.start, `Round ${round.number} ${round.partialStart ? 'first observed' : 'start'}`);
      if (round.end != null) mark(round.end, `Round ${round.number} end (${round.status})`);
    }
    const lastPage = Math.floor((end - start) / PAGE_DAYS);
    page = Math.min(page, lastPage);
    const pageStart = start + page * PAGE_DAYS;
    const pageEnd = Math.min(end, pageStart + PAGE_DAYS - 1);
    const days = dailyActivity(records, pageStart, pageEnd, visible);
    const count = records.reduce((total, record) => total + Number(visible(loggerKey(record))), 0);
    renderMetrics(selected, shown, count);
    renderLegend(contributors.filter(({ value }) => loggerIds.has(value) && loggerFilter.matches(value)));
    renderBars(days, names, markers);
    byId('ChartStatus').textContent = count === 0 ? 'No results to chart for the current filters.' : '';
    byId('Navigation').hidden = lastPage === 0;
    byId('Earlier').disabled = page === 0;
    byId('Later').disabled = page >= lastPage;
    byId('Period').textContent = `${formatDay(pageStart)} to ${formatDay(pageEnd)}`;
    if (scrollToStart) timeline.scrollLeft = 0;
    renderHistory();
  }

  const today = localDay(Date.now());
  from.value = formatDay(today - 29);
  through.value = formatDay(today);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!plansLoaded) loadPlans();
    else if (plan.value && suite.value) loadHistory(true);
    else if (plan.value && suite.disabled) loadSuites();
    else setStatus('Select a test plan and suite.');
  });
  plan.addEventListener('change', loadSuites);
  plan.addEventListener('focus', loadPlans);
  suite.addEventListener('change', () => {
    resetHistory();
    if (suite.value) loadHistory();
    else setStatus('Select a test suite.');
  });
  from.addEventListener('change', () => loadHistory());
  through.addEventListener('change', () => loadHistory());
  threshold.addEventListener('input', detect);
  roundSelect.addEventListener('change', () => selectRound(roundSelect.value));
  byId('Earlier').onclick = () => { page -= 1; render({ scrollToStart: true }); };
  byId('Later').onclick = () => { page += 1; render({ scrollToStart: true }); };
  timeline.addEventListener('scroll', hideTooltip);
  timeline.addEventListener('pointerleave', hideTooltip);
  const chartsTab = document.querySelector('#testResultsChartsTab');
  chartsTab?.addEventListener('click', loadPlans);
  chartsTab?.addEventListener('focus', () => {
    if (chartsTab.getAttribute('aria-selected') === 'true') loadPlans();
  });
  window.addEventListener('ado-connection-changed', event => {
    planRequest?.abort();
    suiteRequest?.abort();
    planRequest = suiteRequest = null;
    plansLoaded = false;
    setOptions(plan, 'Select a plan', []);
    setOptions(suite, 'Select a suite', []);
    suite.disabled = true;
    resetHistory();
    if (event.detail.connected && !form.closest('[role="tabpanel"]').hidden) loadPlans();
    else setStatus('Select a plan and suite to load execution history.');
  });
})();
