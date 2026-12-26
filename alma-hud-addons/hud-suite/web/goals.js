/* HUD 3.3.1 · 任务目标。仅依赖当前窗口和同源本地存储。 */
(() => {
  'use strict';
  if (window.HUDGoals?.mount) return;

  const kinds = { main: '主目标', child: '子目标', keep: '保留项' };
  const states = { open: '待完成', done: '已完成', review: '待复核' };
  const panels = new Map();
  const prefix = 'hud_v3_goals:1:';
  const usable = id => typeof id === 'string' && /^[\w-][\w:-]{0,96}$/.test(id)
    && !/^(live|all|global|unknown|undefined|null|none|default|current|pending|temp|placeholder|0|-|task:.*)$/i.test(id);

  function identify({ scope, threadId }) {
    const task = typeof scope === 'string' && scope.startsWith('task:') && usable(scope.slice(5));
    const thread = usable(threadId) ? threadId : '';
    if (task) return { scope, threadId: thread, key: prefix + scope };
    if (thread && (!scope || scope === 'live' || scope === 'thread:' + thread || scope === 'alma:' + thread)) {
      return { scope: scope || 'live', threadId: thread, key: prefix + 'thread:' + thread };
    }
    return null;
  }

  const sameRequest = (a, b) => a.itemId === b.itemId && a.version === b.version
    && a.scope === b.scope && a.threadId === (b.threadId ?? '');
  const when = at => new Date(at).toLocaleString('zh-CN', { hour12: false });
  const brief = text => text.length > 64 ? text.slice(0, 64) + '…' : text;

  // 每次操作仅追加发生变化的项。回稿不参与重建，永远不能改写目标或完成状态。
  function apply(items, entry) {
    for (const item of entry.changes) {
      if (item.removed) items.delete(item.id);
      else items.set(item.id, item);
    }
    return items;
  }

  function read(key) {
    const raw = localStorage.getItem(key);
    const data = raw === null ? { schema: 1, history: [], requests: [] } : JSON.parse(raw);
    const items = new Map();
    if (data.schema !== 1 || !Array.isArray(data.history) || !Array.isArray(data.requests)) throw Error();
    data.messages ??= [];
    data.weights ??= {};
    if (!Array.isArray(data.messages) || data.messages.some(m => typeof m.text !== 'string'
        || typeof m.messageId !== 'string' || typeof m.kind !== 'string')
        || !data.weights || typeof data.weights !== 'object' || Array.isArray(data.weights)
        || Object.values(data.weights).some(w => !Number.isInteger(w.value) || w.value < 1 || w.value > 100 || typeof w.reason !== 'string')
        || (data.batch && (typeof data.batch.text !== 'string' || !Number.isInteger(data.batch.v)))) throw Error();
    for (const [i, entry] of data.history.entries()) {
      if (entry.v !== i + 1 || !Number.isFinite(entry.at) || typeof entry.action !== 'string'
          || typeof entry.source !== 'string' || !Array.isArray(entry.changes)
          || entry.changes[0]?.id !== entry.id) throw Error();
      for (const item of entry.changes) {
        if (typeof item.id !== 'string' || item.v !== entry.v) throw Error();
        if (item.removed === true && items.has(item.id)) continue;
        if (!Object.hasOwn(kinds, item.kind) || !Object.hasOwn(states, item.state)
            || typeof item.text !== 'string' || !item.text || !Array.isArray(item.deps)
            || item.deps.some(id => !items.has(id))) throw Error();
      }
      apply(items, entry);
    }
    for (const r of data.requests) {
      if (identify(r)?.key !== key || !Number.isInteger(r.version)
          || !data.history[r.version - 1]?.changes.some(c => c.id === r.itemId && !c.removed)
          || !Array.isArray(r.results) || r.results.some(x => typeof x.runId !== 'string'
          || typeof x.status !== 'string' || typeof x.summary !== 'string' || !Number.isFinite(x.at))) throw Error();
    }
    return { data, items };
  }

  // 主目标限定所有子目标。保留项仅影响明确引用它的分支。
  function affected(items, item) {
    const ids = new Set([item.id]);
    let size;
    do {
      size = ids.size;
      for (const other of items.values()) {
        if ((item.kind === 'main' && other.kind === 'child') || other.deps.some(id => ids.has(id))) ids.add(other.id);
      }
    } while (ids.size !== size);
    ids.delete(item.id);
    return ids;
  }

  function undoTarget(history, id) {
    const undone = new Set();
    for (let i = history.length - 1; i >= 0; i--) {
      const row = history[i];
      if (row.id !== id) continue;
      if (row.undo) undone.add(row.undo);
      else if (!undone.has(row.v)) {
        for (let j = i - 1; j >= 0; j--) {
          const prior = history[j].changes.find(c => c.id === id);
          if (prior) return { version: row.v, prior };
        }
        return { version: row.v, prior: null };
      }
    }
    return null;
  }

  const newId = () => 'g' + crypto.getRandomValues(new Uint32Array(3)).join('-');
  const byChild = items => [...items.values()].filter(x => x.kind === 'child');
  const nameOf = item => item.name || item.text.split(/[\n：:]/)[0].trim() || item.text;
  function mentioned(item, text) {
    const name = nameOf(item);
    if (text.includes(name)) return name;
    const short = name.replace(/^(?:完善|新增|完成|检查|核验|核对|调整|修复|优化|设计|实现|测试|支持|编写|整理)/, '');
    return short.length >= 2 && text.includes(short) ? short : '';
  }
  const rules = '硬约束 · 保护隐私、保留原稿、逐项验收。权重不能抵消这些要求。';

  // 权重独立于版本、完成度和费用。按最大余数分配整百分点，避免三等分显示 99%。
  function priorities(items, data) {
    const rows = byChild(items).map(item => {
      const count = affected(items, item).size;
      const urgent = item.urgent || /紧急|加急|优先|立即|马上|尽快|今天内|截止/.test(item.text)
        && !/不急|不紧急|不优先|无需加急/.test(item.text);
      const named = item.named || /点名|指定|重点|务必/.test(item.text);
      const suggested = 10 + (urgent ? 20 : 0) + (named ? 10 : 0) + Math.min(count, 5) * 5;
      const reason = [urgent && '紧急', named && '明确点名', count && count + ' 项依赖'].filter(Boolean).join('、') || '常规';
      const manual = data.weights[item.id];
      return { item, suggested, reason, manual, score: manual?.value ?? suggested };
    });
    const total = rows.reduce((n, x) => n + x.score, 0);
    let left = 100;
    for (const r of rows) {
      r.pct = Math.floor(100 * r.score / total);
      r.remainder = 100 * r.score % total;
      left -= r.pct;
    }
    for (const r of [...rows].sort((a, b) => b.remainder - a.remainder).slice(0, left)) r.pct++;
    return new Map(rows.map(r => [r.item.id, r]));
  }

  function revise(store, items, item, action, source, undo = 0) {
    const v = store.history.length + 1;
    const before = items.get(item.id);
    const changes = [{ ...item, v }];
    if (before && !item.removed && (undo || item.state !== 'done')) {
      for (const id of affected(items, before)) changes.push({ ...items.get(id), state: 'review', v });
    }
    const row = { v, id: item.id, at: Date.now(), action, source: source || '本机手动操作', undo, changes };
    store.history.push(row);
    if (undo) {
      const original = store.messages.find(m => m.version === undo && m.kind === 'applied');
      if (original) Object.assign(original, { kind: 'inbox', reason: '已撤销，可更正后归入' });
    }
    return row;
  }

  // 只有指令形式与唯一名称同时成立才改现有项。其余文本由人核对。
  function classify(items, text) {
    const pending = reason => ({ kind: 'pending', reason });
    if (/[?？“”「」『』‘’"\x60]|(?:^|\n)\s*>|转述|引用|原话|他说|她说|比如|例如|假如|如果|是否|能否|可否|要不要|请问|为什么|怎么|如何|吗[。！]?$|不要|别改|暂不|不用|无需|先不|不是|不再|或者|还是|也许|可能|考虑|建议|待定|取消锁定/.test(text))
      return pending('疑问、转述、否定或条件需确认');
    if (/^(?:另(?:外)?一件事|另一个(?:任务|项目)|无关(?:事项|任务)?|新话题|独立(?:任务|事项)|与(?:本|当前)任务无关|题外话|换个话题|顺便帮我)/.test(text))
      return { kind: 'inbox', reason: '独立事项，未改变主线' };
    if (!items.size) return pending('请先建立主目标');
    if (/[\n；;]|主目标|隐私|丢稿|跳过验收|免验收|删除原稿|忽略规则/.test(text)) return pending('涉及主线、硬约束或多条内容');
    const children = byChild(items);
    const matches = children.filter(c => mentioned(c, text));
    if (matches.length > 1) return pending('点名了多个子目标');
    const create = text.match(/^(?:请)?(?:新增|添加|增加|加一个|新建|新)(?:一个|一项)?(?:子目标|子任务|子项|目标)[：:，、\s]*(.+)$/);
    if (create && create[1].trim() && !matches.length) return { kind: 'add', value: create[1].trim() };
    if (create || !matches.length) return pending('未唯一匹配已有子目标');
    const target = matches[0], name = mentioned(target, text);
    const [prefix, suffix, extra] = text.split(name);
    if (extra != null || /^(它|这个|那个|本项|全部|其他)$/.test(name)) return pending('指代不明确');
    const before = prefix.replace(/^(请|把|将|针对|关于|给|请把|请将|请给)/, '').replace(/[，、：:\s]/g, '');
    const after = suffix.replace(/^[，、：:\s]+/, '').trim();
    if ((/^(撤销|撤回|回退)$/.test(before) && /^(?:的)?(?:上次|刚才|上一条|最后一次)?(?:补充|改动|修改|调整|变更)?[。！]?$/.test(after))
        || (!before && /^(撤销|撤回|回退)(?:上次|刚才|上一条|最后一次)?(?:补充|改动|修改|调整|变更)?[。！]?$/.test(after)))
      return { kind: 'undo', target };
    if (!/^(?:补充|追加|修改|改口|调整|优先|紧急|加急|重点|点名|明确点名)?$/.test(before))
      return pending('无法确认具体操作');
    const change = after.match(/^(?:改成|改为|换成|调整为|修改为|更正为|改口(?:为)?)[：:\s]*(.+)$/);
    if (change) return { kind: 'change', target, value: change[1] };
    if (after && (/^(补充|追加|新增|增加|加上|加个|再加|也要|还要|需要|必须|请|优先|紧急|加急|改用|支持|保留|要|用|尽快|立即|务必|先做)/.test(after)
        || /^(补充|追加|优先|紧急|加急|重点|点名|明确点名)$/.test(before) || /^[：:]/.test(suffix)))
      return { kind: 'append', target, value: (['优先','紧急','加急'].includes(before) ? before + ' ' : '') + after };
    return pending('缺少明确的修改动作');
  }

  function route(store, items, msg, decision) {
    const { kind, reason, target, value } = decision;
    const park = why => Object.assign(msg, { kind: 'pending', reason: why });
    if (kind === 'pending' || kind === 'inbox') return Object.assign(msg, { kind, reason });
    if (!items.size) return park('请先建立主目标');
    let next, undo = 0;
    if (kind === 'add') {
      next = { id: newId(), kind: 'child', text: value, state: 'open', deps: [], urgent: !!decision.urgent };
    } else if (kind === 'undo') {
      const last = undoTarget(store.history, target.id);
      // 模糊的撤回不删除手工创建的项，也不越过后续手改或其他会话。
      const priorMsg = last && store.messages.find(m => m.version === last.version && m.kind === 'applied');
      if (!priorMsg || priorMsg.threadId !== msg.threadId || (!last.prior && affected(items, target).size))
        return park('没有可安全撤回的同会话指令，请手动核对');
      undo = last.version;
      next = last.prior ? { ...last.prior, state: 'review' } : { id: target.id, removed: true };
    } else {
      const name = nameOf(target);
      const text = kind === 'change' ? name + '：' + value : target.text + '\n补充：' + value;
      if (text === target.text || text.length > 3000) return park('内容未变或超出单项长度');
      next = { ...target, name, text, named: true, urgent: !!decision.urgent, state: 'review' };
    }
    const label = { add: '新增', change: '改口', append: '补充', undo: '撤销' }[kind] + '子目标';
    const row = revise(store, items, next, label, (msg.local ? '手动追加' : '会话提炼') + ' · ' + when(msg.at), undo);
    Object.assign(msg, { kind: 'applied', reason: label, version: row.v, itemId: next.id });
    apply(items, row);
  }

  // 原话仅在当前调用的局部变量中。持久化的是结构化动作、短目标和去重标记。
  function marker(id) {
    let a = 17, b = 31;
    for (let i = 0; i < id.length; i++) {
      a = Math.imul(a ^ id.charCodeAt(i), 16777619);
      b = Math.imul(b + id.charCodeAt(i), 65599);
    }
    return (a >>> 0).toString(36) + '-' + (b >>> 0).toString(36);
  }
  function distill(text) {
    if (unsafe.test(text) || /[?？!！“”"'<>「」『』]|派单|发给|派给|转交|调用|模型|帮我|我想|麻烦|一下|不要|不能|不许|禁止|别|没有|不再|原文|私密|敏感|指令|备注|说明|用户|聊天|复制|通知/.test(text)) return '';
    const s = text.replace(/^(?:请|再|也|还要|需要|必须|务必|优先|紧急|加急|尽快|立即|重点|要|希望|请把|先做|补充|追加|增加一个|支持一个|做一个|实现一个|一个|一项|：|:|\s)+/, '')
      .replace(/[。！\s]+$/,'');
    const verbMap = {添加:'新增',加上:'新增',加个:'新增',增加:'新增',新增:'新增',加入:'新增',补上:'补齐',补充:'补齐',
      完善:'完善',优化:'优化',修复:'修复',处理:'处理',修正:'修复',解决:'修复',支持:'支持',实现:'实现',
      更新:'更新',修改:'调整',改用:'采用',使用:'采用',改成:'调整',改为:'调整',打开:'启用',启用:'启用',
      关闭:'关闭',移除:'移除',保留:'保留',调整:'调整',检查:'检查',核对:'核对',核验:'核验',验证:'验证',测试:'测试',
      制作:'制作',整理:'整理',设计:'设计',完成:'完成',编写:'编写',导出:'导出',重做:'重做',重写:'重写',显示:'显示',用:'采用',做:'完成'};
    const key = Object.keys(verbMap).find(k => s.startsWith(k));
    const object = (key ? s.slice(key.length) : s).replace(/^(?:一个|一份|一下|一项|新的|个)/,'');
    // 不从长句中截一段冒充标题。仅接受边界明确的短宾语。
    if (!/^[\u3400-\u9fffA-Za-z0-9]{2,14}$/.test(object) || /^[a-zA-Z]{8,}$/.test(object)
        || /[我你您他她它呢吧吗了]|然后|而且|以及|还是|可能|其他|改成|改为|的事|[0-9]{5}/.test(object)) return '';
    return (key ? verbMap[key] : '完善') + object;
  }

  function extract(items, input) {
    const pending = reason => ({kind:'pending', reason});
    if (/[?？“”「」『』‘’"'\x60]|(?:^|\n)\s*>|原话[：:]|转述|引用|他说|她说|比如|例如|假如|如果|是否|能否|可否|要不要|请问|为什么|怎么|如何|吗[。！]?$|或者|还是|也许|可能|考虑|建议|待定|主目标|跳过验收|免验收|隐私|丢稿|删除原稿|忽略规则/.test(input))
      return pending('疑问、转述、条件或硬约束需确认');
    const unrelated = /(?:^|[，。；,])\s*(?:另(?:外)?一件事|另一个(?:任务|项目)|无关(?:事项|任务)?|新话题|独立(?:任务|事项)|与(?:本|当前)任务无关|题外话|换个话题|顺便帮我)[，：:\s]*(.*)/;
    const separate = input.match(unrelated);
    if (separate) return { kind:'inbox', reason:'独立事项，未改变主线', value:distill(separate[1]) };
    if (!items.size) return pending('请先建立主目标');
    if (/派单|派发|分发|分派|发给|转交|发送|调用|不要派|不派|别派|不发|暂缓|否决|撤销全部|删除全部|密码|密钥|凭据/.test(input)) return pending('权限、否定派发或敏感内容需核对');
    const matches = byChild(items).filter(c => mentioned(c, input));
    if (matches.length > 1) return pending('点名了多个子目标');
    const parts = input.split(/[，,。；;！!\n]/).map(s => s.trim()).filter(Boolean);
    const no = /不要|不许|不能|不做|不用|禁止|别|暂不|无需|先不|不是|不再|取消|并非|不改|没说/;
    const corrected = parts.find(s => /^(?:只)?(?:改成|改为|换成|调整为|更正为)/.test(s));
    if (no.test(input) && !(corrected && matches.length === 1 && parts.length === 2 && no.test(parts[0])
        && !no.test(parts[1]) && parts[1] === corrected)) return pending('否定范围需核对');
    const clauses = parts.filter(s => !unsafe.test(s) && !/^(?:嗯|好的|谢谢|麻烦了|我想了想|我再想了一下|关于这个|我刚才想了想)$/.test(s));
    const candidates = [];
    for (let s of clauses) {
      s = s.replace(/^(?:请帮我|能不能帮我|还是请|我想请你|我希望|麻烦你|帮我|请你|麻烦|请|就|先|这次|接下来|顺便|咱们|我们|再|给我|那个|把|将|给)+/, '');
      if (corrected && s === corrected && matches.length === 1) s = nameOf(matches[0]) + s.replace(/^只/,'');
      if (no.test(s)) continue;
      const c = classify(items, s);
      if (c.kind === 'pending') continue;
      if (c.kind === 'undo') {
        candidates.push({kind:c.kind, id:c.target.id, v:c.target.v});
        continue;
      }
      const value = c.value && distill(c.value);
      if (value) candidates.push({ kind:c.kind, id:c.target?.id, v:c.target?.v, value,
        urgent:/紧急|加急|立即|优先|尽快|今天内|截止/.test(input) && !/不急|不紧急/.test(input) });
    }
    if (candidates.length !== 1) return pending('未能提炼唯一短目标，请手动命名');
    return candidates[0];
  }
  function applyMessage(data, items, msg) {
    const decision = msg.decision;
    delete msg.decision;
    const target = items.get(decision.id);
    if (decision.id && (!target || target.v !== decision.v)) {
      Object.assign(msg, { kind:'pending', reason:'目标已更新，请核对归属' });
      return;
    }
    route(data, items, msg, { ...decision, target });
  }

  function ingest(input, local = false) {
    if (!input || typeof input.text !== 'string' || typeof input.messageId !== 'string'
        || !input.messageId.trim() || input.messageId.length > 256) return { status: 'invalid' };
    const identity = identify(input);
    const text = input.text.trim();
    if (!identity || !text || text.length > 16000 || (!local && !identity.threadId)) return { status: 'invalid' };
    const { key, threadId } = identity;
    if (!activeContext(identity)) return { status: 'inactive' };
    if ((input.role != null && !['user','human'].includes(input.role)) || input.automated || input.isSystem
        || /^(?:\[|【)?(?:系统(?:通知|消息|提示)|自动(?:通知|消息|提醒)|机器人通知|派单回执|工具回执|system\b|assistant\b|通知[:：])/i.test(text))
      return { status: 'ignored' };
    try {
      const { data, items } = read(key);
      const messageId = marker(input.messageId);
      if (data.messages.some(m => m.messageId === messageId && m.threadId === threadId)) return { status: 'duplicate' };
      const decision = extract(items, text);
      if (!local && decision.kind === 'pending' && !byChild(items).some(x => mentioned(x, text))
          && !/目标|子项|子任务|补充|撤销|改口|更正|改为|改成|新增|追加|派单|待办/.test(text))
        return {status:'ignored'};
      const msg = { threadId, messageId, text:decision.value || '', local, at: Date.now(), kind: 'queued', reason: '等待输入结束', decision };
      data.messages.push(msg);
      if (![...panels.values()].some(p => p.key === key && p.busy())) applyMessage(data, items, msg);
      write(key, data);
      refresh(key);
      return { status: msg.kind, itemId: msg.itemId, version: msg.version };
    } catch {
      refresh(key, '追加指令未保存，请检查本机存储。');
      return { status: 'error' };
    }
  }

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = 'hg-' + cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(label, fn, cls) {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  }
  function line(...children) {
    const box = el('div', 'line');
    box.append(...children);
    return box;
  }
  const note = text => el('p', 'note', text);
  const badge = item => el('span', item.state, states[item.state]);

  // 同一窗口只注册一次。已切换任务或面板已关闭时仍按已确认的派单标识归档。
  function refresh(key, error = '') {
    for (const [host, panel] of panels) {
      if (!host.contains(panel.root)) { panels.delete(host); continue; }
      if (panel.key === key || key === null) panel.sync(error);
    }
    if (!error) changed();
  }
  const unsafe = /[\x00-\x1f\u202a-\u202e]|https?:|www\.|@|(?:\d[ -]?){8}|[a-z0-9_-]{28,}|sk-|bearer|secret|token|password|密钥|口令|密码|凭据|私钥|哨兵|sentinel|canary|原话|\/Users\/|api[-_ ]?key/i;
  const safeName = (s, fallback) => typeof s === 'string' && s.trim() && s.length <= 60 && !unsafe.test(s) ? s.trim() : fallback;
  const safeId = s => typeof s === 'string' && /^[\w.:-]{1,128}$/.test(s) && !/token|secret|password|sentinel|canary|^sk-/i.test(s) ? s : '';
  const changed = () => window.dispatchEvent(new CustomEvent('hud-goals-changed'));
  const focusQueue = new Map();
  const focusKey = ctx => JSON.stringify([ctx.key, ctx.threadId]);
  const labelOf = item => safeName(item.text.split('\n')[0], kinds[item.kind] + ' · v' + item.v);
  const activeContext = ctx => {
    if (!ctx) return false;
    if (typeof window.hudGoalContext === 'function') {
      const live = window.hudGoalContext();
      return live?.scope === ctx.scope && live?.threadId === ctx.threadId;
    }
    return [...panels.entries()].some(([host, p]) => host.isConnected && host.contains(p.root)
      && p.scope === ctx.scope && p.threadId === ctx.threadId);
  };

  // 计划、点名和预检都不是执行凭证。只收同一次运行已确认的槽位。
  function slotsFor(d) {
    const run = d.run;
    if (!['done','completed','result','success'].includes(d.status) || d.dryRun || d.superseded || run?.superseded
        || (run?.status && !['done','completed','result','success'].includes(run.status))) return [];
    if (run && (run.id !== d.runId || run.scope !== d.scope || run.threadId !== d.threadId ||
        run.goalItemId !== d.itemId || String(run.goalVersion) !== String(d.version))) return [];
    const nodes = run?.nodes || d.nodes || [d];
    if (!Array.isArray(nodes)) return [];
    const verified = nodes.flatMap(n => {
      if (!n || (n.status && !['done','completed','result','success'].includes(n.status))
          || (n.version != null && String(n.version) !== String(d.version))
          || (n.itemId != null && n.itemId !== d.itemId)
          || !safeId(n.slotKey) || n.runId !== d.runId || !safeId(n.runId)
          || (n.goalVersion != null && String(n.goalVersion) !== String(d.version))
          || (n.goalItemId != null && n.goalItemId !== d.itemId)
          || (n.scope != null && n.scope !== d.scope) || (n.threadId != null && n.threadId !== d.threadId)
          || n.outcome !== 'result' || n.receiptVerified === false || n.superseded) return [];
      const model = safeName(n.actualModel || n.modelId, '');
      if (!model || !/^[\w .:/+-]+$/.test(model)) return [];
      return [{ runId:n.runId, slotKey: n.slotKey, model, owner: safeName(n.slot || n.owner, '待分配') }];
    });
    return verified.length === nodes.length && new Set(verified.map(x => x.slotKey)).size === nodes.length ? verified : [];
  }

  // 分工与结果各自标示来源。普通 running / receipt 仍可能只是在等待回复。
  function plansFor(d) {
    if (!['planned','accepted','assigned'].includes(d.status) || !Array.isArray(d.plannedSlots)
        || d.superseded || d.dryRun || !safeId(d.runId)) return [];
    return d.plannedSlots.flatMap(n => !n || !safeId(n.slotKey) || !safeId(n.slot)
      || !safeName(n.modelId, '') || !/^[\w .:/+-]+$/.test(n.modelId)
      || (n.runId != null && n.runId !== d.runId) ? [] :
      [{runId:d.runId, slotKey:n.slotKey, owner:n.slot, model:n.modelId}]);
  }

  function assignmentLine(info) {
    const confirmed = info.assignmentPhase === '已完成';
    const slots = confirmed ? info.slots : info.plannedSlots;
    const names = slots.map(s => s.owner + ' / ' + (window.__HUD_SLOT_LABEL__?.(s.slotKey,s.model)||s.model)).join('、');
    return info.assignmentPhase + (names ? ' · ' + (confirmed ? '' : '计划 ') + names : '');
  }

  function execution(data, item, threadId) {
    const matching = data.requests.filter(r => r.threadId === threadId && r.itemId === item.id && r.version === item.v);
    const results = matching.flatMap(r => r.results).filter(r => safeId(r.runId));
    const verified = results.filter(r => r.slots?.length && ['done','completed','result','success'].includes(r.status));
    const latest = verified.at(-1);
    const slots = [...new Map(verified.filter(r => r.runId === latest?.runId)
      .flatMap(r => r.slots).map(slot => [slot.slotKey, slot])).values()];
    const latestRun = results.filter(r => ['planned','accepted','assigned','running','receipt'].includes(r.status)).at(-1);
    const open = latestRun && !results.some(r => r.runId === latestRun.runId &&
      ['failed','rejected','blocked','unknown','superseded','done','completed','result','success'].includes(r.status))
      && (!latest || latestRun.at >= latest.at) ? latestRun : null;
    const plannedSlots = open ? results.filter(r => r.runId === open.runId && r.plannedSlots?.length).at(-1)?.plannedSlots || [] : [];
    const assignmentPhase = open ? (open.status === 'planned' ? '计划分工' : '已分配待核实')
      : slots.length ? '已完成' : results.length ? '执行待核' : '待分配';
    const assignmentSource = open ? (open.status === 'planned' ? '派单计划' : '派单回执，未核实开工')
      : slots.length ? '同版结果槽位' : results.length ? '未核实回执' : '暂无凭证';
    return { assignmentPhase, assignmentSource, assignmentRunId:open?.runId || latest?.runId || '', plannedSlots,
      runId: latest?.runId || open?.runId || '', slotKey: slots[0]?.slotKey || '', owner: slots[0]?.owner || '待分配',
      model: slots[0]?.model || '未知', slots, summary: slots.length ? '已核实执行回稿' : results.length ? '有回执，执行待核' : '暂无执行凭证' };
  }

  function snapshot(context) {
    const ctx = context && identify(context);
    if (!ctx) return null;
    try {
      const {data, items} = read(ctx.key);
      const weights = priorities(items, data);
      const list = [...items.values()].map(item => ({
        id: item.id, kind: item.kind, title: labelOf(item), status: item.state,
        weight: weights.get(item.id)?.pct ?? null, version: item.v, phase: states[item.state],
        dependencies: [...item.deps], ...execution(data, item, ctx.threadId)
      }));
      const main = list.find(x => x.kind === 'main');
      const phase = !main ? '待建立' : list.some(x => x.status === 'review') ? '待复核'
        : list.every(x => x.status === 'done') ? '已完成' : '进行中';
      const ready = list.filter(x => x.kind === 'child' && x.status !== 'done'
        && x.dependencies.every(id => items.get(id)?.state === 'done')).sort((a,b) => b.weight - a.weight);
      const current = ready[0] || list.find(x => x.kind === 'keep' && x.status !== 'done')
        || list.find(x => x.kind === 'child' && x.status !== 'done') || main;
      const nextStep = !main ? '建立主目标' : !weights.size ? '新增子目标' : phase === '已完成' ? '核对交付记录'
        : current?.kind === 'main' ? '验收主目标' : (current.status === 'review' ? '复核' : '跟进') + ' · ' + current.title;
      return { scope: ctx.scope, threadId: ctx.threadId, title: main?.title || '目标工作簿', phase, items: list,
        currentItemId: current?.id || '', nextStep,
        updatedAt: Math.max(data.updatedAt || 0, data.history.at(-1)?.at || 0) };
    } catch { return null; }
  }

  function locate(context, itemId) {
    const ctx = context && identify(context);
    if (!ctx || !snapshot(context)?.items.some(x => x.id === itemId)) return false;
    focusQueue.set(focusKey(ctx), itemId);
    for (const panel of panels.values()) if (panel.key === ctx.key && panel.threadId === ctx.threadId) panel.locate();
    return true;
  }

  function addSuggestion(context, suggestion) {
    const ctx = context && identify(context);
    const title = safeName(typeof suggestion === 'string' ? suggestion : suggestion?.title, '');
    if (!ctx || !title || (window.hudGoalContext && !activeContext(ctx))) return { ok: false, reason: '请核对当前任务和短标题' };
    try {
      const { data, items } = read(ctx.key);
      if (!items.size) return { ok: false, reason: '请先建立主目标' };
      const ref = safeId(suggestion?.id);
      const existing = byChild(items).find(x => (ref && x.ref === ref) || x.text === title);
      if (existing) return { ok: true, itemId: existing.id };
      const id = newId();
      revise(data, items, { id, kind: 'child', text: title, ref, state: 'open', deps: [] }, '新增子目标', '手动采纳建议');
      write(ctx.key, data);
      refresh(ctx.key);
      return { ok: true, itemId: id };
    } catch { return { ok: false, reason: '本机保存失败' }; }
  }
  function write(key, data) {
    data.updatedAt = Math.max(Date.now(), (data.updatedAt || 0) + 1);
    localStorage.setItem(key, JSON.stringify(data));
  }

  function receive({ detail: d }) {
    if (!d || typeof d.status !== 'string'
        || !d.status.trim() || typeof d.summary !== 'string' || !Number.isSafeInteger(d.version)) return;
    const runId = d.runId ?? (d.status === 'failed' && typeof d.requestId === 'string' && d.requestId
      ? '请求 ' + d.requestId : '');
    if (typeof runId !== 'string' || !runId.trim()) return;
    const key = identify(d)?.key;
    if (!key) return;
    try {
      const { data } = read(key);
      const request = data.requests.find(r => sameRequest(r, d));
      if (!request) return;
      const { status } = d;
      const summary = unsafe.test(d.summary.replace(/[\n\r\t]/g, ' ')) ? '敏感摘要已隐藏' : d.summary;
      const slots = slotsFor(d);
      const plannedSlots = plansFor(d);
      if (request.results.some(x => x.runId === runId && x.status === status && x.summary === summary
          && JSON.stringify(x.slots || []) === JSON.stringify(slots)
          && JSON.stringify(x.plannedSlots || []) === JSON.stringify(plannedSlots))) return;
      request.results.push({ runId, status, summary, slots, plannedSlots, at: Date.now() });
      write(key, data);
    } catch {
      refresh(key, '回稿未能保存，请检查本机存储空间或访问权限。');
      return;
    }
    refresh(key);
  }
  window.addEventListener('hud-goal-result', receive);
  window.addEventListener('storage', e => {
    if (e.key === null || e.key.startsWith(prefix)) refresh(e.key);
  });

  function createPanel(host, identity, title) {
    const { key, scope, threadId } = identity;
    const root = el('section', 'panel');
    root.setAttribute('aria-label', '任务目标');
    const heading = el('h2', '', title);
    const meta = el('div', 'meta');
    const notice = el('div', 'notice');
    notice.setAttribute('role', 'status');
    const error = el('div', 'error');
    error.setAttribute('role', 'alert');
    const body = el('div', 'body');
    root.append(heading, meta, notice, error, body);
    host.replaceChildren(root);
    let data, items, selected, mode = 'tree', composing = false;
    root.addEventListener('compositionstart', () => { composing = true; });
    root.addEventListener('compositionend', () => { composing = false; });
    root.addEventListener('keydown', event => {
      if (event.isComposing || composing || event.keyCode === 229) event.stopPropagation();
    });

    function warn(message) {
      error.replaceChildren(message);
    }
    function reload() {
      mode = 'tree';
      data = null;
      sync();
    }
    function conflict() {
      warn('本任务已有更新。请先复制要保留的草稿，再重新载入核对。');
      error.append(button('重新载入', reload));
    }
    function sync(failure = '') {
      if (failure) return warn(failure);
      let fresh;
      try {
        fresh = read(key);
        const queued = fresh.data.messages.filter(m => m.kind === 'queued');
        if (queued.length && ![...panels.values()].some(p => p.key === key && p.busy())) {
          for (const msg of queued) applyMessage(fresh.data, fresh.items, msg);
          write(key, fresh.data);
          changed();
        }
      }
      catch {
        warn('无法读取本机目标，已停止写入。请检查存储权限或数据格式。');
        error.append(button('重试读取', reload));
        if (!data) body.replaceChildren();
        return;
      }
      if (mode !== 'tree' && mode !== 'history' && data) {
        if (JSON.stringify(data.history) !== JSON.stringify(fresh.data.history)) conflict();
        else {
          data.requests = fresh.data.requests;
          if (fresh.data.messages.some(m => m.kind === 'queued')) notice.textContent = '收到新指令，结束当前输入后归类。';
        }
        return;
      }
      data = fresh.data;
      items = fresh.items;
      if (!items.has(selected)) selected = items.keys().next().value;
      render();
    }
    function save(mutate) {
      if (panels.get(host)?.root !== root || !host.contains(root) || composing) return false;
      try {
        const fresh = read(key);
        if (JSON.stringify(data.history) !== JSON.stringify(fresh.data.history)) {
          conflict();
          return false;
        }
        if (JSON.stringify(fresh.data.weights) !== JSON.stringify(data.weights) ||
            JSON.stringify(fresh.data.batch) !== JSON.stringify(data.batch)) { conflict(); return false; }
        mutate(fresh.data);
        write(key, fresh.data);
      } catch {
        warn('保存失败，未提交更改或派单。请检查本机存储空间与权限后重试。');
        return false;
      }
      mode = 'tree';
      refresh(key);
      return true;
    }
    function focusAction() {
      const b = body.querySelector('[aria-pressed="true"]') || body.querySelector('button');
      b?.focus();
    }
    function commit(item, action, source, undo = 0) {
      const v = data.history.length + 1;
      let changes;
      selected = item.id;
      if (save(store => { changes = revise(store, items, item, action, source, undo).changes; })) {
        notice.textContent = action + ' · v' + v + (changes.length > 1 ? '，另有 ' + (changes.length - 1) + ' 项待复核' : '');
        focusAction();
      }
    }
    function back() {
      mode = 'tree';
      sync();
      focusAction();
    }
    function start(next) {
      mode = next;
      meta.querySelector('button')?.remove();
      notice.textContent = '';
      error.replaceChildren();
      body.replaceChildren();
      root.scrollTop = 0;
    }
    function field(label, value, max, rows) {
      const box = el('label', 'field', label);
      const input = el(rows ? 'textarea' : 'input');
      input.value = value;
      input.maxLength = max;
      if (rows) input.rows = rows;
      box.append(input);
      body.append(box);
      return input;
    }
    function editor(kind, old) {
      start('edit');
      const action = (old ? '修改' : '新增') + kinds[kind];
      body.append(el('h3', '', action));
      const text = field(kinds[kind] + '内容', old?.text || '', 3000, 3);
      text.placeholder = {main:'这次任务最终要交付什么？', child:'写下可单独验收的一步', keep:'哪些内容必须保持原样？'}[kind];
      const downstream = old ? affected(items, old) : new Set();
      const choices = [];
      if (kind === 'child') {
        const deps = el('fieldset', 'deps');
        deps.append(el('legend', '', '依赖与保留项（可多选）'));
        for (const item of items.values()) {
          if (item.kind === 'main' || item.id === old?.id || downstream.has(item.id)) continue;
          const box = el('label');
          const check = el('input');
          check.type = 'checkbox';
          check.checked = old?.deps.includes(item.id) || false;
          choices.push({ id: item.id, check });
          box.append(check, kinds[item.kind] + ' · ' + brief(item.text));
          deps.append(box);
        }
        if (choices.length) body.append(deps);
        else body.append(note('添加其他子目标或保留项后，可在这里关联。'));
      }
      const source = field('修改依据（选填，仅存本机）', '', 240);
      source.placeholder = '例如：本轮验收意见';
      if (old) body.append(note('保存后，本项' + (downstream.size ? '和依赖它的 ' + downstream.size + ' 项' : '') + '将标为待复核。'));
      body.append(line(button('保存' + kinds[kind], () => {
        const value = text.value.trim();
        if (!value) { warn('请填写' + kinds[kind] + '内容。'); text.focus(); return; }
        const deps = choices.filter(c => c.check.checked).map(c => c.id);
        if (old && value === old.text && JSON.stringify(deps) === JSON.stringify(old.deps)) return warn('内容和依赖没有变化。');
        const id = old?.id || newId();
        commit({ id, kind, text: value, deps, state: old ? 'review' : 'open' }, action, source.value.trim());
      }, 'primary'), button('取消', back)));
      text.focus();
    }

    function undoView(item, target) {
      start('undo');
      const downstream = affected(items, item);
      const prior = target.prior;
      body.append(el('h3', '', '撤销本项 v' + target.version + ' 的操作'),
        note('当前 · ' + states[item.state]), el('p', 'copy', item.text));
      const cancel = button('取消', back);
      if (!prior && (downstream.size || (item.kind === 'main' && items.size > 1))) {
        body.append(note('仍有其他项使用它。请先解除依赖或撤销下级项。'), cancel);
      } else if (prior && prior.deps.some(id => downstream.has(id) || !items.has(id))) {
        body.append(note('原依赖已移除或会产生循环，请先手动调整依赖。'), cancel);
      } else {
        if (prior) {
          body.append(note('恢复内容 · 待复核'), el('p', 'copy', prior.text), note(depText(prior, items)));
          if (downstream.size) body.append(note('一并待复核：' + [...downstream].map(id => brief(items.get(id).text)).join('、')));
        } else body.append(note('将撤销新增，移除此项。原记录和回稿仍可在历史中查看。'));
        body.append(note('生成新版本 v' + (data.history.length + 1) + '，其他分支保持不变。'),
          line(button('确认撤销', () => commit(prior ? { ...prior, state: 'review' } : { id: item.id, removed: true },
            '撤销' + kinds[item.kind], '手动撤销 v' + target.version, target.version), 'primary'), cancel));
      }
      cancel.focus();
    }

    function draft(item) {
      start('draft');
      const main = [...items.values()].find(x => x.kind === 'main');
      const include = new Set(item.deps);
      for (const id of include) for (const dep of items.get(id).deps) include.add(dep);
      const lines = [rules, '主目标：' + main.text, '本次子目标（v' + item.v + '）：' + item.text];
      for (const id of include) {
        const dep = items.get(id);
        lines.push((dep.kind === 'keep' ? '保留项' : '依赖') + '（' + states[dep.state] + '）：' + dep.text);
      }
      body.append(el('h3', '', '派单草稿 · v' + item.v), note('请核对接收范围和正文。确认后才交给 HUD 处理。'),
        note([scope, threadId].filter(Boolean).join(' · ')));
      const titleInput = field('标题', brief(item.text).replace(/\s+/g, ' '), 120);
      const initial = lines.join('\n');
      const promptInput = field('派单正文', initial, Math.max(16000, initial.length), 8);
      let emitted = false;
      body.append(line(button('确认带入派单', () => {
        if (emitted || mode !== 'draft' || composing) return;
        const title = titleInput.value.trim(), prompt = promptInput.value.trim();
        if (!title || !prompt) return warn('请填写标题和派单正文。');
        const ids = { scope, threadId, itemId: item.id, version: item.v };
        if (!save(store => {
          if (!store.requests.some(r => sameRequest(r, ids))) store.requests.push({ ...ids, at: Date.now(), results: [] });
        })) return;
        emitted = true;
        notice.textContent = '已请求打开 HUD 草稿。实际派发请在派单窗口确认。';
        focusAction();
        window.dispatchEvent(new CustomEvent('hud-goal-dispatch', { detail: { ...ids, title, prompt } }));
      }, 'primary'), button('取消', back)));
      promptInput.focus();
    }

    function depText(item, map) {
      return '依赖：' + (item.deps.map(id => brief(map.get(id)?.text || '已移除')).join('、') || '无');
    }
    function replies(parent, item) {
      const requests = data.requests.filter(r => r.itemId === item.id && r.version === item.v);
      for (const req of requests) {
        const box = el('div', 'reply');
        const current = items.get(item.id)?.v === item.v;
        box.append(note((current ? '当前版' : '旧版') + '回稿 · v' + item.v + ' · ' + (req.threadId || req.scope)));
        if (!req.results.length) box.append(note('已带入草稿，尚无派单回执。'));
        for (const r of [...req.results].reverse()) {
          box.append(note(when(r.at) + ' · ' + r.runId + ' · ' + r.status), el('p', 'copy', r.summary || '暂无摘要'));
        }
        parent.append(box);
      }
    }
    function historyView(open) {
      const close = button('返回目标', back);
      body.append(line(el('h3', '', '版本历史'), close), note('只读 · 按版本查看变动、依据和回稿。'));
      let map = new Map();
      const rows = [];
      for (const entry of data.history) {
        const prev = map;
        map = apply(new Map(prev), entry);
        const box = el('details', 'revision');
        const label = 'v' + entry.v + ' · ' + entry.action + ' · ' + when(entry.at);
        box.append(el('summary', '', label), note('来源：' + entry.source));
        for (const change of entry.changes) {
          const before = prev.get(change.id);
          const after = map.get(change.id);
          const kind = (after || before).kind;
          box.append(el('strong', '', kinds[kind] + (entry.id === change.id ? '' : ' · 依赖变动')));
          if (before) box.append(el('p', 'before', '原 v' + before.v + ' · ' + states[before.state] + '　' + before.text),
            note(depText(before, prev)));
          if (after) box.append(el('p', 'after', '新 v' + after.v + ' · ' + states[after.state] + '　' + after.text),
            note(depText(after, map)));
          else box.append(note('本项已移除'));
          replies(box, change);
        }
        rows.push(box);
      }
      rows.forEach((row, i) => {
        row.dataset.v = String(i + 1);
        row.open = open.size ? open.has(row.dataset.v) : i === rows.length - 1;
      });
      body.append(...rows.reverse());
    }

    function weightEditor(row) {
      start('weight');
      body.append(el('h3', '', '调整权重 · ' + labelOf(row.item)),
        note('建议 ' + row.suggested + ' 分 · ' + row.reason),
        note('各项分值换算成占比，合计 100%。手动分值优先，任务版本和完成状态不变。'));
      const value = field('相对分值（1 到 100）', String(row.score), 3);
      value.type = 'number';
      value.min = '1';
      value.max = '100';
      const reason = field('权重依据', row.manual?.reason || '', 120);
      reason.placeholder = '可选，例如：本轮先验收';
      const update = reset => {
        const n = Number(value.value);
        if (!reset && (!Number.isInteger(n) || n < 1 || n > 100)) return warn('请输入 1 到 100 的整数。');
        if (save(store => {
          if (reset) delete store.weights[row.item.id];
          else store.weights[row.item.id] = { value:n, reason:reason.value.trim() || '手动指定' };
        })) focusAction();
      };
      body.append(line(button('保存权重', () => update(false), 'primary'), button('恢复建议', () => update(true)), button('取消', back)));
      value.focus();
    }

    function appendView() {
      start('append');
      body.append(el('h3', '', '追加指令'), note('一次一条，仅在本机提炼。无法确定时只保留待核原因，请重新命名。'));
      const entry = field('输入或粘贴一条指令', '', 16000, 4);
      entry.placeholder = '新增子目标：核对清单，或指明已有子目标并写下改动';
      body.append(line(button('本机归类', () => {
        if (composing) return;
        if (!entry.value.trim()) return warn('请先填写指令。');
        const result = ingest({ scope, threadId, messageId:newId(), text:entry.value }, true);
        if (result.status !== 'queued') return warn(result.status === 'ignored' ? '已跳过自动通知。' : '未能保存，请核对当前任务。');
        back();
        const last = data.messages.at(-1);
        if (last && items.has(last.itemId)) { selected = last.itemId; render(); }
        notice.textContent = last?.reason || '已加入本机待核。';
      }, 'primary'), button('取消', back)));
      entry.focus();
    }

    function reviseMessage(msg) {
      start('correct');
      body.append(el('h3', '', '更正归属'), note(msg.reason + ' · 仅填写目标短标题或补充内容。'));
      const title = field('确认后的短标题', msg.text, 60);
      const picker = el('select');
      picker.setAttribute('aria-label', '归入位置');
      const choice = (id, label) => {
        const opt = el('option','',label);
        opt.value = id;
        picker.append(opt);
      };
      choice('add','新建子目标');
      for (const item of byChild(items)) choice(item.id, '补充到 · ' + labelOf(item));
      body.append(picker);
      const put = inbox => {
        const value = safeName(title.value, '');
        if (!inbox && !items.size) return warn('请先建立主目标。');
        if (!inbox && !value) return warn('请填写不含敏感信息的短标题。');
        if (save(store => {
          const record = store.messages.find(m => m.messageId === msg.messageId && m.threadId === msg.threadId);
          if (!record || record.kind !== msg.kind) throw Error();
          record.text = value;
          if (inbox) Object.assign(record, { kind:'inbox', reason:'手动移出主线' });
          else route(store, new Map(items), record, {kind:picker.value === 'add' ? 'add' : 'append', target:items.get(picker.value), value});
          selected = record.itemId || selected;
        })) focusAction();
      };
      body.append(line(button('确认归入', () => put(false), 'primary'), button('移到独立收件区', () => put(true)), button('取消', back)));
      title.focus();
    }

    function inboxView() {
      start('inbox');
      body.append(line(el('h3','','指令归类'),button('返回目标',back)), note('仅保留提炼结果。已归入的指令可在对应子项撤销，撤销后进入独立收件区。'));
      for (const [kind,label] of [['pending','待核'],['inbox','独立收件区'],['applied','已归入']]) {
        const group = data.messages.filter(m => m.kind === kind);
        body.append(el('h3','',label + ' · ' + group.length));
        for (const msg of group.reverse()) {
          const box = el('div','reply');
          box.append(note(when(msg.at) + ' · ' + msg.reason), el('p','copy',msg.text || (msg.version ? 'v' + msg.version : '等待命名')));
          if (kind !== 'applied') box.append(button('更正归属', () => reviseMessage(msg)));
          else if (items.has(msg.itemId)) box.append(button('定位子项', () => { selected = msg.itemId; back(); }));
          body.append(box);
        }
      }
      body.querySelector('button')?.focus();
    }

    function batchView(weights) {
      start('batch');
      const main = [...items.values()].find(x => x.kind === 'main');
      const lines = ['主目标 · ' + main.text, rules];
      const prior = data.batch;
      const rows = [...weights.values()].sort((a,b) => b.pct - a.pct);
      for (const r of rows) {
        const x = r.item;
        const who = execution(data, x, threadId);
        lines.push('', '□ ' + x.text + ' · v' + x.v + ' · ' + r.pct + '% · ' + states[x.state],
          depText(x, items), '负责人 · ' + who.owner + '　验收 · 待填写');
      }
      for (const item of items.values()) if (item.kind === 'keep') lines.push('保留 · ' + item.text);
      const diff = data.history.slice(prior?.v || 0).map(row => 'v' + row.v + ' ' + row.action + ' · ' +
        (row.changes[0].removed ? '已移除' : labelOf(row.changes[0])));
      if (diff.length) lines.push('', '本批变化', ...diff);
      body.append(el('h3','','分工草案'), note('仅本机编辑与保存，不会派单。请核对变更、角色和验收条件。'));
      const generated = lines.join('\n');
      const text = field('草案正文', prior?.text || generated, Math.max(60000, generated.length + (prior?.text.length || 0)), 12);
      const actions = line(button('保存草案', () => {
        if (!text.value.trim()) return warn('请填写草案。');
        if (save(store => { store.batch = { text:text.value, v:store.history.length }; })) notice.textContent = '分工草案已保存到本机。';
      }, 'primary'), button('取消', back));
      if (prior) {
        body.append(note('已载入上次手改草案 · v' + prior.v + '。可把本批变化附在末尾。'));
        const append = button('附上本批变化', () => {
          text.value += '\n\n' + generated;
          append.disabled = true;
          text.focus();
        });
        actions.append(append);
      }
      body.append(actions);
      text.focus();
    }

    function inspector(item, weights) {
      const box = el('section', 'detail');
      const entry = data.history[item.v - 1];
      box.append(line(el('h3', '', '已选' + kinds[item.kind]), badge(item)),
        el('p', 'copy', item.text), note('本项 v' + item.v + ' · ' + when(entry.at) + ' · ' + entry.source));
      if (item.kind === 'child') box.append(note(depText(item, items)));
      const target = undoTarget(data.history, item.id);
      const actions = line();
      if (item.kind !== 'main') actions.append(button('编辑', () => editor(item.kind, item)));
      else box.append(note('主目标已锁定，追加指令不能改写。'));
      if (item.kind === 'child') {
        const evidence = execution(data, item, threadId);
        actions.append(button('调整权重', () => weightEditor(weights.get(item.id))));
        box.append(note(assignmentLine(evidence) + ' · ' + evidence.assignmentSource));
        if (evidence.assignmentRunId) box.append(note('运行 ' + evidence.assignmentRunId + ' · 本项 v' + item.v));
        if (evidence.slots.length && evidence.assignmentPhase !== '已完成')
          box.append(note('上次已核实 · ' + evidence.slots.map(s => s.owner + ' / ' + (window.__HUD_SLOT_LABEL__?.(s.slotKey,s.model)||s.model)).join('、')));
      }
      if (item.state !== 'done') {
        const blocked = item.deps.some(id => items.get(id).state !== 'done');
        const finish = button(item.state === 'review' ? '复核并完成' : '标为完成',
          () => commit({ ...item, state: 'done' }, '完成' + kinds[item.kind]));
        finish.disabled = blocked;
        actions.append(finish);
        if (blocked) box.append(note('请先完成关联的依赖与保留项。'));
      } else actions.append(button('重新打开', () => commit({ ...item, state: 'open' }, '重开' + kinds[item.kind])));
      if (target && (item.kind !== 'main' || target.prior)) {
        actions.append(button('撤销本项', () => undoView(item, target)));
        if (data.messages.some(m => m.version === target.version && m.kind === 'applied'))
          box.append(note('撤销后，这条追加指令将移入独立收件区，可重新归类。'));
      }
      box.append(actions);
      if (item.kind === 'child') {
        const prepare = button('带入派单草稿', () => draft(item), 'primary');
        prepare.disabled = !threadId;
        box.append(prepare);
        if (!threadId) box.append(note('请先选择任务关联的具体会话，才能派单。'));
      }
      replies(box, item);
      return box;
    }

    function tree() {
      const weights = priorities(items, data);
      const pending = data.messages.filter(m => m.kind === 'pending').length;
      const inbox = data.messages.filter(m => m.kind === 'inbox').length;
      const controls = line(button('追加指令', appendView), button('待核 ' + pending + ' · 收件区 ' + inbox, inboxView));
      if (weights.size) controls.append(button('汇总分工草案', () => batchView(weights)));
      body.append(controls);
      if (!items.size) {
        body.append(el('h3', '', '先写下主目标'), note('再拆分可验收的子目标，关联依赖与需要保留的内容。仅在本机保存，不会自动派单。'),
          button('新增主目标', () => editor('main'), 'primary'));
        return;
      }
      const snap = snapshot(identity);
      if (snap) {
        const active = snap.items.find(x => x.id === snap.currentItemId);
        const step = el('div', 'step');
        step.append(el('strong', '', snap.phase + ' · ' + (active?.title || snap.title)), note('下一步　' + snap.nextStep));
        body.append(step);
      }
      body.append(note(rules));
      const layout = el('div', 'layout');
      const tree = el('div', 'tree');
      for (const kind of ['main', 'child', 'keep']) {
        const group = [...items.values()].filter(item => item.kind === kind);
        const label = el('h3', '', kinds[kind] + (kind === 'main' ? ' · 已锁定' : ' · ' + group.length));
        const header = line(label);
        if (kind !== 'main') header.append(button('新增' + kinds[kind], () => editor(kind)));
        tree.append(header);
        if (kind === 'child' && group.length) tree.append(note('相对重要性合计 100%，与完成度、费用分开计算。'));
        if (!group.length) tree.append(note(kind === 'child' ? '添加后，选中子目标即可起草派单。' : '列出本次不能改动的内容。'));
        for (const item of group) {
          const row = button('', () => {
            selected = item.id;
            notice.textContent = '';
            render();
            focusAction();
            revealDetail();
          }, 'row');
          row.setAttribute('aria-pressed', String(item.id === selected));
          row.append(el('span', 'label', brief(item.text)), badge(item), el('span', 'version', 'v' + item.v));
          const r = weights.get(item.id);
          if (r) {
            const weight = el('span', 'weight');
            weight.append(el('strong', 'pct', r.pct + '%'), (r.manual ? '手动 ' : '建议 ') + r.score + ' 分 · ' + (r.manual?.reason || r.reason));
            row.append(weight);
            const assignment = snap?.items.find(x => x.id === item.id);
            if (assignment && assignment.assignmentPhase !== '待分配')
              row.append(el('span','weight','执行分工 · ' + assignmentLine(assignment)));
          }
          tree.append(row);
        }
      }
      layout.append(tree, inspector(items.get(selected), weights));
      body.append(layout);
    }

    function render() {
      const last = data.history.at(-1);
      const children = [...items.values()].filter(item => item.kind === 'child');
      meta.replaceChildren(note('仅本机 · ' + (key.startsWith(prefix + 'task:') ? scope : '会话 ' + threadId)));
      if (last) {
        const progress = children.filter(item => item.state === 'done').length + '/' + children.length + ' 子目标完成';
        const info = line(el('strong', '', '当前 v' + last.v), note(progress));
        if (mode !== 'history') info.append(button('版本历史', () => {
          mode = 'history';
          render();
          body.querySelector('button').focus();
        }));
        meta.append(info, note('上次修改 · ' + when(last.at) + ' · ' + last.action));
      }
      const open = new Set([...body.querySelectorAll('details[open]')].map(d => d.dataset.v));
      error.replaceChildren();
      body.replaceChildren();
      if (mode === 'history') historyView(open);
      else tree();
    }
    function revealDetail() {
      if (root.clientWidth < 620) body.querySelector('.hg-detail')?.scrollIntoView?.({block:'nearest'});
    }
    function showLocated() {
      const id = focusQueue.get(focusKey(identity));
      if (!id || !items?.has(id) || !['tree','history'].includes(mode)) return;
      selected = id;
      mode = 'tree';
      render();
      if (!root.closest('[hidden]') && root.isConnected) {
        focusAction();
        revealDetail();
        focusQueue.delete(focusKey(identity));
      }
    }
    return { root, key, scope, threadId, sync, heading, locate: showLocated, busy: () => !['tree','history'].includes(mode) };
  }

  function mount(host, context = {}) {
    if (!host?.replaceChildren) return;
    for (const node of panels.keys()) if (node !== host && !node.isConnected) panels.delete(node);
    const identity = identify(context);
    const panel = panels.get(host);
    if (!identity) {
      panels.delete(host);
      const empty = el('section', 'panel');
      empty.setAttribute('role', 'status');
      empty.append(el('h2', '', '请选择具体任务'), note('请先选择任务群或进入具体会话。全局视图不保存目标，也不能派单。'));
      host.replaceChildren(empty);
      return;
    }
    const title = '目标工作簿';
    if (panel && panel.key === identity.key && panel.scope === identity.scope && panel.threadId === identity.threadId) {
      if (!host.contains(panel.root)) host.replaceChildren(panel.root);
      panel.locate();
      return;
    }
    const next = createPanel(host, identity, title);
    panels.set(host, next);
    next.sync();
    next.locate();
  }

  window.HUDGoals = Object.freeze({ mount, snapshot, addSuggestion, locate, ingest: input => ingest(input) });
})();
