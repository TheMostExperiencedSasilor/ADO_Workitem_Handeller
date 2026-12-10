(() => {
  'use strict';

  function create({ id, label, allLabel, searchPlaceholder, summarize, onChange }) {
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.id = id;
    trigger.className = 'multi-filter-trigger';
    trigger.setAttribute('aria-expanded', 'false');

    const summary = document.createElement('span');
    trigger.append(summary);

    const menu = document.createElement('div');
    menu.className = 'multi-filter-menu';
    menu.id = id + '-menu';
    menu.setAttribute('role', 'group');
    menu.setAttribute('aria-label', label);

    const search = searchPlaceholder ? document.createElement('input') : null;
    if (search) {
      search.type = 'search';
      search.placeholder = searchPlaceholder;
      search.setAttribute('aria-label', searchPlaceholder.replace(/\.{3}$/, ''));
      menu.append(search);
    }

    function checkbox(labelText, onToggle) {
      const row = document.createElement('label');
      const input = document.createElement('input');
      input.type = 'checkbox';
      const name = document.createElement('span');
      name.textContent = labelText;
      row.append(input, name);
      input.onchange = () => onToggle(input.checked);
      return { row, input };
    }

    const all = checkbox('Select All', checked => change(checked ? new Set(options.keys()) : new Set()));
    const list = document.createElement('div');
    list.className = 'multi-filter-options';
    const footer = document.createElement('div');
    footer.className = 'multi-filter-actions';
    function action(label, handler) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary-button';
      button.textContent = label;
      button.onclick = handler;
      return button;
    }
    const clear = action('Clear Selection', () => change(new Set()));
    const done = action('Done', () => close(true));
    footer.append(clear, done);
    menu.append(all.row, list, footer);

    let options = new Map();
    let selected = new Set();
    let open = false;
    let listeners;
    let scrollContainer;
    const choices = new Map();

    const activeValues = () => selected.size === options.size ? new Set() : selected;

    function update() {
      const active = activeValues();
      const value = active.size === 1 ? options.get(active.values().next().value)?.label
        : active.size ? (summarize?.(active.size) || `${active.size} selected`) : allLabel;
      summary.textContent = value;
      trigger.title = value;
      trigger.setAttribute('aria-label', `${label}: ${value}`);
      trigger.classList.toggle('active', Boolean(active.size));
      all.input.checked = options.size > 0 && selected.size === options.size;
      all.input.indeterminate = selected.size > 0 && selected.size < options.size;
      all.input.disabled = options.size === 0;
      clear.disabled = !selected.size;
      for (const [key, choice] of choices) choice.input.checked = selected.has(key);
    }

    function change(values) {
      selected = values;
      update();
      onChange();
    }

    function searchOptions() {
      const query = search?.value.trim().toLowerCase() || '';
      let matches = 0;
      for (const [key, choice] of choices) {
        const { label, searchText = '' } = options.get(key);
        choice.row.hidden = !`${label} ${searchText}`.toLowerCase().includes(query);
        if (!choice.row.hidden) matches++;
      }
      empty.hidden = matches > 0;
      empty.textContent = options.size ? 'No matching options' : 'No options available';
    }

    const empty = document.createElement('p');
    if (search) search.oninput = searchOptions;

    function renderChoices() {
      choices.clear();
      for (const [key, option] of options) {
        choices.set(key, checkbox(option.label, checked => {
          const next = new Set(selected);
          if (checked) next.add(key);
          else next.delete(key);
          change(next);
        }));
      }
      list.replaceChildren(...Array.from(choices.values(), choice => choice.row), empty);
      searchOptions();
      update();
    }

    function position() {
      const rect = trigger.getBoundingClientRect();
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const clip = scrollContainer?.getBoundingClientRect();
      if (!rect.width || rect.bottom <= 0 || rect.top >= height ||
          (clip && (rect.right <= clip.left || rect.left >= clip.right))) {
        close();
        return;
      }
      const gutter = 8;
      const menuWidth = Math.min(Math.max(rect.width, 240), 360, width - gutter * 2);
      const below = height - rect.bottom - gutter;
      const above = rect.top - gutter;
      const upward = below < 230 && above > below;
      menu.style.width = menuWidth + 'px';
      menu.style.left = Math.max(gutter, Math.min(rect.left, width - menuWidth - gutter)) + 'px';
      menu.style.maxHeight = Math.min(320, Math.max(0, upward ? above : below) - 4) + 'px';
      menu.style.top = upward ? 'auto' : Math.max(gutter, rect.bottom + 4) + 'px';
      menu.style.bottom = upward ? height - rect.top + 4 + 'px' : 'auto';
    }

    function close(focusTrigger = false) {
      if (!open) return;
      open = false;
      listeners?.abort();
      listeners = null;
      scrollContainer = null;
      menu.remove();
      choices.clear();
      list.replaceChildren();
      trigger.setAttribute('aria-expanded', 'false');
      trigger.removeAttribute('aria-controls');
      if (focusTrigger) trigger.focus({ preventScroll: true });
    }

    trigger.onclick = () => {
      if (open) { close(true); return; }
      open = true;
      if (search) search.value = '';
      scrollContainer = trigger.closest('.planner-table-wrap, .rt-table-wrap');
      document.body.append(menu);
      trigger.setAttribute('aria-expanded', 'true');
      trigger.setAttribute('aria-controls', menu.id);
      renderChoices();
      position();
      if (!open) return;
      (search || (all.input.disabled ? done : all.input)).focus({ preventScroll: true });

      listeners = new AbortController();
      const options = { signal: listeners.signal };
      const dismissOutside = event => {
        if (!trigger.contains(event.target) && !menu.contains(event.target)) close();
      };
      document.addEventListener('pointerdown', dismissOutside, options);
      document.addEventListener('focusin', dismissOutside, options);
      document.addEventListener('keydown', event => {
        if (event.key === 'Escape') {
          event.preventDefault();
          close(true);
        }
      }, options);
      window.addEventListener('scroll', position, { ...options, capture: true });
      window.addEventListener('resize', position, options);
    };

    update();
    return {
      trigger, activeValues, close,
      activeLabels: () => [...activeValues()].map(value => options.get(value).label),
      matches: value => !selected.size || selected.size === options.size || selected.has(value),
      clear() { close(); selected = new Set(); update(); },
      setOptions(entries) {
        const previous = options;
        const wasAll = previous.size > 0 && selected.size === previous.size;
        options = new Map(entries.map(option => [option.value, option]));
        if (options.size === previous.size && [...options].every(([key, option]) =>
          previous.get(key)?.label === option.label && previous.get(key)?.searchText === option.searchText)) return;
        selected = wasAll ? new Set(options.keys()) : new Set([...selected].filter(value => options.has(value)));
        if (open) {
          const focused = [...choices].find(([, choice]) => choice.input === document.activeElement);
          renderChoices();
          if (focused) (choices.get(focused[0])?.input || search || done).focus({ preventScroll: true });
          position();
        } else update();
      },
    };
  }

  function testerOptions(rows, keyOf, labelOf) {
    const names = new Map();
    for (const row of rows) {
      const key = keyOf(row);
      const email = row.testerEmail || names.get(key)?.email;
      names.set(key, { name: labelOf(row), email });
    }
    if (!names.has('unassigned')) names.set('unassigned', { name: 'Unassigned' });
    const counts = new Map();
    for (const { name } of names.values()) counts.set(name, (counts.get(name) || 0) + 1);
    return [...names].sort(([a, left], [b, right]) => left.name.localeCompare(right.name) || a.localeCompare(b))
      .map(([value, { name, email }]) => ({
        value, label: counts.get(name) > 1 ? `${name} (${email || value})` : name,
        searchText: email,
      }));
  }

  window.MultiSelectFilter = { create, testerOptions };
})();
