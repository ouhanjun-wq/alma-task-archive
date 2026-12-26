(() => {
  'use strict';
  if (window.HUDWorkbook?.mount) return;

  const mounted = new Map();
  let nextPanel = 0;
  const statuses = { open: '待完成', review: '待复核', done: '已完成' };
  const markers = { open: '○', review: '◇', done: '✓' };
  const labels = { main: '主目标', child: '子目标', keep: '保留项' };
  const phases = new Set(['待建立', '进行中', '待复核', '已完成']);
  const summaries = new Set(['已核实执行回稿', '有回执，执行待核', '暂无执行凭证']);
  const restricted = /[\x00-\x1f\u202a-\u202e\u2066-\u2069]|https?:|www\.|@|\/Users\/|凭据|私钥|密码|哨兵|原话|bearer|secret|sentinel|canary|api[-_ ]?key|sk-/i;
  const modelFormat = /^[\w .:/+()-]{1,60}$/;
  const idFormat = /^[\w.:-]{1,128}$/;
  const text = (s, fallback = '') => typeof s === 'string' && s.length <= 72 && !restricted.test(s) ? s.trim() || fallback : fallback;
  const id = s => typeof s === 'string' && idFormat.test(s) && !restricted.test(s) ? s : '';

  function node(tag, className, value) {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (value) el.textContent = value;
    return el;
  }

  function button(label, key, fn) {
    const el = node('button', 'wb-button', label);
    el.type = 'button';
    el.dataset.wbFocus = key;
    el.addEventListener('click', fn);
    return el;
  }

  function snapshot(context) {
    const raw = window.HUDGoals?.snapshot?.(context);
    if (!raw || raw.scope !== context.scope || raw.threadId !== context.threadId || !Array.isArray(raw.items)) return null;
    const items = raw.items.flatMap(item => {
      if (!id(item?.id) || !Object.hasOwn(labels, item.kind) || !Object.hasOwn(statuses, item.status)) return [];
      const run = id(item.runId);
      const slots = Array.isArray(item.slots) && item.slots.length ? item.slots
        : item.summary === '已核实执行回稿' ? [item] : [];
      const executions = run ? slots.flatMap(slot => {
        if (!id(slot?.slotKey) || (slot.runId && slot.runId !== run) || !modelFormat.test(slot.model || '')) return [];
        const name = text(window.__HUD_SLOT_LABEL__?.(slot.slotKey,slot.model)||slot.model);
        return name && !/^(unknown|n\/a)$/i.test(name) ? [{ name, owner: text(slot.owner) }] : [];
      }) : [];
      return [{
        id: item.id, kind: item.kind, status: item.status,
        title: text(item.title, labels[item.kind]),
        version: Number.isSafeInteger(item.version) && item.version > 0 ? item.version : 0,
        weight: item.kind === 'child' && Number.isInteger(item.weight) && item.weight >= 0 && item.weight <= 100 ? item.weight : null,
        dependencies: Array.isArray(item.dependencies) ? item.dependencies.filter(id) : [],
        summary: summaries.has(item.summary) && item.summary !== '已核实执行回稿' ? item.summary : '暂无执行凭证',
        executions,
      }];
    });
    const main = items.find(item => item.kind === 'main');
    const current = items.find(item => item.id === raw.currentItemId);
    return { phase: phases.has(raw.phase) ? raw.phase : '待核对', main, current, items };
  }

  // Avatar choice describes a known model family only after a verified execution.
  function avatarKey(name) {
    if (/deepseek/i.test(name)) return 'dsh-flash.png';
    if (/gemini/i.test(name)) return 'gemini.png';
    if (/sonnet\s*5[.-]6/i.test(name)) return 'sonnet56.png';
    if (/claude|sonnet|opus|haiku/i.test(name)) return 'claude.png';
    if (/gpt|codex|astra/i.test(name)) return 'chatgpt.png';
    if (/grok/i.test(name)) return 'grok.png';
    return '';
  }

  function modelTag(execution, avatarSrc) {
    const tag = node('span', 'wb-model');
    const key = avatarKey(execution.name);
    const source = key && (window.__HUD_AVATARS__?.[key] || avatarSrc?.(key));
    if (source && /^(?:data:image\/(?:png|svg\+xml|webp|jpeg)[;,]|\/avatars\/|https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\/avatars\/)/i.test(source)) {
      const img = node('img', 'wb-avatar');
      img.alt = '';
      img.src = source;
      tag.append(img);
    }
    tag.append(node('span', '', execution.name));
    if (execution.owner && !['待分配', '已执行', execution.name].includes(execution.owner)) {
      tag.append(node('span', 'wb-model-owner', execution.owner));
    }
    return tag;
  }

  function itemRow(item, state, lookup, fullOpen) {
    const row = node('li', 'wb-item');
    row.dataset.status = item.status;
    row.dataset.wbItem = item.id;
    const mark = node('span', 'wb-marker', markers[item.status]);
    mark.setAttribute('aria-hidden', 'true');
    const body = node('div', 'wb-item-body');
    const heading = node('div', 'wb-item-heading');
    const title = button(item.kind === 'main' ? '主目标' : item.title, 'item:' + item.id, () => fullOpen(item.id));
    title.classList.add('wb-item-link');
    heading.append(title);
    if (item.weight !== null) {
      const weight = node('span', 'wb-weight', item.weight + '%');
      weight.setAttribute('aria-label', '相对权重 ' + item.weight + '%');
      heading.append(weight);
    }
    body.append(heading);
    const meta = node('div', 'wb-item-meta');
    meta.append(node('span', 'wb-item-status', statuses[item.status]));
    if (item.version) meta.append(node('span', '', 'v' + item.version));
    if (!item.executions.length) {
      if (item.summary === '暂无执行凭证' && item.kind === 'child') meta.append(node('span', '', '待分配'));
      meta.append(node('span', '', item.summary));
    }
    if (state.oldEvidence.has(item.id)) meta.append(node('span', 'wb-old', '旧版有执行记录'));
    const waitingOn = [...new Set(item.dependencies)].map(key => lookup.get(key)).filter(entry => entry && entry.id !== item.id);
    if (waitingOn.length) body.append(node('p', 'wb-dependency', '依赖 ' + waitingOn.map(entry => entry.title).join('、')));
    if (item.executions.length) {
      const models = node('span', 'wb-models');
      for (const execution of item.executions) models.append(modelTag(execution, state.avatarSrc));
      meta.append(models);
    }
    body.insertBefore(meta, heading.nextSibling);
    row.append(mark, body);
    return row;
  }

  function suggestions(data, state) {
    if (!data?.main) return [];
    const lookup = new Map(data.items.map(item => [item.id, item]));
    const adopted = new Set([...state.dismissed.values()].filter(Boolean));
    const entries = [];
    for (const item of data.items) {
      if (item.status === 'done' || adopted.has(item.id)) continue;
      const title = Array.from(item.title).slice(0, 39).join('');
      const transition = state.changes.get(item.id);
      const pendingDependency = item.dependencies.map(key => lookup.get(key)).find(dep => dep?.status !== 'done' && dep);
      let type, action, reason;
      if (item.status === 'review') {
        type = 'review';
        action = '复核';
        reason = transition ? '该项待复核，版本从 v' + transition + ' 更新到 v' + item.version : '该项处于待复核';
      } else if (transition) {
        type = 'version';
        action = '核对变更';
        reason = '版本从 v' + transition + ' 更新到 v' + item.version;
      } else if (pendingDependency) {
        type = 'dependency';
        action = '核对依赖';
        reason = '依赖项「' + pendingDependency.title + '」尚未完成';
      } else if (item.kind === 'child' || (item.kind === 'main' && !data.items.some(entry => entry.kind === 'child'))) {
        type = 'open';
        action = '推进';
        reason = item.kind === 'child' ? '子目标尚未完成的相对权重为 ' + (item.weight ?? '未设') : '主目标还没有子目标';
        if (item.weight !== null) reason += '%';
      } else continue;
      const key = ['wb', type, item.id, item.version].join(':');
      if (!id(key) || state.dismissed.has(key)) continue;
      entries.push({ key, type, title: action + '「' + title + '」', reason, weight: item.weight ?? -1 });
    }
    const priority = { review: 0, version: 1, dependency: 2, open: 3 };
    return entries.sort((a, b) => priority[a.type] - priority[b.type] || b.weight - a.weight).slice(0, 3);
  }

  function storageKey(context) {
    return 'hud_workbook_advice:1:' + JSON.stringify([context.scope, context.threadId]);
  }

  function readDismissed(context) {
    try {
      const entries = JSON.parse(localStorage.getItem(storageKey(context)) || '[]');
      return new Map(entries.filter(([key, itemId]) => id(key) && (itemId === '' || id(itemId))));
    } catch { return new Map(); }
  }

  function writeDismissed(state, key, value) {
    state.dismissed.set(key, value);
    try { localStorage.setItem(storageKey(state.context), JSON.stringify([...state.dismissed].slice(-256))); }
    catch { /* The current window can still dismiss when persistence is unavailable. */ }
  }

  function update(state) {
    const data = snapshot(state.context);
    const known = new Map(data?.items.map(item => [item.id, item.version]));
    for (const [key, version] of known) {
      const previous = state.versions.get(key);
      if (previous && version > previous) {
        state.changes.set(key, previous);
        if (state.verifiedItems.has(key)) state.oldEvidence.add(key);
      }
      if (previous && version < previous) {
        state.changes.delete(key);
        state.oldEvidence.delete(key);
      }
    }
    for (const key of state.changes.keys()) if (!known.has(key)) state.changes.delete(key);
    state.versions = known;
    state.verifiedItems = new Set(data?.items.filter(item => item.executions.length).map(item => item.id));
    const advice = suggestions(data, state);
    const signature = JSON.stringify([data, advice, state.feedback]);
    if (state.signature === signature) return;
    state.signature = signature;
    draw(state, data, advice);
  }

  function decide(state, key, accept) {
    const action = suggestions(snapshot(state.context), state).find(record => record.key === key);
    if (!action) {
      update(state);
      return;
    }
    if (accept) {
      const result = window.HUDGoals?.addSuggestion?.(state.context, { id: key, title: action.title });
      if (!result?.ok) {
        state.feedback = '暂时无法加入待办，请核对当前目标。';
        update(state);
        return;
      }
      writeDismissed(state, key, id(result.itemId));
      state.feedback = '已加入待办';
    } else {
      writeDismissed(state, key, '');
      state.feedback = '已忽略这条建议';
    }
    update(state);
  }

  function buildBook(root) {
    const book = node('div', 'wb-book');
    const summary = node('button', 'wb-summary');
    const clip = node('div', 'wb-clip');
    const content = node('div', 'wb-content');
    summary.type = 'button';
    summary.dataset.wbFocus = 'toggle';
    content.id = 'wb-panel-' + ++nextPanel;
    summary.setAttribute('aria-controls', content.id);
    function setOpen(open) {
      if (!open && clip.contains(document.activeElement)) summary.focus({ preventScroll: true });
      book.toggleAttribute('open', open);
      clip.inert = !open;
      summary.setAttribute('aria-expanded', String(open));
    }
    summary.addEventListener('click', () => setOpen(!book.hasAttribute('open')));
    setOpen(false);
    clip.append(content);
    book.append(summary, clip);
    root.replaceChildren(book);
    return { book, summary, content, setOpen };
  }

  function draw(state, data, advice) {
    const { root } = state;
    root.hidden = !data;
    if (!data) {
      root.replaceChildren();
      state.ui = null;
      return;
    }
    const { book, summary, content, setOpen } = state.ui ??= buildBook(root);
    book.classList.toggle('wb-empty', !data.main);
    const scrollTop = content.scrollTop;
    const closed = new Set([...content.querySelectorAll('[data-wb-section]:not([open])')].map(el => el.dataset.wbSection));
    const focus = content.contains(document.activeElement) ? document.activeElement?.dataset.wbFocus : '';
    const selected = state.selected && data.items.some(item => item.id === state.selected) ? state.selected : data.current?.id;
    const previous = content.querySelector('[data-selected]')?.dataset.wbItem;
    const highlight = itemId => {
      for (const row of content.querySelectorAll('[data-wb-item]')) {
        row.toggleAttribute('data-selected', row.dataset.wbItem === itemId);
        const control = row.querySelector('.wb-item-link');
        if (row.dataset.wbItem === itemId) control.setAttribute('aria-current', 'true');
        else control.removeAttribute('aria-current');
      }
    };
    const fullOpen = itemId => {
      state.selected = itemId;
      highlight(itemId);
      setOpen(false);
      window.dispatchEvent(new CustomEvent('hud-workbook-open', { detail: { itemId } }));
    };
    const title = node('strong', 'wb-title', data.main?.title || '建立主目标');
    const status = node('span', 'wb-summary-status');
    status.append(node('span', 'wb-phase', data.phase));
    const children = data.items.filter(item => item.kind === 'child');
    if (children.length) {
      const completed = children.filter(item => item.status === 'done').length;
      status.append(node('span', 'wb-completion', completed + '/' + children.length + ' 子目标完成'));
    }
    const models = [...new Map(data.items.flatMap(item => item.executions).map(result => [result.name, result])).values()];
    const primary = data.current?.executions[0] || data.main?.executions[0] || models[0];
    summary.replaceChildren(title, status);
    if (primary) {
      const modelSummary = node('span', 'wb-summary-model');
      modelSummary.append(modelTag(primary, state.avatarSrc));
      if (models.length > 1) modelSummary.append(node('span', 'wb-model-count', '另有 ' + (models.length - 1) + ' 个'));
      summary.append(modelSummary);
    } else if (data.main) summary.append(node('span', 'wb-summary-model', '暂无已核实执行模型'));
    const fragment = document.createDocumentFragment();
    const tools = node('div', 'wb-tools');
    const progress = data.current && data.current !== data.main ? '当前项 ' + data.current.title : '';
    if (progress) tools.append(node('span', 'wb-current', progress));
    tools.append(button('打开完整版 ↗', 'complete', () => fullOpen(data.current?.id || data.main?.id || null)));
    fragment.append(tools);
    if (data.main) {
      const lookup = new Map(data.items.map(item => [item.id, item]));
      const list = node('ul', 'wb-main wb-list');
      list.append(itemRow(data.main, state, lookup, fullOpen));
      fragment.append(list);
      for (const kind of ['child', 'keep']) {
        const items = data.items.filter(item => item.kind === kind);
        if (!items.length) continue;
        const group = node('details', 'wb-section');
        group.dataset.wbSection = kind;
        group.open = !closed.has(kind);
        const heading = node('summary', '', labels[kind] + ' · ' + items.length);
        heading.dataset.wbFocus = 'section:' + kind;
        if (kind === 'child') heading.append(node('span', 'wb-weight-label', '相对权重'));
        const branches = node('ul', 'wb-branches wb-list');
        for (const item of items) branches.append(itemRow(item, state, lookup, fullOpen));
        group.append(heading, branches);
        fragment.append(group);
      }
      const foot = node('section', 'wb-advice');
      foot.append(node('h3', '', '下一步建议'));
      const feedback = node('p', 'wb-feedback', state.feedback);
      feedback.setAttribute('role', 'status');
      foot.append(feedback);
      if (!advice.length) foot.append(node('p', 'wb-no-advice', '暂无新的建议'));
      for (const entry of advice) {
        const line = node('div', 'wb-advice-row');
        const description = node('div', 'wb-advice-copy');
        description.append(node('strong', '', entry.title), node('span', '', entry.reason));
        const actions = node('div', 'wb-advice-actions');
        const accept = button('加入待办', 'accept:' + entry.key, () => decide(state, entry.key, true));
        const ignore = button('忽略', 'ignore:' + entry.key, () => decide(state, entry.key, false));
        for (const control of [accept, ignore]) control.setAttribute('aria-label', control.textContent + ' ' + entry.title);
        actions.append(accept, ignore);
        line.append(description, actions);
        foot.append(line);
      }
      fragment.append(foot);
    }
    content.replaceChildren(fragment);
    if (previous && selected !== previous && book.hasAttribute('open')) {
      highlight(previous);
      // Commit the current row color before transitioning to the new selection.
      content.getBoundingClientRect();
    }
    highlight(selected);
    content.scrollTop = scrollTop;
    if (focus) {
      const next = [...root.querySelectorAll('[data-wb-focus]')].find(el => el.dataset.wbFocus === focus);
      (next || root.querySelector('.wb-advice button') || summary).focus({ preventScroll: true });
    }
  }

  function mount(host, context = {}) {
    if (!host?.ownerDocument) return;
    const scope = typeof context.scope === 'string' ? context.scope : 'live';
    const threadId = typeof context.threadId === 'string' ? context.threadId : '';
    const ctx = { scope, threadId };
    let state = mounted.get(host);
    if (!state || state.root.parentNode !== host) {
      const root = node('section', 'hud-workbook');
      root.setAttribute('aria-label', '目标工作簿');
      host.append(root);
      state = { root };
      mounted.set(host, state);
    }
    if (state.context?.scope !== scope || state.context?.threadId !== threadId) {
      state.context = ctx;
      state.versions = new Map();
      state.ui = null;
      state.selected = null;
      state.verifiedItems = new Set();
      state.oldEvidence = new Set();
      state.changes = new Map();
      state.dismissed = readDismissed(ctx);
      state.feedback = '';
      state.signature = '';
      state.root.replaceChildren();
    }
    state.avatarSrc = context.avatarSrc;
    update(state);
  }

  const refresh = () => {
    for (const [host, state] of mounted) {
      if (host.isConnected && host.contains(state.root)) update(state);
      else mounted.delete(host);
    }
  };
  window.addEventListener('hud-goals-changed', () => queueMicrotask(refresh));
  window.addEventListener('storage', event => {
    for (const state of mounted.values()) {
      if (event.key === storageKey(state.context)) {
        state.dismissed = readDismissed(state.context);
        update(state);
      }
    }
  });
  window.HUDWorkbook = Object.freeze({ mount });
})();
