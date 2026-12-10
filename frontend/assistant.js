(() => {
  const el = (id) => document.getElementById(id);
  const token = el('copilotToken');
  const connect = el('connectAiButton');
  const disconnect = el('disconnectAiButton');
  const input = el('chatInput');
  const ids = el('chatContextIds');
  const messages = el('chatMessages');
  const toggle = el('chatToggle');
  const box = el('chatbox');
  let connected = false;
  let connecting = false;
  let busy = false;
  let history = [];
  let historyScope = null;

  const pageContext = window.AiPageContext;
  let conversationRevision = 0;
  const connectedLabel = 'Copilot connected · Auto';

  function updateContextIndicator() {
    const { currentPage, workItem, statistics, dataState, testSuite } = pageContext.capture().snapshot;
    const page = [currentPage.section, currentPage.tab, currentPage.view].filter(Boolean).join(' / ');
    const details = [];
    if (workItem?.id) details.push(`#${workItem.id}`);
    if (testSuite?.id) details.push(`Test Suite ${testSuite.id}`);
    if (statistics?.selectedTestPoints != null) details.push(`${statistics.selectedTestPoints} selected`);
    if (statistics?.filteredTestCases != null) details.push(pageContext.countText(statistics));
    if (dataState === 'loading') details.push('Loading…');
    if (dataState === 'unloaded' && currentPage.section === 'Test Results') details.push('No test suite loaded');
    if (dataState === 'awaitingCycle') details.push('Choose a regression cycle');
    if (dataState === 'error') details.push('Data unavailable');
    const label = [page, ...details].filter(Boolean).join(' · ');
    const indicator = el('chatPageContext');
    const text = label ? `Current context · ${label}` : '';
    if (indicator.textContent !== text) indicator.textContent = text;
  }

  function controls() {
    connect.disabled = connecting || busy || !token.value.trim();
    disconnect.disabled = !connected || connecting || busy;
    token.disabled = connecting || busy;
    input.disabled = !connected || connecting || busy;
    el('chatSend').disabled = !connected || connecting || busy || !input.value.trim();
    el('chatNew').disabled = connecting || busy;
    ids.disabled = connecting || busy;
    el('aiConnectProgress').hidden = !connecting;
  }

  function error(message = '') {
    el('aiSetupError').textContent = message;
    el('aiSetupError').hidden = !message;
  }

  function resetChat() {
    conversationRevision += 1;
    history = [];
    historyScope = null;
    messages.replaceChildren();
    input.value = '';
  }

  function status(data) {
    connected = data.connected === true;
    el('aiSetupStatus').textContent = connected ? 'Copilot connected' : 'Not connected';
    el('chatStatus').textContent = connected ? connectedLabel : 'Connect to Copilot in Setup to start.';
    el('chatSetup').hidden = connected;
    controls();
  }

  function message(text, role) {
    const node = document.createElement('div');
    node.className = `message ${role}`;
    node.textContent = text;
    messages.appendChild(node);
    messages.scrollTop = messages.scrollHeight;
    return node;
  }

  function showChat(show) {
    box.classList.toggle('hidden', !show);
    toggle.setAttribute('aria-expanded', String(show));
    if (show) { controls(); updateContextIndicator(); }
    if (show && connected && !busy) input.focus();
    if (!show) toggle.focus();
  }

  toggle.addEventListener('click', () => showChat(box.classList.contains('hidden')));
  el('chatClose').addEventListener('click', () => showChat(false));
  box.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') showChat(false);
  });
  el('chatSetup').addEventListener('click', () => {
    document.querySelector('#main-tab-0')?.click();
    token.focus();
    showChat(false);
    token.focus();
  });
  token.addEventListener('input', () => { error(); controls(); });
  input.addEventListener('input', controls);
  pageContext.subscribe(() => {
    if (!box.classList.contains('hidden')) updateContextIndicator();
  });
  window.addEventListener('ado-connection-changed', ({ detail }) => {
    if (!detail.connected) {
      resetChat();
      ids.value = '';
      controls();
    }
  });
  el('chatNew').addEventListener('click', () => {
    if (busy || connecting) return;
    resetChat();
    ids.value = '';
    controls();
    if (connected) input.focus();
  });

  connect.addEventListener('click', async () => {
    if (connect.disabled) return;
    connecting = true;
    error();
    resetChat();
    el('aiSetupStatus').textContent = 'Connecting to Copilot…';
    el('chatStatus').textContent = 'Connecting to Copilot…';
    controls();
    try {
      status(await api('/api/chat/connect', { method: 'POST', body: JSON.stringify({ token: token.value.trim() }) }));
      token.value = '';
    } catch (err) {
      status({ connected: false });
      error(err.message);
    } finally {
      connecting = false;
      controls();
    }
  });

  disconnect.addEventListener('click', async () => {
    if (disconnect.disabled) return;
    connecting = true;
    controls();
    error();
    try {
      status(await api('/api/chat/disconnect', { method: 'POST' }));
      token.value = '';
      resetChat();
    } catch (err) { error(err.message); }
    finally { connecting = false; controls(); }
  });

  el('chatForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (!question || !connected || connecting || busy) return;
    const contextIds = ids.value.trim() ? ids.value.trim().split(/[\s,;]+/) : [];
    if (contextIds.length > 20 || contextIds.some((id) => !/^[1-9][0-9]{0,9}$/.test(id))) {
      el('chatStatus').textContent = 'Enter up to 20 positive work-item IDs, separated by commas or spaces.';
      ids.focus();
      return;
    }
    const { snapshot, scope } = pageContext.capture();
    const revision = conversationRevision;
    busy = true;
    input.value = '';
    controls();
    message(question, 'user');
    const reply = message('Thinking…', 'ai');
    try {
      const conversation = historyScope === scope ? history : [];
      const data = await api('/api/chat', {
        method: 'POST',
        body: JSON.stringify({
          message: question, history: conversation, ids: contextIds, pageContext: snapshot,
        }),
      });
      if (revision !== conversationRevision) return;
      reply.textContent = data.answer;
      historyScope = scope;
      history = [...conversation, { role: 'user', content: question }, { role: 'assistant', content: data.answer.slice(0, 16000) }];
      history = history.slice(-20);
      el('chatStatus').textContent = data.contextIds.length
        ? `${connectedLabel} · Attached ${data.contextIds.join(', ')}` : connectedLabel;
    } catch (err) {
      if (revision !== conversationRevision) return;
      reply.textContent = err.message;
      reply.classList.add('error');
      input.value = question;
    } finally {
      busy = false;
      controls();
      messages.scrollTop = messages.scrollHeight;
      if (!box.classList.contains('hidden')) input.focus();
    }
  });

  window.AiAssistant = { isConnected: () => connected };
  controls();
  updateContextIndicator();
  api('/api/chat/status').then(status).catch((err) => {
    status({ connected: false });
    error(err.message);
  });
})();
