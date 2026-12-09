(function (root) {
  'use strict';
  const stages = ['round1', 'round2', 'round3', 'single', 'manual'];
  const roundStages = ['round1', 'round2', 'round3'];
  const editableOutcomes = ['Not Executed', 'Passed', 'Failed', 'Timeout', 'Blocked'];
  const otherOutcomes = 'Other outcomes';
  const standardOutcomes = new Set(editableOutcomes);
  const outcomeCategory = value => !value || value === 'Not Executed (local)' ? 'Not Executed'
    : standardOutcomes.has(value) ? value : otherOutcomes;
  function outcomeOptions(rows, stage) {
    const values = rows.some(row => outcomeCategory(row[stage]) === otherOutcomes)
      ? [...editableOutcomes, otherOutcomes] : editableOutcomes;
    return values.map(value => ({ value, label: value }));
  }
  const roundOutcomes = ['Passed', 'Failed', 'Timeout'];
  const outcomes = ['Not Executed', 'In Progress', 'Passed', 'Failed', 'Blocked', 'Aborted',
    'Inconclusive', 'Timeout', 'Error', 'Warning', 'Not Applicable', 'Paused', 'Unspecified'];
  const columns = [
    ['id', 'ID'], ['title', 'Title'], ['script', 'Automation Script Name'],
    ['round1', '1st Round Result'], ['round2', '2nd Round Result'], ['round3', '3rd Round Result'],
    ['single', 'Single Run'], ['manual', 'Manual Run'], ['comments', 'Comments'],
    ['solution', 'Solution'], ['defects', 'Defect'],
  ];
  const displayColumns = columns;
  const emptyIdentity = '00000000-0000-0000-0000-000000000000';

  function normalize(rows, context) {
    return rows.map(row => {
      const saved = context.records[row.key] || {};
      const testerId = String(row.testerId || '').toLowerCase();
      const testerKey = !row.testerKnown ? 'unknown'
        : !testerId || testerId === emptyIdentity ? 'unassigned' : testerId;
      const tester = testerKey === 'unknown' ? 'Unknown / unverified'
        : testerKey === 'unassigned' ? 'Unassigned' : row.tester || testerId;
      const result = { ...row, tester, testerKey, script: saved.scriptOverride ?? row.script, importedScript: row.script,
        comments: saved.comments || '', solution: saved.solution || '', defects: saved.defects || [],
        sources: { script: saved.scriptOverride == null ? 'ADO' : 'Local override' }, selected: {} };
      for (const stage of stages) {
        const snapshot = saved.snapshots?.[stage];
        const candidates = snapshot?.executions || [];
        const selection = saved.selections?.[stage];
        const chosen = candidates.find(item => item.runId === selection?.runId && item.resultId === selection?.resultId)
          || (candidates.length === 1 ? candidates[0] : null);
        result.selected[stage] = chosen;
        if (saved.overrides?.[stage]) {
          result[stage] = saved.overrides[stage]; result.sources[stage] = 'Local override';
        } else if (snapshot?.outcome) {
          result[stage] = snapshot.outcome; result.sources[stage] = `${snapshot.source} snapshot`;
        } else if (chosen) {
          result[stage] = chosen.outcome; result.sources[stage] = 'Legacy ADO snapshot';
        } else {
          result[stage] = candidates.length > 1 ? 'Unassigned (multiple results)' : 'Not Executed';
          result.sources[stage] = candidates.length > 1 ? 'Choose a saved execution' : 'Empty (no saved result)';
        }
      }
      result.executions = Object.fromEntries(stages.map(stage => [stage, saved.snapshots?.[stage]?.executions || []]));
      return result;
    });
  }
  function matches(row, filters) {
    return Object.entries(filters).every(([key, filter]) => {
      const value = key === 'defects' ? row.defects.join(', ') : String(row[key] ?? '');
      if (filter.values) {
        const category = key === 'tester' ? row.testerKey : outcomeCategory(value);
        return typeof filter.values.has === 'function' ? !filter.values.size || filter.values.has(category)
          : !filter.values.length || filter.values.includes(category);
      }
      if (filter.mode === 'empty' || filter.mode === 'unlinked') return !value.trim();
      if (filter.mode === 'notEmpty' || filter.mode === 'linked') return Boolean(value.trim());
      const text = (filter.text || '').trim();
      if (!text) return true;
      if (key === 'id' && filter.mode === 'exact') return String(row.id) === text;
      if (key === 'defects') return row.defects.some(id => String(id) === text);
      return value.toLocaleLowerCase().includes(text.toLocaleLowerCase());
    });
  }
  const textCompare = (a, b) => String(a).toLocaleLowerCase().localeCompare(String(b).toLocaleLowerCase());
  function compare(a, b, key) {
    if (key === 'id') return a.id - b.id;
    if (key === 'defects') {
      if (!a.defects.length || !b.defects.length) return a.defects.length - b.defects.length;
      const left = [...a.defects].sort((x, y) => x - y), right = [...b.defects].sort((x, y) => x - y);
      for (let i = 0; i < Math.min(left.length, right.length); i++) if (left[i] !== right[i]) return left[i] - right[i];
      return left.length - right.length;
    }
    if (stages.includes(key)) {
      const rank = value => outcomes.includes(value) ? outcomes.indexOf(value) : outcomes.length;
      return rank(a[key]) - rank(b[key]) || textCompare(a[key], b[key]);
    }
    return textCompare(a[key] || '', b[key] || '');
  }
  function process(rows, filters = {}, sort = null, showRound3 = true) {
    if (!showRound3) {
      const { round3, ...visibleFilters } = filters;
      filters = visibleFilters;
      if (sort?.key === 'round3') sort = null;
    }
    const filtered = rows.filter(row => matches(row, filters));
    if (!sort) return filtered;
    return filtered.map((row, index) => ({ row, index })).sort((a, b) =>
      compare(a.row, b.row, sort.key) * (sort.direction === 'asc' ? 1 : -1) || a.index - b.index).map(item => item.row);
  }
  function page(rows, number, size) {
    const total = Math.ceil(rows.length / size);
    const current = Math.max(1, Math.min(number, total || 1));
    return { current, total, rows: rows.slice((current - 1) * size, current * size) };
  }
  function roundOutcomeCounts(rows) {
    const counts = Object.fromEntries(roundStages.map(stage =>
      [stage, Object.fromEntries(roundOutcomes.map(value => [value, 0]))]));
    for (const row of rows) {
      for (const stage of roundStages) {
        if (roundOutcomes.includes(row[stage])) counts[stage][row[stage]]++;
      }
    }
    return counts;
  }
  function nextSort(sort, key) {
    return sort?.key !== key ? { key, direction: 'asc' }
      : sort.direction === 'asc' ? { key, direction: 'desc' } : null;
  }
  function parseDefects(value) {
    if (!value.trim()) return [];
    const tokens = value.trim().split(/[,\s;]+/);
    if (tokens.length > 50 || tokens.some(token => !/^[0-9]{1,10}$/.test(token)
        || Number(token) < 1 || Number(token) > 2147483647)) {
      throw new Error('Enter positive numeric defect IDs separated by commas or spaces (at most 50).');
    }
    return [...new Set(tokens.map(Number))];
  }
  const api = { stages, roundStages, editableOutcomes, outcomeOptions, roundOutcomes, outcomes, columns, displayColumns, normalize,
    matches, process, page, roundOutcomeCounts, nextSort, parseDefects };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RegressionTrackerModel = api;
})(typeof window === 'undefined' ? globalThis : window);
