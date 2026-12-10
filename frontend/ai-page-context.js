(() => {
  const providers = new Map();
  const listeners = new Set();

  function notify() {
    for (const listener of listeners) listener();
  }

  function register(page, provider) {
    providers.set(page, provider);
    notify();
  }

  function capture() {
    const main = document.querySelector('.main-tab[aria-selected="true"]');
    const results = main?.id === 'main-tab-1'
      ? document.querySelector('.test-results-subtab[aria-selected="true"]') : null;
    const work = main?.id === 'main-tab-2'
      ? document.querySelector('.work-tab[aria-selected="true"]') : null;
    const workPage = work?.dataset.workTab;
    const section = main?.textContent.trim();
    const tab = results?.textContent.trim()
      || (workPage && document.querySelector(`[data-work-page="${workPage}"] h3`)?.textContent.trim());
    const page = results?.getAttribute('aria-controls') || workPage || main?.id;
    const { datasetKey, view, ...data } = providers.get(page)?.() || {};
    const scope = JSON.stringify([page, data.adoSessionGeneration, datasetKey]);
    return {
      scope,
      snapshot: { schemaVersion: 1, currentPage: { section, tab, view }, ...data },
    };
  }

  function caseCounts(total, filtered, idOf) {
    const uniqueCount = rows => new Set(rows.map(idOf)).size;
    return {
      totalTestCases: uniqueCount(total), filteredTestCases: uniqueCount(filtered),
      totalTestPoints: total.length, filteredTestPoints: filtered.length,
    };
  }

  function countText({ filteredTestCases, totalTestCases, filteredTestPoints, totalTestPoints }) {
    const points = filteredTestPoints !== filteredTestCases || totalTestPoints !== totalTestCases
      ? ` (${filteredTestPoints} of ${totalTestPoints} test points)` : '';
    return `Showing ${filteredTestCases} of ${totalTestCases} test cases${points}`;
  }

  function limitList(key, values, limit) {
    const items = Array.isArray(values) ? values : [...values];
    return { [key]: items.slice(0, limit), [key + 'Total']: items.length };
  }

  window.AiPageContext = {
    capture, register, notify, caseCounts, countText, limitList,
    subscribe: listener => listeners.add(listener),
  };

  // Navigation already publishes active tabs through their ARIA state.
  const observer = new MutationObserver(notify);
  const observeNavigation = () => {
    for (const tabList of document.querySelectorAll('.main-tabs, .test-results-subtabs, .work-tabs, .work-type-panel')) {
      observer.observe(tabList, { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
    }
    notify();
  };
  document.addEventListener('DOMContentLoaded', observeNavigation, { once: true });
})();
