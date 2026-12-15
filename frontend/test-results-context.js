(() => {
  'use strict';

  const heading = document.querySelector('#testResultsContext');
  if (!heading) return;
  const inputs = new Set();
  const urlListeners = new Set();
  let url = '';

  function setUrl(value) {
    if (url === value) return;
    url = value;
    for (const input of inputs) input.value = value;
    heading.textContent = 'Load a suite to display its Test Plan and Test Suite names.';
    for (const listener of urlListeners) listener(value);
  }

  function registerUrl(input) {
    if (!input || inputs.has(input)) return;
    inputs.add(input);
    if (url) input.value = url;
    else if (input.value) setUrl(input.value);
    for (const event of ['input', 'change']) {
      input.addEventListener(event, () => setUrl(input.value));
    }
  }

  function update(data, sourceUrl) {
    if (sourceUrl.trim() !== url.trim()) return;
    heading.textContent = `Test Plan: ${data.planName} (${data.planId}) \u00b7 Test Suite: ${data.suiteName} (${data.suiteId})`;
  }

  window.TestResultsContext = { registerUrl, update, subscribeUrl: listener => urlListeners.add(listener) };
  registerUrl(document.querySelector('#testPlanUrl'));
  registerUrl(document.querySelector('#testChartsUrl'));
  window.addEventListener('ado-connection-changed', () => {
    heading.textContent = 'Load a suite to display its Test Plan and Test Suite names.';
  });
})();
