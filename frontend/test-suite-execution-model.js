((root) => {
  'use strict';

  const DAY_MS = 86400000;
  const UNKNOWN_LOGGER = 'unknown';

  function localDay(value) {
    const date = new Date(value);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS;
  }

  function formatDay(day) {
    return day == null ? 'Unavailable' : new Date(day * DAY_MS).toISOString().slice(0, 10).replaceAll('-', '/');
  }

  function parseDay(value) {
    if (!/^\d{4}\/\d{2}\/\d{2}$/.test(value)) return null;
    const day = Date.parse(value.replaceAll('/', '-')) / DAY_MS;
    return Number.isFinite(day) && formatDay(day) === value ? day : null;
  }

  function localMidnight(day) {
    const date = new Date(day * DAY_MS);
    return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).toISOString();
  }

  function detectRounds(records, { threshold, observedDay, coverageStart, activeObservations = [] }) {
    const timeline = records.map(record => ({ at: Date.parse(record.loggedAt), record }))
      .concat(activeObservations.map(observation => ({ at: Date.parse(observation.at), observation })))
      .sort((a, b) => a.at - b.at || Number(Boolean(a.observation)) - Number(Boolean(b.observation)));
    const rounds = [];
    let round;
    let days;
    let points;
    let previousActive;
    let missingPoint;
    let knownStart = false;

    function finish(status, end, confirmation = null) {
      rounds.push({
        ...round, status, end, confirmation,
        duration: (end ?? observedDay) - round.start + 1,
        activeDays: days.size, uniquePoints: missingPoint ? null : points.size,
        completion: status === 'Completed' ? 100 : null,
      });
      round = null;
      knownStart = true;
    }

    for (const { at, record, observation } of timeline) {
      const day = localDay(at);
      if (round && day > round.last + threshold) {
        finish('Inactive', round.last, round.last + threshold);
      }
      if (observation) {
        const active = observation.activeCount;
        if (round && previousActive > 0 && active === 0) finish('Completed', day);
        previousActive = active;
        continue;
      }
      if (!round) {
        round = {
          id: JSON.stringify([record.runId, record.resultId]), number: rounds.length + 1,
          start: day, last: day, records: [], partialStart: !knownStart && day - coverageStart < threshold,
        };
        days = new Set();
        points = new Set();
        missingPoint = false;
      }
      round.last = day;
      round.records.push(record);
      days.add(day);
      if (record.testPointId) points.add(record.testPointId);
      else missingPoint = true;
    }

    if (round) {
      const confirmation = round.last + threshold;
      if (confirmation < observedDay) finish('Inactive', round.last, confirmation);
      else finish('In Progress', null);
    }
    return rounds;
  }

  function loggerKey(record) {
    return record.loggerId || UNKNOWN_LOGGER;
  }

  function loggerColor(key) {
    if (key === UNKNOWN_LOGGER) return '#778395';
    let hash = 2166136261;
    for (const character of key) {
      hash = Math.imul(hash ^ character.codePointAt(0), 16777619);
    }
    const unsigned = hash >>> 0;
    return `hsl(${unsigned % 360} ${[58, 70, 82][(unsigned >>> 12) % 3]}% ${[35, 43, 52][(unsigned >>> 24) % 3]}%)`;
  }

  function loggerOptions(records) {
    const names = new Map(records.map(record => [loggerKey(record), record.loggerName]));
    const count = new Map();
    for (const name of names.values()) count.set(name, (count.get(name) || 0) + 1);
    return [...names].sort(([a, left], [b, right]) => left.localeCompare(right) || a.localeCompare(b))
      .map(([value, name]) => ({ value, label: count.get(name) > 1 ? `${name} (${value})` : name }));
  }

  function dailyActivity(records, start, end, visible) {
    const days = Array.from({ length: end - start + 1 }, (_, index) => ({
      day: start + index, total: 0, visibleTotal: 0, segments: new Map(),
    }));
    for (const record of records) {
      const day = days[localDay(record.loggedAt) - start];
      if (!day) continue;
      day.total += 1;
      const key = loggerKey(record);
      if (!visible(key)) continue;
      day.visibleTotal += 1;
      if (!day.segments.has(key)) day.segments.set(key, { count: 0, sources: new Set() });
      const segment = day.segments.get(key);
      segment.count += 1;
      segment.sources.add(record.loggerSource);
    }
    return days;
  }

  const model = {
    localDay, formatDay, parseDay, localMidnight, detectRounds, loggerKey, loggerColor, loggerOptions, dailyActivity,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = model;
  else root.TestSuiteExecutionModel = model;
})(globalThis);
