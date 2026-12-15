(() => {
  'use strict';

  const form = document.querySelector('#executionAnalyticsForm');
  if (!form) return;
  const {
    localDay, formatDay, parseDay, localMidnight, detectRounds, loggerKey, loggerColor, loggerOptions, dailyActivity,
  } = window.TestSuiteExecutionModel;
  const byId = name => document.getElementById('execution' + name);
  const from = byId('From');
  const through = byId('Through');
  const threshold = byId('Threshold');
  const hideTrailingIdle = byId('HideTrailingIdle');
  const refresh = byId('Refresh');
  const roundSelect = byId('Round');
  const content = byId('Content');
  const loading = byId('Loading');
  const tooltip = byId('Tooltip');
  const timeline = byId('Timeline');
  const PAGE_DAYS = 90;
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

  let suiteContext;
  let automaticStart = true;
  let historyRequest;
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

  function setOptions(select, placeholder, options) {
    const selected = select.value;
    select.replaceChildren(new Option(placeholder, ''), ...options.map(({ id, name }) => new Option(name, id)));
    if ([...select.options].some(option => option.value === selected)) select.value = selected;
  }

  function clear() {
    historyRequest?.abort();
    historyRequest = null;
    suiteContext = null;
    refresh.disabled = true;
    loading.hidden = true;
    content.hidden = true;
    hideTooltip();
    cache = null;
    range = null;
    automaticStart = true;
    from.value = '';
    through.value = formatDay(localDay(Date.now()));
    roundSelect.value = '';
    page = 0;
    hiddenLoggers = new Set();
    loggerFilter.clear();
    setStatus('Load Charts to see execution history for the suite in the URL.');
  }

  function dateRange() {
    const end = parseDay(through.value.trim());
    const start = automaticStart ? Math.min(cache.earliestDay ?? end, end) : parseDay(from.value.trim());
    if (start == null || end == null || start > end || end > localDay(Date.now())) {
      setStatus('Enter a valid date range in YYYY/MM/DD format, ending today or earlier.', true);
      return null;
    }
    return { start, end };
  }

  async function loadHistory() {
    if (!suiteContext) return;
    historyRequest?.abort();
    const controller = new AbortController();
    historyRequest = controller;
    loading.hidden = false;
    setStatus('Retrieving test runs and results from Azure DevOps…');
    const params = new URLSearchParams(suiteContext);
    const next = { records: [], earliestDay: null, complete: false };
    let scheduled = false;

    function applyBatch(batch) {
      if (controller.signal.aborted) return;
      if (batch.error) throw new Error(batch.error);
      for (const record of batch.records) {
        const day = localDay(record.loggedAt);
        next.earliestDay = Math.min(next.earliestDay ?? day, day);
        next.records.push(record);
      }
      next.observedAt = batch.observedAt;
      next.warnings = batch.warnings;
      next.historicalActiveAvailable = batch.historicalActiveAvailable;
      next.complete = batch.complete === true;
      cache = next;
      if (!scheduled && !next.complete) {
        scheduled = true;
        requestAnimationFrame(() => {
          scheduled = false;
          if (historyRequest === controller && !next.complete && next.records.length) showHistory();
        });
      }
    }

    try {
      const response = await fetch(`${endpoint}/history?${params}`, {
        signal: controller.signal, cache: 'no-store', headers: { Accept: 'application/x-ndjson' },
      });
      if (!response.ok || !response.headers.get('Content-Type')?.includes('application/x-ndjson')) {
        const result = await response.json().catch(() => ({}));
        if (!response.ok) throw new Error(result.error || 'Unable to read Azure DevOps execution data.');
        applyBatch({ ...result, complete: true });
      } else {
        const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
        let buffer = '';
        try {
          for (;;) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += value;
            const lines = buffer.split('\n');
            buffer = lines.pop();
            for (const line of lines) if (line) applyBatch(JSON.parse(line));
          }
          if (buffer.trim()) applyBatch(JSON.parse(buffer));
        } finally {
          reader.releaseLock();
        }
      }
      if (controller.signal.aborted) return;
      if (!next.complete) throw new Error('History loading stopped before Azure DevOps finished. Refresh to retry.');
      showHistory();
    } catch (error) {
      if (!controller.signal.aborted) {
        if (next.records.length) showHistory();
        setStatus(error.message, true);
      }
    } finally {
      if (historyRequest === controller) {
        loading.hidden = true;
        historyRequest = null;
      }
    }
  }

  function showHistory() {
    if (!cache) return;
    range = dateRange();
    if (!range) {
      content.hidden = true;
      return;
    }
    if (automaticStart && cache.earliestDay !== null) from.value = formatDay(cache.earliestDay);
    const warnings = cache.warnings || {};
    const records = cache.records;
    const notes = ['Dates use this browser’s time zone. Activity dates use creation and execution-completion times as a proxy for publication.'];
    if (!cache.complete) notes.push('The chart shows results found so far. Dates and round summaries may change as older runs are read.');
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
    setStatus(!cache.complete ? 'Showing results so far. Loading the rest of the suite history…'
      : records.length ? 'Execution history loaded.' : 'No verifiable execution records were found for this suite.');
  }

  function detect() {
    if (!cache || !range) return;
    const inactivity = threshold.valueAsNumber;
    if (!Number.isInteger(inactivity) || inactivity < 1 || inactivity > 10) return;
    const completeData = cache.complete && !cache.warnings?.failedRuns && !cache.warnings?.missingRecordData;
    const observedDay = localDay(cache.observedAt);
    rounds = detectRounds(cache.records, {
      threshold: inactivity, observedDay,
      coverageStart: (cache.earliestDay ?? range.start) - (completeData ? inactivity : 0),
      activeObservations: completeData && cache.historicalActiveAvailable ? cache.activeObservations : undefined,
    });
    visibleRounds = rounds.filter(round => round.start <= range.end && (round.end ?? observedDay) >= range.start);
    setOptions(roundSelect, 'All Rounds', visibleRounds.map(round => ({
      id: round.id, name: `Round ${round.number} · ${formatDay(round.start)} · ${round.status}`,
    })).reverse());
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
    let lastActivity = null;
    const records = shown.flatMap(round => round.records).filter(record => {
      const day = localDay(record.loggedAt);
      if (day < start || day > end) return false;
      lastActivity = Math.max(lastActivity ?? day, day);
      return true;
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
    const chartEnd = hideTrailingIdle.checked ? (lastActivity ?? end) : end;
    const lastPage = Math.floor((chartEnd - start) / PAGE_DAYS);
    page = Math.min(page, lastPage);
    const pageStart = start + page * PAGE_DAYS;
    const pageEnd = Math.min(chartEnd, pageStart + PAGE_DAYS - 1);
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

  function bindCalendar(field, picker, button) {
    const isoDate = day => day == null ? '' : formatDay(day).replaceAll('/', '-');
    button.addEventListener('click', () => {
      const today = localDay(Date.now());
      const end = parseDay(through.value.trim()) ?? today;
      picker.min = field === through && !automaticStart ? isoDate(parseDay(from.value.trim())) : '';
      picker.max = isoDate(field === from ? Math.min(end, today) : today);
      picker.value = isoDate(parseDay(field.value.trim()));
      if (!picker.validity.valid) picker.value = '';
      picker.showPicker();
    });
    picker.addEventListener('change', () => {
      if (!picker.value) return;
      field.value = picker.value.replaceAll('-', '/');
      field.dispatchEvent(new Event('change', { bubbles: true }));
    });
  }

  through.value = formatDay(localDay(Date.now()));
  bindCalendar(from, byId('FromPicker'), byId('FromCalendar'));
  bindCalendar(through, byId('ThroughPicker'), byId('ThroughCalendar'));
  form.addEventListener('submit', event => {
    event.preventDefault();
    loadHistory();
  });
  from.addEventListener('change', () => {
    automaticStart = !from.value.trim();
    page = 0;
    showHistory();
  });
  through.addEventListener('change', () => {
    page = 0;
    showHistory();
  });
  threshold.addEventListener('input', detect);
  hideTrailingIdle.addEventListener('change', () => render());
  roundSelect.addEventListener('change', () => selectRound(roundSelect.value));
  byId('Earlier').onclick = () => { page -= 1; render({ scrollToStart: true }); };
  byId('Later').onclick = () => { page += 1; render({ scrollToStart: true }); };
  timeline.addEventListener('scroll', hideTooltip);
  timeline.addEventListener('pointerleave', hideTooltip);
  window.TestSuiteExecution = {
    clear,
    loadSuite({ planId, suiteId }) {
      suiteContext = { planId, suiteId };
      refresh.disabled = false;
      loadHistory();
    },
  };
})();
