/* ==========================================================================
 * Alma × HUD 三合一工作台 · 统一前端引擎 v3.0
 * - 38px 紧凑自适应顶栏（窄侧栏零截断，无重复 HUD 图标标题）
 * - 原版 HUD 会话瘦身内置 + Alma 实时去重共享上下文 + 静默实时群聊更新
 * - 非模板动态协同思维流（真实 1→N / N→1 波次拓扑 + 自动额度选模 + 实时派单）
 * - 完成态鲜明玉青色着色的纵向用量时间树（竖脊流光特效 + 状态快捷筛选）
 * - 用量统计大屏：5 KPI 微折线 + 左侧模型独立可选卡片 + 右侧图表与联动会话/群聊卡片
 * ========================================================================== */
(() => {
  'use strict';

  const BOOT = window.__HUD_BOOT__ || { mode: 'panel', token: '', apiBase: '', consoleUrl: '', mini: false, edge: false, tab: '' };
  const AVATARS = window.__HUD_AVATARS__ || {};
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const NODE_W = 286;
  const NODE_H_FALLBACK = 144;

  const HOST_COLORS = {
    alma: ['#776047', '#dabd96'],
    antigravity: ['#305dc8', '#93b2ff'],
    codex: ['#087967', '#69dabe'],
    deepseek: ['#2259ce', '#90b6ff'],
    claude: ['#ab5140', '#f39c80'],
    gemini: ['#3057bf', '#98b5ff'],
    cursor: ['#af512f', '#ffa67d'],
    grok: ['#435371', '#c2cfed'],
  };

  var studio, navigatorHUD;
  const views = ['hudchat','flow','tree','stats','legion','goals'];
  const state = {
    view: BOOT.tab === "quota" ? "stats" : views.includes(BOOT.tab) ? BOOT.tab : (BOOT.edge ? 'stats' : 'hudchat'),
    palette: safeGet('hud_v3_palette', 'linen'),
    theme: safeGet('hud_v3_theme', 'auto'),
    motion: safeGet('hud_v3_motion', 'auto'),
    powerAC: false,
    flowLayout: ['canvas','vertical','orbit'].includes(safeGet('hud-layout',''))?safeGet('hud-layout','canvas'):'canvas', foldDone:false, manualCanvas:false, cameraHistory:[],
    userPinnedLayout: false,
    scope: 'live',
    statusFilter: 'all',
    filterModelKey: null,
    selectedId: null,
    expandedVflowIds: new Set(),
    expandedTreeIds: new Set(),
    treeMode: 'all', // all | exchange | done | running
    treeSearch: '',
    scale: 0.85,
    tx: 24,
    ty: 24,
    isPanning: false,
    panStartX: 0, panStartY: 0, panTx: 0, panTy: 0,
    replaying: false,
    replayStep: 0,
    replayTimer: null,
    statsRange: '30d',
    statsAgent: 'all',
    quotaDetailId: null,
    statsExcludeCache: false,
    statsRhythmMode: 'day',
    statsData: null,
    statsLoading: false,
    data: null,
    activeGraph: null,
    routing: null,
    desktopStatus: null,
    consoleUrl: BOOT.consoleUrl || '',
    baseOrigin: '',
    token: BOOT.token || '',
    hudchatLoaded: false,
    refreshing: false,
    settingsOpen: false,
    dispatchDrafts: new Map(),
    dispatchRequests: new Map(),
    dispatchGoalRuns: new Map(),
    dispatchActive: null,
    dispatchOpener: null,
    dispatchSettingsRequest: null,
  };

  const sysDarkMQ = window.matchMedia?.('(prefers-color-scheme: dark)');
  const reducedMQ = window.matchMedia?.('(prefers-reduced-motion: reduce)');

  function safeGet(k, d) { try { return localStorage.getItem(k) || d; } catch { return d; } }
  function safeSet(k, v) { try { localStorage.setItem(k, v); } catch {} }
  function esc(s) {
    return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function fmtNum(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    return Number(n).toLocaleString('zh-CN');
  }
  function fmtCompact(n) {
    if (n === null || n === undefined || !Number.isFinite(Number(n))) return '—';
    const x = Number(n);
    if (x >= 1e9) return (x / 1e9).toFixed(1).replace(/\.0$/, '') + 'B';
    if (x >= 1e6) return (x / 1e6).toFixed(x >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
    if (x >= 1e3) return (x / 1e3).toFixed(x >= 1e5 ? 0 : 1).replace(/\.0$/, '') + 'k';
    return String(Math.round(x));
  }
  function fmtMoney(n) {
    if (!Number.isFinite(Number(n))) return '$0';
    const x = Number(n);
    if (x >= 1000) return `$${Math.round(x).toLocaleString('en-US')}+`;
    if (x >= 10) return `$${x.toFixed(0)}`;
    return `$${x.toFixed(2)}`;
  }
  function isDark() {
    if (state.theme === 'dark') return true;
    if (state.theme === 'light') return false;
    return Boolean(sysDarkMQ?.matches);
  }
  function effectivePower() {
    if (reducedMQ?.matches || state.motion === 'off') return 'battery';
    return state.powerAC === true ? 'ac' : 'battery';
  }
  // Stable identity comes from the assigned number, never the row position.
  function identity(n) {
    const full=String(n.modelName||'').trim();
    const raw=/^(alma|unknown|n\/a)$/i.test(full)?'':full;
    const name=raw||'型号待核实';
    const no=Number.isInteger(n.leadNo)&&n.leadNo>0&&!/(?:^|\s)#\d+\b/.test(name)?' #'+String(n.leadNo).padStart(2,'0'):'';
    return {name,no,label:name+no};
  }
  const roleOf=n=>/^Lead 子线程 #\d+$/.test(n.roleTag)?'子线程':n.roleTag;
  const briefIdentity=n=>n.shortModel && !n.leadNo && !/^(alma|unknown|n\/a)$/i.test(n.shortModel) ? n.shortModel : identity(n).label;
  function nodeColor(n) { return isDark() ? (n.darkColor || n.lightColor) : (n.lightColor || n.darkColor); }
  function hostColor(host) {
    const pair = HOST_COLORS[host] || HOST_COLORS.alma;
    return isDark() ? pair[1] : pair[0];
  }
  document.addEventListener('error',event=>{
    const img=event.target;
    if(!(img instanceof HTMLImageElement)||img.dataset.fallback)return;
    img.dataset.fallback='yes';
    img.src='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="16" fill="#d8e9e5"/><circle cx="16" cy="12" r="5" fill="#376e67"/><path d="M6 27a10 10 0 0 1 20 0" fill="#376e67"/></svg>');
  },true);
  function avatarSrc(key) {
    if (AVATARS[key]) return AVATARS[key];
    if (state.baseOrigin || BOOT.mode === 'http') {
      const origin = state.baseOrigin || '';
      return `${origin}/avatars/${encodeURIComponent(key || 'hud-main.png')}?token=${encodeURIComponent(state.token)}`;
    }
    return AVATARS['hud-main.png'] || '';
  }
  function svgEl(tag, attrs = {}) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
    return el;
  }
  function isDoneStatus(st) {
    return ['done', 'completed', 'verified', 'approved_result'].includes(String(st || ''));
  }
  function isRunningStatus(st) {
    return ['running', 'working', 'started'].includes(String(st || ''));
  }

  function parseConsoleInfo(urlStr) {
    if (!urlStr) return;
    try {
      const u = new URL(urlStr);
      state.baseOrigin = u.origin;
      const t = u.searchParams.get('token');
      if (t) state.token = t;
      state.consoleUrl = urlStr;
    } catch {}
  }
  if (BOOT.mode === 'http') {
    state.baseOrigin = location.origin;
    state.consoleUrl = location.href;
  } else if (state.consoleUrl) {
    parseConsoleInfo(state.consoleUrl);
  }

  function applyPrefs() {
    studio?.refresh();
    document.body.dataset.palette = state.palette;
    document.body.dataset.theme = isDark() ? 'dark' : 'light';
    document.body.dataset.power = effectivePower();timePower();
    document.getElementById('canvasWorld')?.classList.toggle('static',!state.powerAC||effectivePower()!=='ac');
    document.body.dataset.view = state.view;
    document.body.dataset.flowLayout = state.flowLayout;
    mountGoals();

    const frame = document.getElementById('hudchatFrame');
    frame?.contentWindow?.postMessage({
      type: 'hud-prefs',onAC:state.powerAC,
      palette: state.palette,
      theme: state.theme,
      motion: state.motion,
    }, '*');

    if (state.view === 'flow') {
      if (state.flowLayout !== 'vertical') renderCanvasEdges();
      else requestAnimationFrame(renderVerticalEdges);
    }
  }

  /* ---------------- Transport ---------------- */
  const transport = {
    isPanel: Boolean(window.alma && typeof window.alma.postMessage === 'function' && BOOT.mode !== 'http'),
    send(msg) {
      if (this.isPanel) { window.alma.postMessage(msg); return; }
      this.httpAction(msg);
    },
    async api(path, opts = {}, readDispatchRejection = false) {
      const sep = path.includes('?') ? '&' : '?';
      const url = `${state.baseOrigin}${path}${sep}token=${encodeURIComponent(state.token)}`;
      const res = await fetch(url, {
        ...opts,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${state.token}`, ...(opts.headers || {}) },
      });
      if (!res.ok) {
        if (readDispatchRejection && [400, 409, 410, 422].includes(res.status)) {
          const rejection = await res.json();
          if (rejection?.ok === false) return rejection;
        }
        throw new Error(`HTTP ${res.status}`);
      }
      return res.json();
    },
    async httpAction(msg) {
      try {
        if(msg.type==='tree-history'){
          try{onMessage({type:msg.type,data:await this.api('/api/tree-history'+(msg.cursor?'?cursor='+encodeURIComponent(JSON.stringify(msg.cursor)):''))})}
          catch{onMessage({type:msg.type,error:true})}
          return;
        }
        if (msg.type === 'ready') {
          const data = await this.api(`/api/state?scope=${encodeURIComponent(state.scope)}`);
          onMessage({ type: 'state', data, consoleUrl: state.consoleUrl });
          this.connectSSE();
        } else if (msg.type === 'refresh') {
          const data = await this.api('/api/refresh', { method: 'POST' });
          onMessage({ type: 'state', data, consoleUrl: state.consoleUrl });
          state.refreshing = false;
          renderTopbar();
        } else if (msg.type === 'setScope') {
          const data = await this.api(`/api/state?scope=${encodeURIComponent(msg.scope)}`);
          onMessage({ type: 'scopeData', scope: msg.scope, graph: data.graph,revision:data.revision });
        } else if (msg.type === 'getStats') {
          const data = await this.api(`/api/stats?range=${encodeURIComponent(msg.range)}&agent=${encodeURIComponent(msg.agent || 'all')}&excludeCache=${msg.excludeCache ? '1' : '0'}`);
          onMessage({ type: 'statsData', stats: data });
        } else if (msg.type === 'getDesktopStatus') {
          const st = await this.api('/api/desktop-status');
          onMessage({ type: 'desktopStatus', status: st });
        } else if (msg.type === 'getRouting') {
          const r = await this.api(`/api/routing?taskType=${encodeURIComponent(msg.taskType || 'general')}&requestId=${encodeURIComponent(msg.requestId)}${msg.allowPay === true ? '&allowPay=1' : ''}`);
          onMessage({ type: 'routingData', requestId: msg.requestId, routing: r });
        } else if (msg.type === 'dispatchTask') {
          const res = await this.api('/api/dispatch', { method: 'POST', body: JSON.stringify(msg) }, true);
          onMessage({ type: 'dispatchResult', requestId: msg.requestId, dryRun: msg.dryRun, result: res });
        } else if (msg.type === 'updatePref') {
          await this.api('/api/config', { method: 'POST', body: JSON.stringify(msg.patch || {}) }).catch(() => {});
        } else if (msg.type === 'openWide') {
          window.open(state.consoleUrl || location.href, '_blank');
        }
      } catch (err) {
        if (msg.type === 'getRouting' || msg.type === 'dispatchTask') {
          onMessage({ type: msg.type === 'getRouting' ? 'routingData' : 'dispatchResult', requestId: msg.requestId, dryRun: msg.dryRun, transportError: true });
          return;
        }
        state.refreshing = false;
        state.statsLoading = false;
        renderTopbar();
        if (msg.type === 'getStats') renderStats();
      }
    },
    connectSSE() {
      if (this.sse || !state.token) return;
      const es = new EventSource(`${state.baseOrigin}/api/stream?token=${encodeURIComponent(state.token)}`);
      this.sse = es;
      es.addEventListener('reader-jump',e=>onMessage({type:'reader-jump',jump:JSON.parse(e.data)}));
      es.addEventListener('state', (ev) => {
        try { onMessage({ type: 'state', data: JSON.parse(ev.data) }); } catch {}
      });
      es.addEventListener('hud-usage',ev=>{try{acceptMeter(JSON.parse(ev.data))}catch{}});
      es.addEventListener('delta', (ev) => {
        try { onMessage({ type: 'delta', delta: JSON.parse(ev.data) }); } catch {}
      });
      es.onerror = () => {
        meterSeq=-1;acceptMeter(null);
        if (state.data?.connection) {
          state.data.connection.state = 'offline';
          renderTopbar();
        }
      };
    },
  };

  // focusedId is for display and can be the newest session. Only the host
  // supplies currentThreadId. A task never inherits an unrelated active chat.
  function goalContext() {
    const scope = state.scope;
    const data = state.data;
    const thread = data?.currentThreadId;
    const task = data?.tasks?.find(t => t.id === scope);
    const bound = (!state.selectedSession || state.selectedSession === 'alma:' + thread)
      && (data?.currentScope ? data.currentScope === scope : scope === 'live' || task?.sources?.includes('alma:' + thread));
    return { scope, threadId: bound && typeof thread === 'string' ? thread : '' };
  }
  window.hudGoalContext = goalContext;

  let goalSubscription = '', goalSignature = '';
  function mountGoals() {
    const host = document.getElementById('pane-goals');
    const { scope, threadId } = goalContext();
    const task = state.data?.tasks?.find(t => t.id === scope);
    const taskTitle = task?.title || state.data?.almaThreads?.find(t => t.id === threadId)?.title || '';
    const events = threadId ? (state.data?.activity || []).filter(e => e.threadId === threadId) : [];
    const context = { scope, threadId, taskTitle, events, theme:state.theme, palette:state.palette, avatarSrc };
    const signature = JSON.stringify([scope, threadId, taskTitle, events, state.theme, state.palette]);
    if (goalSignature === signature) return;
    goalSignature = signature;
    window.HUDWorkbook?.mount(document.getElementById('hud-workbook'), context);
    if (!window.HUDGoals?.mount) { host.textContent = '目标组件暂不可用，请刷新工作台。'; return; }
    window.HUDGoals.mount(host, context);
    const subscription = JSON.stringify([scope, threadId]);
    if (transport.isPanel && goalSubscription !== subscription) {
      goalSubscription = subscription;
      transport.send({ type:'goal-subscription', scope, threadId });
    }
  }

  function syncHostScope() {
    const { currentScope, currentThreadId } = state.data;
    if (state.scopeChosen || !currentThreadId || !currentScope ||
        !(currentScope === 'live' || /^task:[0-9a-f]{18}$/.test(currentScope)) || state.scope === currentScope) return;
    pauseReplay();
    state.scope = currentScope;
    state.activeGraph = currentScope === 'live' ? state.data.graph : null;
    state.scopeRev = 0;
    state._didFitCanvas = false;
    if (currentScope !== 'live') transport.send({ type:'setScope', scope:currentScope });
  }
  let autoOpened=false;
  function openCurrentGroup(){
    const frame=document.getElementById('hudchatFrame');
    const taskId=state.data?.currentScope || state.data?.activeTaskId;
    if (taskId === 'live') return;
    const thread = state.data?.currentThreadId;
    if(!thread || !state.data?.tasks?.some(t=>t.id===taskId && t.sources?.includes('alma:'+thread)))return;
    if(autoOpened || !state.hudchatLoaded || !taskId || state.view!=='hudchat' || !frame)return;
    autoOpened=true;
    frame.contentWindow?.postMessage({type:'hud-open-group',taskId,automatic:true,hostSource:'alma:'+thread},'*');
  }
  let scopeTimer=0, statsTimer=0, lastStats=0;
  function refreshScope(){
    if(scopeTimer || state.scope==='live')return;
    scopeTimer=setTimeout(()=>{
      scopeTimer=0;
      if(state.scope!=='live')transport.send({type:'setScope',scope:state.scope});
    },95);
  }
  function scheduleStats(){
    if(statsTimer)return;
    statsTimer=setTimeout(()=>{
      statsTimer=0;
      if(state.view==='stats' && !state.statsLoading)requestStats();
    },Math.max(40,2200-(Date.now()-lastStats)));
  }
  function paintActive(){
    if(state.view==='tree'){
      renderTree(true);
    }else if(state.view==='flow'){
      if(state.isPanning){state.deferredPan=true;return}
      renderFlow();
    }else if(state.view==='stats' && document.activeElement?.tagName!=='SELECT')renderStats();
  }

  let navigationEpoch = 0;
  const returns = [];
  function rememberPosition(focus = document.activeElement) {
    const pane = document.getElementById('pane-' + state.view);
    const reading = pane.querySelector('#treeScroll,#vflowScroll');
    const anchor = reading && reading.scrollTop > 0 && [...reading.querySelectorAll('[data-tid],.vnode[data-id]')]
      .find(el=>(el.querySelector(':scope > .tt-detail')||el.querySelector(':scope > .tt-line')||el).getBoundingClientRect().bottom>reading.getBoundingClientRect().top);
    const anchorId = anchor && (anchor.dataset.tid || anchor.dataset.id);
    const offset = anchor && anchor.getBoundingClientRect().top - reading.getBoundingClientRect().top;
    const scroll = [pane, ...pane.querySelectorAll('[id]')].filter(el =>
      el.scrollTop || el.scrollLeft || /Scroll$/.test(el.id)).map(el => [el.id, el.scrollTop, el.scrollLeft]);
    const attribute = [...(focus?.attributes || [])].find(a => a.name.startsWith('data-'));
    const selection = typeof focus?.selectionStart === 'number' ? [focus.selectionStart, focus.selectionEnd] : null;
    const keys = ['view','scope','scopeRev','activeGraph','statusFilter','filterModelKey','selectedId',
      'treeMode','treeSearch','flowLayout','userPinnedLayout','scale','tx','ty','_didFitCanvas','manualCanvas','foldDone','cameraHistory','canvasScope',
      'statsRange','statsAgent','statsRhythmMode','statsExcludeCache','quotaDetailId','selectedSession','scopeChosen'];
    const saved = Object.fromEntries(keys.map(k => [k, state[k]]));
    const folds=[treeFold,searchFold,limits].map(m=>new Map(m));
    saved.expandedVflowIds = new Set(state.expandedVflowIds);
    saved.expandedTreeIds = new Set(state.expandedTreeIds);
    const inspector = !document.getElementById('inspector').hidden;
    function restoreFocus() {
      const target = focus?.isConnected && focus !== document.body ? focus :
        (focus?.id && document.getElementById(focus.id)) ||
        (attribute && [...pane.querySelectorAll('[' + attribute.name + ']')].find(el => el.getAttribute(attribute.name) === attribute.value)) ||
        document.querySelector('#mainSeg .is-active');
      target?.focus({ preventScroll:true });
      if (selection) target?.setSelectionRange?.(...selection);
    }
    function restoreScroll() {
      for (const [id,top,left] of scroll) {
        const el = document.getElementById(id);
        if (el) { el.scrollTop = top; el.scrollLeft = left; }
      }
      if (anchorId) {
        const match = [...reading.querySelectorAll('[data-tid],.vnode[data-id]')]
          .find(el=>(el.dataset.tid || el.dataset.id) === anchorId);
        if (match) reading.scrollTop += match.getBoundingClientRect().top - reading.getBoundingClientRect().top - offset;
      }
    }
    return { saved, inspector, restoreFocus, restoreScroll, folds };
  }
  function pushPosition(position = rememberPosition()) {
    returns.push(position);
    if (returns.length > 12) returns.shift();
    document.getElementById('navBack').hidden = false;
  }
  function returnToPosition(position) {
    const { saved, inspector, restoreFocus, restoreScroll } = position;
    const changed = state.scope !== saved.scope;
    pauseReplay();
    [treeFold,searchFold,limits].forEach((m,i)=>{m.clear();for(const [k,v] of position.folds[i])m.set(k,v)});
    Object.assign(state, saved);
    if (state.scope === 'live') state.activeGraph = state.data?.graph;
    document.body.dataset.flowLayout = state.flowLayout;
    document.getElementById('navBack').hidden = !returns.length;
    setView(saved.view, true);
    document.getElementById('inspector').hidden = true;
    if (inspector && saved.selectedId) renderInspector(saved.selectedId);
    applyCanvasTransform();
    restoreScroll();
    restoreFocus();
    if (changed) transport.send({type:'setScope',scope:state.scope});
  }
  function mergeExchanges(delta) {
    const byId = new Map((state.data.exchanges || []).map(e=>[e.id,e]));
    let dirty = false;
    for (const batch of [delta.exchanges,delta.newExchanges,delta.exchangeChanges]) {
      for (const mail of batch || []) {
        if (JSON.stringify(byId.get(mail.id)) === JSON.stringify(mail)) continue;
        byId.set(mail.id,mail);
        archive.rows.set(mail.id,mail);
        dirty = true;
      }
    }
    if (dirty) {
      const ordered = [...byId.values()].sort((a,b)=>b.sentAtMs-a.sentAtMs);
      const pin = new Set((delta.exchangeChanges || []).map(e=>e.id));
      state.data.exchanges = ordered.filter((e,i)=>i<240 || pin.has(e.id));
    }
    return dirty;
  }
  // This channel never selects a thread. Only the host's active chat supplies readings.
  function drawTrend(svg,points,key){
    if(!svg)return;
    const list=points||[],nums=(key==='rate'?list.flatMap(p=>[p.rate,p.estimate]):list.map(p=>p[key])).filter(Number.isFinite);
    const end=list.at(-1)?.at||0,start=Math.min(end-3000,list[0]?.at||end);
    const floor=key==='rate'?0:Math.min(...nums),span=Math.max(1,Math.max(...nums)-floor);
    const pathFor=(field)=>{
    let line='',last=null;
    for(const p of list){
      if(!Number.isFinite(p[field])){last=null;continue}
      const x=2+236*(p.at-start)/(end-start),y=30-27*(p[field]-floor)/span;
      line+=(last==null||p.at-last>3000?'M':'L')+x.toFixed(2)+' '+y.toFixed(2);
      last=p.at;
    }
    return line;
    };
    svg.querySelector('path').setAttribute('d',pathFor(key));
    const est=svg.querySelector('.estimated-rate');
    if(est)est.setAttribute('d',pathFor('estimate'));
  }
  function renderTrends(m,stale){
    const points=m?.history||[];
    const rows=m?.models||[];
    const seconds=Math.max(0,Math.round(((points.at(-1)?.at||0)-(points[0]?.at||0))/1000));
    for(const el of document.querySelectorAll('[data-trend-panel]')){
      if(el.closest('[hidden]'))continue;
      el.querySelector('.meter-range').textContent=seconds?'近 '+seconds+' 秒':'等待采样';
      drawTrend(el.querySelector('.speed-line'),points,'rate');
      drawTrend(el.querySelector('.total-line'),points,'total');
      const settled=el.querySelector('.meter-settled');
      const history=m?.breakdown||[], marker=JSON.stringify(history);
      if(settled.dataset.version!==marker){
        settled.dataset.version=marker;settled.replaceChildren();settled.hidden=!history.length;
        if(history.length){
          const title=document.createElement('b');title.textContent='本聊天已记账 · 按模型';settled.append(title);
          for(const item of history){
            const line=document.createElement('div');const cost=Number.isFinite(item.cost)?'≈$'+item.cost.toFixed(5):'待核价';
            line.textContent=item.model+'　'+fmtNum(item.total)+' tok · '+cost;settled.append(line)
          }
        }
      }
      const box=el.querySelector('.meter-models');
      const signature=JSON.stringify(rows.map(x=>x.key));
      if(box.dataset.keys!==signature){
        box.dataset.keys=signature;
        box.replaceChildren();
        for(const row of rows){
          const item=document.createElement('div');item.className='meter-row';
          item.innerHTML='<span></span><svg viewBox="0 0 240 34" preserveAspectRatio="none" aria-hidden="true"><path/></svg><b></b>';
          item.firstChild.textContent=(row.own?'主控 · ':'分工 · ')+row.label;
          box.append(item);
        }
      }
      el.querySelector('.meter-models-empty').hidden=rows.length>0;
      rows.forEach((row,i)=>{
        const item=box.children[i];
        const speed=!stale&&Number.isFinite(row.rate)?((row.speedEstimated??row.estimated)?'≈':'')+row.rate.toFixed(1):'—';
        item.lastChild.textContent=(row.estimated?'≈':'')+fmtCompact(row.total)+' tok · '+speed+' tok/s';
        drawTrend(item.querySelector('svg'),row.history,'rate');
      });
    }
  }
  function trendMarkup(){
    return `<div data-trend-panel>
      <div class="meter-context" data-meter="gauge"></div>
      <div class="meter-plots">
        <div><span>累计用量 · tok</span><svg class="total-line" viewBox="0 0 240 34" preserveAspectRatio="none" aria-label="会话用量趋势"><path/></svg></div>
        <div><span>输出速度 · tok/s</span><svg class="speed-line" viewBox="0 0 240 34" preserveAspectRatio="none" aria-label="会话速度趋势，虚线为估算"><path/><path class="estimated-rate" stroke-dasharray="3 4"/></svg></div>
      </div>
      <details class="meter-fold"><summary>按模型查看 <span class="meter-range"></span></summary>
        <div class="meter-models num"></div>
        <div class="meter-models-empty">暂无可核对的模型分工</div>
        <p>主控显示当前会话。直属分工按工作台的模型分组，不计入主控。分模型小图仅画各自实测速率。</p><div class="meter-settled"></div>
      </details>
    </div>`;
  }

  let meter=null, meterSeq=-1, staleTimer, gaugeExpiry;
  let pendingPaint=0,liveNodes=[];
  function scheduleMeter(){
    if(!pendingPaint)pendingPaint=requestAnimationFrame(()=>{pendingPaint=0;paintMeter()});
  }
  function acceptMeter(value, snapshot=false){
    if(!value){
      meter=null;clearTimeout(staleTimer);scheduleMeter();return;
    }
    if(!Number.isSafeInteger(value.seq)||!value.threadId||value.seq<meterSeq||((!snapshot||!meter)&&value.seq===meterSeq))return;
    meter=value;meterSeq=value.seq;
    clearTimeout(gaugeExpiry);
    if(value.windowUsage)gaugeExpiry=setTimeout(scheduleMeter,Math.max(1,value.windowUsage.measuredAt+60010-Date.now()));
    clearTimeout(staleTimer);
    if(value.state==='streaming'||value.models?.some(x=>x.rate!=null))
      staleTimer=setTimeout(()=>scheduleMeter(),value.basis==='工作台实测'?6700:2600);
    scheduleMeter();
  }
  function paintMeter(){
    const pill=document.getElementById('topRatePill');
    if(!pill)return;
    const m=meter, stale=m && Date.now()-m.at>(m.basis==='工作台实测'?6500:2500);
    const moving=m?.state==='streaming'&&!stale;
    const stateText=!m?'未连接当前聊天':stale&&m.state==='streaming'?'等待采样':moving?'正在输出':
      m.state==='settling'?'待回执':m.state==='waiting'?'等待输出':'空闲';
    const pending=m?.pending||0, total=m?.total??(pending?pending:null);
    const value=total==null?'—':total.toLocaleString('en-US');
    const amount=(m?.estimated||m?.partial?'≈':'')+value;
    const rate=moving&&Number.isFinite(m.rate)?(m.estimated&&!m.measured?'≈':'')+m.rate.toFixed(1):'—';
    const cost=!m?'—':m.included?'套餐内':m.cost==null?'待核价':'≈$'+m.cost.toFixed(5);
    const average=Number.isFinite(m?.windowRate);
    const speedLabel=average?'通道均 '+m.windowRate.toFixed(1):moving&&Number.isFinite(m.estimate)?'≈'+m.estimate.toFixed(1):rate;
    const caption=m?.total==null && pending?'本轮':'会话';
    pill.dataset.live=moving?'yes':'no';
    const summarySpeed=speedLabel==='—'?stateText:speedLabel+' tok/s';
    const compact=m?caption+' '+amount+' tok · '+summarySpeed:'会话 · 暂无信号';
    const full=compact+' · '+cost;
    const visible=m && (m.included || m.cost!=null) ?full:compact;
    if(pill.textContent!==visible)pill.textContent=visible;
    if(pill.scrollWidth>pill.clientWidth+1)pill.textContent=compact;
    if(pill.scrollWidth>pill.clientWidth+1&&m)pill.textContent=(m.estimated||m.partial?'≈':'')+fmtCompact(total)+' tok · '+summarySpeed;
    pill.title=full+'。点击查看工作台用量';
    const note=!m?'请选择普通聊天。隐身与隔离聊天不显示。':m.fromGraph?'尚无聊天回执，当前为工作台快照。':
      '累计按当前聊天已回报用量和本轮增量显示。≈ 为暂估，结算后以回执为准。'+
      (average?'通道均为近期窗口均速，不计入会话速度曲线。':'速度实线为会话实测，虚线为宿主估算。')+
      '费用按本机价格估算，以账户账单为准。';
    const g=m?.windowUsage;
    const gauge=g && Date.now()>=g.measuredAt && Date.now()-g.measuredAt<60000
      ? '上下文快照 '+fmtNum(g.occupied)+' / '+fmtNum(g.capacity)+' tok · '+Math.round(g.occupied/g.capacity*100)+'%'
      : '上下文占用暂无有效快照';
    const values={gauge:gauge+'　账户额度另计',state:stateText,total:amount,rate:speedLabel,cost,note,
      caption:m?.total==null&&pending?'本轮输出':'会话用量',
      base:fmtNum(m?.confirmed),pending:m?.pending?(m.estimated?'≈':'')+fmtNum(pending):'—'};
    for(const el of document.querySelectorAll('[data-meter]')){
      const next=values[el.dataset.meter];
      if(el.textContent!==next)el.textContent=next;
    }
    // Inspector and reading view must not substitute a stale platform average for the focused chat.
    const liveId=m?'alma:'+m.threadId:'';
    if(state.view==='flow'){
      for(const el of document.querySelectorAll('#nodeLayer .branch em[data-original]')){
        const here=el.parentElement.dataset.id===liveId && total!=null;
        const text=here?(m.estimated||m.partial?'≈':'')+fmtCompact(total)+' tok':el.dataset.original;
        if(el.textContent!==text)el.textContent=text;
        el.title=here?full:el.dataset.originalTitle;
      }
    }
    for(const el of liveNodes){
      const here=el.dataset.liveNode===liveId;
      const next=here?(el.classList.contains('node-tok')?amount+' tok':el.classList.contains('node-spd')?
        summarySpeed:full):el.dataset.fallbackText;
      if(next!=null && next!==el.textContent)el.textContent=next;
    }
    const badge=document.querySelector('.stats-live-badge');
    if(badge)badge.textContent=m?full:'当前聊天未连接';
    if(document.getElementById('liveMonitor')?.hidden===false||state.view==='stats')renderTrends(m,stale);
  }

  function onMessage(msg) {
    if(msg?.type==='show-meter'){
      acceptMeter(msg.value,true);
      if(document.getElementById('liveMonitor').hidden)toggleMeter();
      document.querySelector('#liveMonitor .meter-fold').open=true;
      return;
    }
    if(msg?.type==='hud-usage'){acceptMeter(msg.value);return}
    if (!msg || typeof msg !== 'object') return;
    if(msg.type==='tree-history'){acceptHistory(msg);return}
    if(msg.type==='goal-message' && transport.isPanel) {
      const { scope, threadId } = goalContext();
      if (threadId && threadId === msg.threadId && scope === msg.scope)
        window.HUDGoals?.ingest?.({ scope, threadId, messageId:msg.messageId, text:msg.text });
      return;
    }
    if(msg.type==='legion-result'){legionPending.get(msg.id)?.(msg);return}
    if(msg.type==='reader-jump'){
      if(state.view!=='hudchat') pushPosition(rememberPosition());
      autoOpened=true;setView('hudchat');
      const epoch=navigationEpoch;
      const f=document.getElementById('hudchatFrame'), jump=msg.jump;
      const locate=()=>epoch===navigationEpoch && f.contentWindow?.postMessage(jump.id.startsWith('task:')?{type:'hud-open-group',taskId:jump.id,at:jump.at}:{type:'hud-reply',...jump},state.baseOrigin);
      if(state.hudchatLoaded)locate();else f.addEventListener('load',locate,{once:true});return;
    }
    if (msg.consoleUrl) {
      parseConsoleInfo(msg.consoleUrl);
      ensureHudChatIframe();
    }
    if (msg.type === 'prefs' && msg.prefs) {
      if (msg.prefs.palette) state.palette = msg.prefs.palette;
      if (msg.prefs.theme) state.theme = msg.prefs.theme;
      if (msg.prefs.motion && safeGet('hud_v3_motion','auto')!=='off') state.motion = msg.prefs.motion;
      applyPrefs();paintActive();
    }
    if (msg.type === 'state' && msg.data) {
      if (msg.data.revision && msg.data.revision < state.data?.revision) return;
      receiveDispatchGoalRuns(msg.data.dispatchGoalRuns);
      if(typeof msg.data.onAC==='boolean')state.powerAC=msg.data.onAC;
      state.data = msg.data;
      if(Object.hasOwn(msg.data,"liveUsage"))acceptMeter(msg.data.liveUsage,true);
      syncHostScope();
      openCurrentGroup();
      state.routing = msg.data.routing || state.routing;
      if (state.scope === 'live') state.activeGraph = msg.data.graph;
      state.refreshing = false;
      renderAll();
    } else if (msg.type === 'delta' && msg.delta) {
      if (!state.data) { transport.send({ type: 'ready' }); return; }
      if(msg.delta.revision && msg.delta.revision<=state.data.revision)return;
      if(typeof msg.delta.onAC==='boolean'){state.data.onAC=msg.delta.onAC;if(state.powerAC!==msg.delta.onAC){state.powerAC=msg.delta.onAC;applyPrefs()}}
      receiveDispatchGoalRuns(msg.delta.dispatchGoalRuns);
      state.data.quotas = msg.delta.quotas || state.data.quotas;
      state.data.connection = msg.delta.connection || state.data.connection;
      const mailChanged = mergeExchanges(msg.delta);
      state.data.liveTelemetry = msg.delta.liveTelemetry || state.data.liveTelemetry;
      if (msg.delta.tasks) state.data.tasks = msg.delta.tasks;
      if (msg.delta.routing) state.routing = msg.delta.routing;
      if (state.scope === 'live' && msg.delta.liveGraph) state.activeGraph = msg.delta.liveGraph;

      for (const key of ['currentThreadId','currentScope','activity','activeTaskId','focusedId','agents','modelCards']) {
        if (key in msg.delta) state.data[key] = msg.delta[key];
      }
      if(msg.delta.revision)state.data.revision=msg.delta.revision;
      if(msg.delta.liveGraph)state.data.graph=msg.delta.liveGraph;
      syncHostScope();
      mountGoals();
      if(state.scope!=='live' && msg.delta.liveGraph && state.activeGraph?.scope===state.scope){
        const active=msg.delta.liveGraph.nodes.find(n=>n.id==='alma:'+msg.delta.focusedId);
        if(active && state.activeGraph.nodes.some(n=>n.id===active.id)){
          state.activeGraph.nodes=state.activeGraph.nodes.map(n=>n.id!==active.id?n:{
            ...n,status:active.status,statusLabel:active.statusLabel,actionTitle:active.actionTitle,
            tokens:active.tokens??n.tokens,speed:active.speed,tsMs:active.tsMs,time:active.time,modelName:active.modelName,shortModel:active.shortModel,
            avatarKey:active.avatarKey});
        }
      }
      if(state.scope!=='live' && (msg.delta.chatUpdated || msg.delta.changedTaskIds?.includes(state.scope)
          || msg.delta.agents?.length || state.activeGraph?.nodes?.some(n=>n.id.startsWith('subagent:')))){
        refreshScope();
      }

      openCurrentGroup();
      // Forward real-time group-chat changes to embedded HUDChat iframe silently
      const frame = document.getElementById('hudchatFrame');
      if (msg.delta.chatUpdated || msg.delta.addedNodeIds?.length || msg.delta.changedNodeIds?.length) {
        frame?.contentWindow?.postMessage({
          type: 'hud-signal',
          changedTaskIds: msg.delta.changedTaskIds || [],
        }, '*');
      }

      renderTopbar();
      const sig=JSON.stringify([state.view,state.scope,state.view==='tree'?msg.delta.activity:msg.delta.activity?.[0]?.id,msg.delta.liveGraph?.nodes?.map(n=>[n.id,n.status,n.statusLabel,n.modelName,n.actionTitle,n.tokens?.total,n.speed?.value,n.speed?.live,n.tsMs,n.summary,n.leadNo]),msg.delta.liveGraph?.edges,msg.delta.exchanges?.map(e=>[e.id,e.state,e.stateLabel,e.replyTo,e.repliedBy,e.answered,e.replyVerified,e.eventReason,e.nativeReason,e.events,e.fullText]),msg.delta.tasks?.map(t=>[t.id,t.totalTokens,t.title,t.sources])]);
      if((state.view==='tree' && msg.delta.changedNodeIds?.length) || sig!==state.lastPaint || (mailChanged && state.view==='tree') || state.view==='stats'){state.lastPaint=sig;paintActive();}
      if(state.view==='stats')scheduleStats();
      if (state.settingsOpen) renderSettingsPopover();
    } else if (msg.type === 'scopeData') {
      if (msg.scope === state.scope && (!msg.revision || msg.revision>=(state.scopeRev||0))) {
        state.scopeRev=msg.revision||0;
        state.activeGraph = msg.graph;
        paintActive();
      }
    } else if (msg.type === 'statsData' && msg.stats) {
      state.statsData = msg.stats;
      state.statsLoading = false;
      if (state.view === 'stats') renderStats();
    } else if (msg.type === 'routingData') {
      receiveDispatchRouting(msg);
    } else if (msg.type === 'dispatchResult') {
      receiveDispatchResult(msg);
    } else if (msg.type === 'desktopStatus') {
      state.desktopStatus = msg.status;
      if (state.settingsOpen) renderSettingsPopover();
    } else if (msg.type === 'switchTab' && msg.tab) {
      if(msg.tab==='flow'&&msg.memberId){studio?.jumpMember(msg.memberId);return}
      setView(msg.tab === 'quota' ? 'stats' : msg.tab);
    }
  }

  /* ---------------- 静态骨架（38px 超紧凑自适应顶栏） ---------------- */
  const root = document.getElementById('app');
  root.innerHTML = `
    <div class="app-shell">
      <header class="topbar" role="banner">
        <div class="topbar-left">
          <span class="conn-dot" id="connDot" title="同步状态"></span>
          <button type="button" class="top-rate-pill num" id="topRatePill" aria-expanded="false" aria-controls="liveMonitor">会话 · 等待连接</button>
        </div>

        <nav class="segmented" id="mainSeg" aria-label="主视图切换">
          <div class="seg-thumb" id="segThumb"></div>
          <button type="button" class="seg-btn" data-view="hudchat"><span class="seg-full">HUD 会话</span><span class="seg-short">会话</span></button>
          <button type="button" class="seg-btn" data-view="flow"><span class="seg-full">思维流</span><span class="seg-short">思维流</span></button>
          <button type="button" class="seg-btn" data-view="tree"><span class="seg-full">时间树</span><span class="seg-short">时间树</span></button>
          <button type="button" class="seg-btn" data-view="stats"><span class="seg-full">用量统计</span><span class="seg-short">用量</span></button>
          <button type="button" class="seg-btn" data-view="legion">军团</button>
          <button type="button" class="seg-btn" data-view="goals"><span class="seg-full">目标</span><span class="seg-short">目标</span></button>
        </nav>

        <div class="topbar-right">
          <button type="button" class="icon-btn" id="refreshBtn" title="立即同步">
            <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.7"/><path d="M13.2 2.8v2.7h-2.7"/></svg>
          </button>
          <button type="button" class="icon-btn" id="settingsBtn" title="外观、自动选模与桌面通道">
            <svg viewBox="0 0 16 16" width="13.5" height="13.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><line x1="2.5" y1="4.5" x2="13.5" y2="4.5"/><circle cx="6" cy="4.5" r="1.5" fill="var(--paper)"/><line x1="2.5" y1="8" x2="13.5" y2="8"/><circle cx="10.5" cy="8" r="1.5" fill="var(--paper)"/><line x1="2.5" y1="11.5" x2="13.5" y2="11.5"/><circle cx="7" cy="11.5" r="1.5" fill="var(--paper)"/></svg>
          </button>
          <button type="button" class="icon-btn" id="openWideBtn" title="在独立大窗打开">
            <svg viewBox="0 0 16 16" width="12.5" height="12.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"><path d="M9.5 2.5h4v4M13.5 2.5l-6 6M13 9.2v3.3a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h3.3"/></svg>
          </button>
        </div>
      </header>

      <section id="liveMonitor" hidden aria-label="当前聊天用量监控">
        <div class="meter-head"><b>当前聊天</b><span data-meter="state"></span>
          <span class="meter-unit">最近 30 秒</span>
          <button type="button" id="meterHide" aria-label="收起监控">收起</button>
        </div>
        <div class="meter-values num">
          <div><span data-meter="caption">会话用量</span> · tok<strong data-meter="total"></strong></div>
          <div>速度 · tok/s<strong data-meter="rate"></strong></div>
          <div>预估费用<strong data-meter="cost"></strong></div>
        </div>
        ${trendMarkup()}
        <div class="meter-split num">已回报 <b data-meter="base"></b> tok</div>
        <div data-meter="note"></div>
      </section>
      <div id="hud-workbook"></div>
      <aside class="floating-popover" id="settingsPopover" hidden></aside>
      <div class="dispatch-modal-backdrop" id="dispatchBackdrop" hidden></div>

      <button type="button" id="navBack" hidden>← 返回原处</button>
      <main class="main-views">
        <section class="view-pane" id="pane-hudchat">
          <div class="hudchat-fallback" id="hudchatFallback">
            <div>正在连接原版 <strong>HUD 会话</strong> 内置引擎…</div>
            <div style="font-size:11.5px;color:var(--mute)">已启用去重 Alma 实时共享上下文与静默群聊同步</div>
            <button type="button" class="work-btn" id="hudchatRetryBtn">在独立大窗打开</button>
          </div>
          <iframe class="hudchat-frame" id="hudchatFrame" title="本地会话簿" hidden></iframe>
        </section>

        <section class="view-pane" id="pane-flow">
          <div class="subbar" id="flowSubbar"></div>
          <div class="now-line" id="nowLine" hidden></div>
          <div class="replay-hud" id="replayHud" hidden>
            <span class="replay-step-text" id="replayStepText">准备回放…</span>
            <div class="replay-track"><div class="replay-fill" id="replayFill"></div></div>
            <span class="num" id="replayTokText" style="font-weight:620;font-size:11px">0 tok</span>
            <button type="button" class="ctrl-btn ctrl-text" id="replayResetBtn">重置</button>
          </div>
          <div class="flow-body">
            <div class="vflow-scroll" id="vflowScroll">
              <div class="vflow-stage" id="vflowStage">
                <svg class="vflow-edge-layer" id="vflowEdgeLayer" xmlns="http://www.w3.org/2000/svg"></svg>
                <div class="vflow-content" id="vflowContent"></div>
              </div>
              <div class="empty-state" id="vflowEmpty" hidden>当前筛选条件下没有匹配节点</div>
            </div>

            <div class="cflow-wrap" id="cflowWrap">
              <div class="canvas-pane">
              <div class="canvas-viewport" id="canvasViewport" tabindex="0" role="group" aria-label="思维流画布，方向键平移，加减缩放，0 重设，F 全图，Esc 返回">
                <div class="canvas-world" id="canvasWorld">
                  <div class="stage-bands" id="stageBands"></div>
                  <svg class="edge-layer" id="edgeLayer" xmlns="http://www.w3.org/2000/svg"></svg>
                  <div class="node-layer" id="nodeLayer"></div>
                </div>
              </div>
              <div class="canvas-toolbar">
                <div class="flow-legend">
                  <span class="lg-item">→ 分派</span><span class="lg-item">⇢ 回传</span>
                </div>
                <button type="button" class="ctrl-btn" id="foldDone">收起结束项</button>
                <div class="canvas-controls">
                  <button type="button" class="ctrl-btn" id="undoView" aria-label="返回上个视口" title="返回上个视口 (Esc)" disabled><svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round"><path d="M6 2 2 6l4 4M3 6h6a4 4 0 0 1 0 8H6"/></svg></button>
                  <button type="button" class="ctrl-btn" id="zoomOutBtn" aria-label="缩小">−</button>
                  <span class="zoom-readout num" id="zoomReadout">100%</span>
                  <button type="button" class="ctrl-btn" id="zoomInBtn" aria-label="放大">+</button>
                  <span class="ctrl-sep"></span>
                  <button type="button" class="ctrl-btn ctrl-text" id="readableBtn" title="按可读宽度重设 (0)">重设</button>
                  <button type="button" class="ctrl-btn ctrl-text" id="fitViewBtn" title="显示全部分工 (F)">全图</button>
                </div>
              </div>
              </div>
              <aside class="inspector" id="inspector" hidden></aside>
            </div>
          </div>
        </section>

        <section class="view-pane" id="pane-tree">
          <div class="tree-scroll" id="treeScroll">
            <div class="tree-inner" id="treeInner"></div>
          </div>
        </section>

        <section class="view-pane" id="pane-stats">
          <div class="stats-scroll" id="statsScroll">
            <div class="stats-inner" id="statsInner"></div>
          </div>
        </section>
        <section class="view-pane" id="pane-goals" aria-label="任务目标"></section>
        <section class="view-pane" id="pane-legion">
          <header><strong>军团</strong><span id="lgSize">读取中…</span><span id="lgCount"></span><button id="lgRefresh" type="button">刷新</button></header>
          <div id="lgError" role="alert"></div>
          <div class="lg-columns"><section><h2>常备队伍</h2><p>派单后由 Alma 启动指挥会话，按各队指令执行。</p><div id="lgSquads"></div></section>
          <section><h2>成员名册</h2><p>点击职责查看配置与红线。战绩为胜场 / 参战，军衔随战绩晋升。</p><div id="lgRoster"></div></section></div>
        </section>
      </main>
    </div>
  `;

  window.addEventListener('hud-workbook-open', event => {
    const context = goalContext();
    const { itemId, scope, threadId } = event.detail || {};
    if ((scope && scope !== context.scope) || (threadId && threadId !== context.threadId)) return;
    setView('goals');
    if (typeof itemId === 'string' && itemId) window.HUDGoals?.locate?.(context, itemId);
  });
  document.getElementById('navBack').onclick=()=>{ if(returns.length) returnToPosition(returns.pop()); };
  const legionPane=document.getElementById('pane-legion');
  const legionPending=new Map(), sending=new Set();
  let lgBusy=false,lgOps=[],lgLoaded=false;
  const roles={cmd:'指挥',eng:'工程',rev:'评审',sco:'侦察'};
  const lgText=x=>typeof x==='object'?JSON.stringify(x):String(x??'—');
  async function legionCall(action,body){
    if(transport.isPanel)return new Promise((resolve,reject)=>{
      const id=crypto.randomUUID();
      const timeout=setTimeout(()=>{legionPending.delete(id);reject(Error('请求超时，请刷新确认状态'))},55000);
      legionPending.set(id,m=>{clearTimeout(timeout);legionPending.delete(id);m.error?reject(Error(m.error)):resolve(m.data)});
      transport.send({type:'legion',id,action,body});
    });
    const r=await fetch(state.baseOrigin+'/api/legion/'+action,{method:body?'POST':'GET',headers:{Authorization:'Bearer '+state.token,'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(55000)});
    const result=await r.json();if(!r.ok||result.error)throw Error(result.error||r.statusText);return result;
  }
  const legionRanks=['新兵','下士','中士','少尉','中尉','上尉','少校','上校'];
  function lgUnits(units){
    return units.map(u=>`<details class="lg-unit" data-id="${esc(u.id)}">
      <summary><span class="lg-key">${esc(u.duty?.title||u.callsign)}</span><span>${esc(roles[u.role]||'')} · ${esc(u.role)}</span><b title="获胜 / 参战">${esc(u.stats?.wins??0)}/${esc(u.stats?.ops??0)}</b>
      <span class="lg-job">${esc(u.duty?.detail||u.notes?.[0]||'职责待补充')}</span>
      <small>${esc(u.callsign)} · 军衔 ${esc(legionRanks[u.rank]||u.rankName||'待核')}</small>
      <small>${esc(u.agent)} · ${esc(u.model||'默认模型')} · ${esc(u.effort||'自动')}</small></summary>
      <dl>${(u.notes||[]).map(n=>{const [name,...v]=String(n).split('｜');return '<dt>'+esc(v.length?name:'备注')+'</dt><dd>'+esc(v.length?v.join('｜'):name)+'</dd>'}).join('')}</dl>
    </details>`).join('');
  }
  function lgSquads(squads,units){
    const keys={budget:'预算（美元）',timeLimit:'时限（分钟）',worktrees:'独立工作树',noPushMain:'禁止推送主分支',confirmBrief:'任务书确认',askOnlyForPermissions:'仅询问权限',maxRework:'最多返工',overBudget:'超预算',base:'执行环境',reports:'报告',onFail:'失败处理'};
    return squads.map(s=>`<article class="lg-squad" data-id="${esc(s.id)}">
     <h3>${esc(s.name)}</h3><div class="lg-meta">${esc(s.formation)} · ${esc(s.cwd)}</div>
     <div class="lg-control">预算 $${esc(s.orders.budget)} · ${esc(s.orders.timeLimit)} 分钟 · 返工 ${esc(s.orders.maxRework)} 次 · ${s.orders.worktrees?'独立工树':'共用目录'}${s.orders.overBudget==='pause'?' · 超支暂停':''}</div>
     <div class="lg-members">${s.slots.map(m=>{const u=units.find(x=>x.id===m.unitId)||m.unit;return '<button type="button" data-unit="'+esc(m.unitId)+'">'+esc(u?.duty?.title||u?.callsign||m.unitId)+' · '+esc(u?.callsign||u?.role)+'</button>'}).join('')}</div>
     <details><summary>常备指令与验收目标</summary><dl>${Object.entries({...s.orders,signoff:s.signoff}).map(([key,v])=>'<dt>'+esc(key==='signoff'?'人工签收':keys[key]||key)+'</dt><dd>'+esc(typeof v==='boolean'?(v?'是':'否'):({halt:'全队停下',continue:'其他成员继续',here:'本机',rounds:'按轮次',pause:'暂停并询问'})[v]||lgText(v))+'</dd>').join('')}</dl>
     <div class="lg-goal">${s.objectives?.length?s.objectives.map(x=>esc(lgText(x))).join('<br>'):'未配置自动验收目标'}</div></details>
     <form data-name="${esc(s.name)}"><textarea required rows="2" aria-label="${esc(s.name)}任务" placeholder="交给这支队伍的任务…"></textarea><button type="submit">一键派单</button></form>
     <output aria-live="polite"></output><div class="lg-op"></div></article>`).join('');
  }
  function paintOps(){
    legionPane.querySelector('#lgCount').textContent=lgOps.length+' 项进行中';
    for(const card of legionPane.querySelectorAll('.lg-squad')){
      const row=lgOps.find(r=>(r.op||r).squadId===card.dataset.id||r.squad?.id===card.dataset.id);
      const op=row?.op||row,form=card.querySelector('form'),btn=form.querySelector('button');
      btn.disabled=!!card.dataset.unavailable||!!op||sending.has(form.dataset.name);
      btn.textContent=card.dataset.unavailable?'暂不可派单':sending.has(form.dataset.name)?'提交中…':op?'进行中':'一键派单';
      card.querySelector('.lg-op').textContent=op?[op.id,op.state,op.task,...Object.entries(row.progress||{}).map(([n,v])=>n+' '+Math.round(v*100)+'%')].filter(Boolean).join(' · '):'';
    }
  }
  // Never detach a live textarea. Replacing it also cancels IME composition
  // and destroys the undo stack, even if the value is restored immediately.
  function syncSquads(squads,units){
    const list=legionPane.querySelector('#lgSquads');
    const existing=new Map([...list.children].map(card=>[card.dataset.id,card]));
    const template=document.createElement('template');
    template.innerHTML=lgSquads(squads,units);
    const next=[...template.content.children];
    const ids=new Set(next.map(card=>card.dataset.id));
    if(ids.size!==next.length || ids.has(''))throw Error('队伍标识无效');
    for(const incoming of next){
      const current=existing.get(incoming.dataset.id);
      if(!current){list.append(incoming);continue}
      existing.delete(incoming.dataset.id);
      const form=current.querySelector('form'), name=incoming.querySelector('form').dataset.name;
      delete current.dataset.unavailable;
      form.dataset.name=name;
      form.querySelector('textarea').setAttribute('aria-label',name+'任务');
      for(const selector of ['h3','.lg-meta','.lg-control','.lg-members','details dl','.lg-goal']){
        const old=current.querySelector(selector),fresh=incoming.querySelector(selector);
        if(!old||!fresh)continue;
        if(old.innerHTML!==fresh.innerHTML)old.replaceChildren(...fresh.childNodes);
      }
    }
    for(const card of existing.values()){
      const input=card.querySelector('textarea');
      if(!input.value && input!==document.activeElement){card.remove();continue}
      card.dataset.unavailable='true';
      card.querySelector('output').textContent='队伍已变更，草稿保留在本页。请核对后再操作。';
    }
  }
  async function loadLegion(full=true){
    if(lgBusy)return;lgBusy=true;
    const status=legionPane.querySelector('#lgError'),button=legionPane.querySelector('#lgRefresh');
    button.disabled=true;
    try{
      const [active,roster,squads]=await Promise.all([legionCall('active'),full&&legionCall('roster'),full&&legionCall('squads')]);
      if(full){
        const open=[...legionPane.querySelectorAll('.lg-unit[open]')].map(x=>x.dataset.id);
        legionPane.querySelector('#lgRoster').innerHTML=lgUnits(roster.units);
        syncSquads(squads.squads,roster.units);
        legionPane.querySelector('#lgSize').textContent=squads.squads.length+' 支队伍 · '+roster.units.length+' 名成员';
        for(const u of legionPane.querySelectorAll('.lg-unit'))u.open=open.includes(u.dataset.id);
        lgLoaded=true;
      }
      lgOps=active.ops;paintOps();status.textContent='';
    }catch(e){status.textContent='军团读取失败 · '+e.message+'，请刷新重试。'}
    finally{button.disabled=false;lgBusy=false}
  }
  legionPane.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    if(b.id==='lgRefresh')loadLegion();
    if(b.dataset.unit){const u=[...legionPane.querySelectorAll('.lg-unit')].find(u=>u.dataset.id===b.dataset.unit);if(u){u.open=true;u.scrollIntoView({block:'center'})}}
  });
  legionPane.addEventListener('submit',async e=>{
    e.preventDefault();const f=e.target,squad=f.dataset.name,task=f.querySelector('textarea').value.trim();
    if(f.closest('.lg-squad')?.dataset.unavailable)return;
    const current=()=>f.isConnected&&f.dataset.name===squad?f.parentElement:null;
    const note=s=>{const out=current()?.querySelector('output');if(out)out.textContent=s};
    if(!task){note('请填写任务内容');return}
    if(sending.has(squad))return;
    sending.add(squad);paintOps();note('正在提交…');
    try{
      const d=await legionCall('deploy',{squad,task});note('已创建行动 '+d.op.id);
      const field=current()?.querySelector('textarea');if(field?.value.trim()===task)field.value='';
      lgOps.push({op:d.op});
    }catch(err){note('派单未确认 · '+err.message+'。请先刷新核对，避免重复提交。')}
    finally{sending.delete(squad);paintOps();loadLegion(false)}
  });
  setInterval(()=>{if(state.view==='legion'&&!document.hidden&&lgLoaded)loadLegion(false)},6500);

  function updateSegThumb() {
    const seg = document.getElementById('mainSeg');
    const active = seg?.querySelector(`.seg-btn[data-view="${state.view}"]`);
    const thumb = document.getElementById('segThumb');
    if (!active || !thumb || active.offsetWidth === 0) return;
    if (active.offsetLeft < seg.scrollLeft || active.offsetLeft + active.offsetWidth > seg.scrollLeft + seg.clientWidth)
      seg.scrollLeft = active.offsetLeft - (seg.clientWidth - active.offsetWidth) / 2;
    const rect=active.getBoundingClientRect();
    const x=rect.left-seg.getBoundingClientRect().left+seg.scrollLeft-seg.clientLeft;
    thumb.style.width=rect.width+'px';
    thumb.style.transform='translateX('+(x-thumb.offsetLeft)+'px)';
  }

  if (typeof ResizeObserver !== 'undefined') {
    const watch=new ResizeObserver(updateSegThumb);
    document.querySelectorAll('#mainSeg,#mainSeg .seg-btn').forEach(el=>watch.observe(el));
  }
  function renderTopbar() {
    document.querySelectorAll('#mainSeg .seg-btn').forEach(b=>{
      const active=b.dataset.view===state.view;
      b.classList.toggle('is-active',active);
      if(active)b.setAttribute('aria-current','page');
      else b.removeAttribute('aria-current');
    });
    const dot = document.getElementById('connDot');
    const conn = state.data?.connection;
    const tel = state.data?.liveTelemetry;
    if (dot) {
      dot.className = 'conn-dot' + (conn?.state === 'stale' || conn?.state === 'cached' ? ' is-stale' : conn?.state === 'offline' ? ' is-offline' : '');
      dot.title = `${conn?.label || '同步中'} · 版本 #${conn?.revision ?? 0}${tel?.peakTokPerSec ? ` · 峰值 ${tel.peakTokPerSec} tok/s` : ''}`;
    }
    paintMeter();
    document.getElementById('refreshBtn')?.classList.toggle('is-spinning', state.refreshing);
    updateSegThumb();
  }

  function setView(v, returning = false) {
    if (!views.includes(v)) return;
    if(v===state.view && !returning && v==='hudchat' && state.hudchatLoaded){openCurrentGroup();return;}
    if(v!==state.view)navigatorHUD?.leave(v);
    if (v !== state.view) { pauseReplay();state.deferredPan=false;stopPan(); }
    navigationEpoch++;
    state.view = v;timePower();studio?.view(v);
    if(v==='legion' && (!returning || !lgLoaded))loadLegion();
    document.body.dataset.view = v;
    syncChatVisibility();
    renderTopbar();
    mountGoals();
    if (v === 'hudchat') {
      ensureHudChatIframe();openCurrentGroup();
    } else if (v === 'flow') {
      renderFlow();
    } else if (v === 'tree') {
      renderTree();
    } else if (v === 'stats') {
      renderStats();
      if (!state.statsLoading && (!state.statsData || Date.now()-lastStats>2200)) requestStats();
    }
    navigatorHUD?.enter(v,!returning);
  }

  function syncChatVisibility() {
    const pane=document.getElementById('pane-hudchat');
    const active=state.view==='hudchat';
    if(pane) pane.inert=!active;
    const frame=document.getElementById('hudchatFrame');
    if(state.hudchatLoaded)frame?.contentWindow?.postMessage({type:'hud-visible',active},'*');
  }
  function ensureHudChatIframe() {
    if(state.view!=='hudchat')return;
    const frame = document.getElementById('hudchatFrame');
    const fb = document.getElementById('hudchatFallback');
    if (!frame || !state.baseOrigin || !state.token) return;
    if (frame.dataset.token === state.token) return;
    const src = `${state.baseOrigin}/hudchat/index.html?token=${encodeURIComponent(state.token)}&palette=${encodeURIComponent(state.palette)}&theme=${encodeURIComponent(state.theme)}`;
    frame.dataset.token = state.token;
    state.hudchatLoaded = false;
    frame.src = src;
    frame.onload = () => {
      state.hudchatLoaded = true;
      frame.hidden = false;syncChatVisibility();openCurrentGroup();
      if (fb) fb.hidden = true;
      frame.contentWindow?.postMessage({ type: 'hud-prefs',onAC:state.powerAC, palette: state.palette, theme: state.theme, motion: state.motion }, '*');
    };
    setTimeout(() => {
      if (!state.hudchatLoaded && fb) {
        fb.querySelector('div').innerHTML = '当前面板沙盒未允许直接加载本地 iframe，请点击下方在独立大窗打开完整版 <strong>HUD 会话</strong>';
      }
    }, 3500);
  }

  function jumpToHudChat({ sessionId = '', taskId = '', eventId = '' }) {
    pushPosition(rememberPosition());
    autoOpened = true;
    setView('hudchat');
    const epoch = navigationEpoch;
    const frame = document.getElementById('hudchatFrame');
    const locate = () => {
      if (epoch !== navigationEpoch || !state.baseOrigin) return;
      frame.contentWindow?.postMessage({ type: 'hud-locate', sessionId, taskId, eventId }, state.baseOrigin);
    };
    if (state.hudchatLoaded) locate();
    else frame.addEventListener('load', locate, {once:true});
  }

  /* ---------------- 模块 2：动态非模板协同思维流 ---------------- */
  function currentGraph() {
    return state.activeGraph || state.data?.graph || {
      scope: 'live', title: '全局实时协同思维流', subtitle: '', stages: [], vflowPlan: [], nodes: [], edges: [],
      totalTokens: 0, runningCount: 0, blockedCount: 0, peakSpeed: 0, worldWidth: 960, worldHeight: 540,
    };
  }

  function matchNode(n) {
    if (state.filterModelKey && n.host !== state.filterModelKey && n.modelKey !== state.filterModelKey) return false;
    if (state.statusFilter === 'running') return isRunningStatus(n.status);
    if (state.statusFilter === 'done') return isDoneStatus(n.status);
    if (state.statusFilter === 'attention') return n.status === 'blocked' || n.status === 'waiting';
    return true;
  }

  function usageBoxHtml(n) {
    if (!Number.isFinite(n.tokens?.total)) {
      return `<div class="usage-box"><div class="usage-row"><span>Token 消耗</span><strong>—</strong></div><div class="usage-basis">${esc(n.speed?.basis || '无消耗记录')}</div></div>`;
    }
    const t = n.tokens;
    const parts=[t.input,t.output,t.reasoning,t.cacheRead];
    const known=parts.every(v=>Number.isFinite(v)&&v>=0);
    const denom = known ? Math.max(1, parts.reduce((a,b)=>a+b,0)) : 1;
    return `
      <div class="usage-box">
        <div class="usage-row"><span>Token 明细（含缓存）</span><strong class="num">${fmtNum(t.total)}</strong></div>
        ${known ? `<div class="usage-split-bar">
          <div style="width:${(t.input / denom) * 100}%;background:#3057bf"></div>
          <div style="width:${(t.output / denom) * 100}%;background:#0e7a65"></div>
          <div style="width:${(t.reasoning / denom) * 100}%;background:#b45309"></div>
          <div style="width:${(t.cacheRead / denom) * 100}%;background:var(--mute);opacity:0.4"></div>
        </div>` : ''}
        <div class="usage-grid">
          <span>输入：<b>${fmtNum(t.input)}</b></span>
          <span>输出：<b>${fmtNum(t.output)}</b></span>
          <span>推理：<b>${fmtNum(t.reasoning)}</b></span>
          <span>缓存：<b>${fmtNum(t.cacheRead)}</b></span>
        </div>
        <div class="usage-basis">速率：${n.speed?.value !== null && n.speed?.value !== undefined ? `${n.speed.value} tok/s` : '暂无速率'} · ${esc(n.speed?.basis || '')}</div>
      </div>`;
  }

  function renderFlowSubbar(g) {
    const sub = document.getElementById('flowSubbar');
    if (!sub) return;
    const tasks = state.data?.tasks || [];
    const seenModels = new Map();
    for (const n of g.nodes) if (!seenModels.has(n.host)) seenModels.set(n.host, n);
    const counts = {
      all: g.nodes.length,
      done: g.nodes.filter((n) => isDoneStatus(n.status)).length,
      running: g.nodes.filter((n) => isRunningStatus(n.status)).length,
      attention: g.nodes.filter((n) => n.status === 'blocked' || n.status === 'waiting').length,
    };
    const r = state.routing;
    const routeText = r?.recommended
      ? `自动主力：${r.recommendedName}${r.recommendedRemaining !== null ? ` · 余 ${r.recommendedRemaining}%` : ''}${r.recommendedSpeed ? ` · ${r.recommendedSpeed} tok/s` : ''}`
      : '自动路由就绪';

    const previous = sub.contains(document.activeElement)?document.activeElement:null;
    if(previous?.tagName==='SELECT' && !state.replaying){
      previous.onblur=()=>queueMicrotask(()=>{
        if(state.view==='flow' && previous.isConnected)renderFlowSubbar(currentGraph());
      });
      return;
    }
    const markup=`<div class="map-tools">
       <select id="flowScopeSel" aria-label="选择思维链来源">
         <option value="live">全局任务</option>
         ${tasks.map(t=>`<option value="${esc(t.id)}">${esc(t.title||t.id)}</option>`).join('')}
       </select>
       <div class="layout-switch">
         ${[['vertical','精读流'],['canvas','全景画布'],['orbit','星轨']].map(([k,l])=>`<button type="button" id="layout-${k}" class="ls-btn${state.flowLayout===k?' is-active':''}" data-layout="${k}" aria-pressed="${state.flowLayout===k}">${l}</button>`).join('')}
       </div>
       <button type="button" class="work-btn is-primary" id="openDispatchBtn" title="${esc(routeText)}">+ 派单</button>
       <button type="button" id="replayFlowBtn">${state.replaying?'暂停':'回放'}</button>
      </div>
      <div class="map-filters">
       <select id="mapStatus" aria-label="按状态筛选">
         ${[['all','全部'],['running','执行中'],['attention','待核'],['done','已结束']].map(([k,l])=>`<option value="${k}">${l} ${counts[k]}</option>`).join('')}
       </select>
       <select id="mapModel" aria-label="按平台筛选">
         <option value="">全部平台</option>
         ${[...seenModels].map(([k,n])=>`<option value="${esc(k)}">${esc(k||n.shortModel)}</option>`).join('')}
       </select>
       <select id="mapStage" aria-label="定位阶段"><option value="">定位阶段</option>
         ${g.stages.map(s=>`<option value="${esc(s.id)}">${esc([s.shortLabel||s.label,s.topologyBadge].filter(Boolean).join(' · '))}</option>`).join('')}
       </select>
       <span class="route-chip"><i></i>${esc(routeText)}</span>
       <span class="map-total num" title="${esc(routeText)}">${fmtCompact(g.totalTokens)} tok${g.peakSpeed>0?`<span> · 峰值 ${g.peakSpeed} tok/s</span>`:''}</span>
      </div>`;
    if(sub.__markup===markup && sub.querySelector('#mapStatus')?.value===state.statusFilter && sub.querySelector('#mapModel')?.value===(state.filterModelKey||'') && sub.querySelector('#flowScopeSel')?.value===state.scope)return;
    sub.__markup=markup;
    sub.innerHTML=markup;
    sub.querySelector('#flowScopeSel').value=state.scope;
    const status=sub.querySelector('#mapStatus'), model=sub.querySelector('#mapModel');
    status.value=state.statusFilter;model.value=state.filterModelKey||'';
    if(model.selectedIndex<0){model.value='';state.filterModelKey=null}
    status.onchange=()=>{state.statusFilter=status.value;renderFlow()};
    model.onchange=()=>{state.filterModelKey=model.value||null;renderFlow()};
    sub.querySelector('#mapStage').onchange=e=>{
      const sid=e.target.value;e.target.value='';
      if(!sid)return;
      if(state.flowLayout!=='vertical')focusCanvasStage(sid);
      else [...document.querySelectorAll('.vf-stage-block')].find(el=>el.dataset.stageId===sid)?.scrollIntoView({behavior:effectivePower()==='ac'?'smooth':'instant',block:'start'});
    };
    if(previous?.id)sub.querySelector('#'+previous.id)?.focus({preventScroll:true});

    sub.querySelector('#flowScopeSel')?.addEventListener('change', (e) => {
      pauseReplay();
      state.scopeRev=0;
      state.scopeChosen = true;
      state.selectedSession = '';
      state.scope = e.target.value;
      mountGoals();
      state.filterModelKey=null;state.statusFilter="all";
      state.activeGraph=null;state._didFitCanvas=false;
      state.selectedId = null;
      document.getElementById('inspector').hidden = true;
      transport.send({ type: 'setScope', scope: state.scope });
    });
    sub.querySelector('#openDispatchBtn')?.addEventListener('click', (e) => {
      openDispatchDraft(dispatchTaskContext(), null, e.currentTarget);
    });
    sub.querySelectorAll('[data-layout]').forEach((b) => b.addEventListener('click', () => {
      switchMap(b.dataset.layout);
      state.userPinnedLayout = true;
      document.body.dataset.flowLayout = state.flowLayout;
      renderFlow();
    }));
    sub.querySelector('#replayFlowBtn')?.addEventListener('click', () => startFlowReplay());
  }

  function renderNow(g){
    const line=document.getElementById('nowLine');
    const running=g.nodes.filter(n=>n.status==='running').sort((a,b)=>Number(b.id==='alma:'+state.data?.focusedId)-Number(a.id==='alma:'+state.data?.focusedId)||b.tsMs-a.tsMs);
    const n=running[0];
    line.hidden=!n || state.replaying;
    if(line.hidden)return;
    const latest=state.data?.activity?.find(e=>'alma:'+e.threadId===n.id);
    const text=latest?.title || n.actionTitle;
    const focused=line.contains(document.activeElement);
    const sig=[n.id,briefIdentity(n),text,running.length,latest?.id].join('|');
    if(line.dataset.signature===sig)return;
    line.dataset.signature=sig;
    line.innerHTML=`<button type="button" class="now-focus" aria-label="定位当前工作节点">
      <img class="${n.monoIcon?'mono-icon':''}" alt="" src="${esc(avatarSrc(n.avatarKey))}">
      <strong>${esc(briefIdentity(n))}</strong><span class="now-title">${esc(brief(text))}</span>
      <span class="now-jump">${running.length>1?running.length+' 路 · ':''}定位 ↓</span></button>`;
    if(focused)line.firstElementChild.focus({preventScroll:true});
    line.firstElementChild.onclick=()=>{
      state.filterModelKey=null;state.statusFilter='all';state.selectedId=n.id;renderFlow();
      if(state.flowLayout==='vertical')document.querySelector('.vnode[data-id="'+CSS.escape(n.id)+'"]')?.scrollIntoView({block:'center',behavior:effectivePower()==='ac'?'smooth':'instant'});
      else focusCanvasStage(n.stage,n.id);
    };
  }

  function renderFlow() {
    const g=currentGraph();
    if(state.canvasScope!==state.scope){
      orbitCamera.clear();state.canvasScope=state.scope;state.manualCanvas=false;state._didFitCanvas=false;
      state.cameraHistory=[];state.foldDone=false;state.tx=state.ty=0;state.scale=1;
    }
    renderFlowSubbar(g);renderNow(g);
    if(state.flowLayout==='vertical')renderVerticalFlow(g);
    else renderCanvasFlow(g);
    studio?.graphUpdate(g);
    liveNodes=document.querySelectorAll('[data-live-node]');
    scheduleMeter();
  }

  function renderVerticalFlow(g) {
    const content = document.getElementById('vflowContent');
    const empty = document.getElementById('vflowEmpty');
    const stage = document.getElementById('vflowStage');
    if (!content || !stage) return;

    const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
    const epoch=navigationEpoch;
    const draw=()=>{if(epoch===navigationEpoch&&content.__draw===draw)renderVerticalEdges()};
    content.__draw=draw;
    const narrow = (stage.clientWidth || window.innerWidth) <= 640;
    const plan = g.vflowPlan?.length
      ? g.vflowPlan
      : g.stages.map((s) => ({ stageId: s.id, blocks: g.nodes.filter((n) => n.stage === s.id).map((n) => ({ type: 'single', id: n.id })) }));

    let shown = 0;
    const html = plan.map((sp) => {
      const st = g.stages.find((s) => s.id === sp.stageId);
      if (!st) return '';
      const blkHtml = [];
      for (const blk of sp.blocks || []) {
        if (blk.type === 'single') {
          const n = nodeById.get(blk.id);
          if (n && matchNode(n)) { shown++; blkHtml.push(`<div class="vf-single-row">${vnodeHtml(n, nodeById)}</div>`); }
        } else {
          const list = (blk.ids || []).map((id) => nodeById.get(id)).filter((n) => n && matchNode(n));
          if (list.length) {
            shown += list.length;
            const cls = narrow ? 'vf-branch-group is-narrow-rail' : `vf-branch-group ${list.length === 2 || blk.cols === 2 ? 'cols-2' : ''}`;
            blkHtml.push(`<div class="${cls}">${list.map((n) => vnodeHtml(n, nodeById)).join('')}</div>`);
          }
        }
      }
      if (!blkHtml.length) return '';
      return `<div class="vf-stage-block" data-stage-id="${st.id}">
        <div class="vf-stage-header">
          <span class="vf-stage-title">${esc(st.label)}</span>
          ${st.topologyBadge ? `<span class="vf-topo-badge">${esc(st.topologyBadge)}</span>` : ''}
          <span class="vf-stage-time">${esc(st.time)}</span>
        </div>
        ${blkHtml.join('')}
      </div>`;
    }).join('');

    const scroll=document.getElementById('vflowScroll');
    const reader=document.activeElement;
    const focusAttr=content.contains(reader)&&[...reader.attributes].find(a=>a.name.startsWith('data-'));
    const anchor=scroll.scrollTop>0 && [...content.querySelectorAll('.vnode')].find(b=>b.getBoundingClientRect().bottom>scroll.getBoundingClientRect().top);
    const y=anchor && anchor.getBoundingClientRect().top;
    content.innerHTML = html;
    if(anchor){
      const row=[...content.querySelectorAll('.vnode')].find(b=>b.dataset.id===anchor.dataset.id);
      if(row)scroll.scrollTop+=row.getBoundingClientRect().top-y;
    }
    if(focusAttr)[...content.querySelectorAll('['+focusAttr.name+']')].find(el=>el.getAttribute(focusAttr.name)===focusAttr.value)?.focus({preventScroll:true});
    if (empty) empty.hidden = shown > 0;

    content.querySelectorAll('[data-vtoggle]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.vtoggle;
        const card = btn.closest('.vnode');
        const will = !state.expandedVflowIds.has(id);
        if (will) { state.expandedVflowIds.add(id); state.selectedId = id; }
        else state.expandedVflowIds.delete(id);
        btn.setAttribute('aria-expanded',String(will));
        card.classList.toggle('is-expanded', will);
        card.classList.toggle('is-selected', will);
        const hint = card.querySelector('.vnode-expand-hint');
        if (hint) hint.textContent = will ? '收起 ▴' : '展开 ▾';
        const section=card.querySelector('.vnode-expand');
        requestAnimationFrame(()=>{
          if(!section||!section.getAnimations?.().length)draw();
          else Promise.allSettled(section.getAnimations().map(a=>a.finished)).then(draw);
        });
      });
    });
    content.querySelectorAll('[data-open-chat]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const n = nodeById.get(btn.dataset.openChat);
        if (n) jumpToHudChat({ sessionId: n.sessionId || '', taskId: n.taskId || '', eventId: n.eventId || '' });
      });
    });
    content.querySelectorAll('[data-open-tree]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        pushPosition();
        jumpToTree(btn.dataset.openTree);
      });
    });

    requestAnimationFrame(draw);
  }

  function vnodeHtml(n, nodeById) {
    const c = isDoneStatus(n.status) ? (isDark() ? '#5ce0bd' : '#0e7a65') : nodeColor(n);
    const hc = hostColor(n.host);
    const exp = state.expandedVflowIds.has(n.id);
    const tokText = Number.isFinite(n.tokens?.total) ? `${fmtCompact(n.tokens.total)} tok` : '—';
    const spdEmpty = n.speed?.value === null || n.speed?.value === undefined;
    const spdText = spdEmpty ? '暂无速率' : `${n.speed.live?'':'均 '}${n.speed.value} tok/s`;
    const future = state.replaying && n.order > state.replayStep;
    const up = (n.parentIds || []).map((id) => nodeById.get(id)).filter(Boolean);
    const statusText = isDoneStatus(n.status) ? `${n.statusLabel} ✓` : n.statusLabel;

    return `
      <article class="vnode is-${n.status}${exp ? ' is-expanded' : ''}${state.selectedId === n.id ? ' is-selected' : ''}${future ? ' is-future-replay' : ''}"
        data-id="${esc(n.id)}" style="--node-c:${c}">
        <button type="button" class="vnode-head" data-vtoggle="${esc(n.id)}" aria-expanded="${exp}">
          <div class="vnode-top">
            <div class="node-avatar-wrap">
              <img class="node-avatar${n.monoIcon ? ' mono-icon' : ''}" src="${esc(avatarSrc(n.avatarKey))}" alt="${esc(identity(n).label)}"/>
              <span class="node-host-dot" style="background:${hc}"></span>
            </div>
            <div class="node-who">
              <div class="node-model" style="color:${nodeColor(n)}">${esc(identity(n).label)}</div>
              <div class="node-role">${esc(roleOf(n))} · ${esc(n.time.slice(0, 5))}</div>
            </div>
            <span class="status-badge st-${n.status}">${esc(statusText)}</span>
          </div>
          <div class="vnode-title">${esc(brief(n.actionTitle))}</div>
          <div class="vnode-summary">${esc(n.summary)}</div>
          <div class="vnode-foot">
            <div class="vnode-metrics">
              <span class="node-tok num" data-live-node="${esc(n.id)}" data-fallback-text="${esc(tokText)}">${esc(tokText)}</span>
              <span data-live-node="${esc(n.id)}" data-fallback-text="${esc(spdText)}" class="node-spd num${n.speed?.live ? ' is-live' : spdEmpty ? ' is-empty' : ''}">${esc(spdText)}</span>
            </div>
            <span class="vnode-expand-hint">${exp ? '收起 ▴' : '展开 ▾'}</span>
          </div>
        </button>
        <div class="vnode-expand"><div class="vnode-expand-inner"><div class="vnode-detail-pad">
          ${usageBoxHtml(n)}
          <ul class="detail-list">${(n.details || []).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
          ${up.length ? `<div class="lineage-chips"><span class="lin-label">上游</span>${up.map((p) => `<span class="lin-chip">↑ ${esc(identity(p).label)}</span>`).join('')}</div>` : ''}
          <div class="detail-foot">
            <span class="artifact-chip">${esc(n.artifact)}</span>
            <div style="display:flex;gap:5px">
              <button type="button" class="jump-link-btn" data-open-tree="${esc(n.id)}">时间树 →</button>
              <button type="button" class="jump-link-btn" data-open-chat="${esc(n.id)}">原对话 ↗</button>
            </div>
          </div>
        </div></div></div>
      </article>`;
  }

  function renderVerticalEdges() {
    if (state.view !== 'flow' || state.flowLayout !== 'vertical') return;
    const svg = document.getElementById('vflowEdgeLayer');
    const stage = document.getElementById('vflowStage');
    const content = document.getElementById('vflowContent');
    if (!svg || !stage || !content) return;
    const sr = stage.getBoundingClientRect();
    if (!sr.width || !sr.height) return;

    const w = Math.ceil(sr.width);
    const h = Math.ceil(stage.scrollHeight);
    const g = currentGraph();
    const nodeById = new Map(g.nodes.map((n) => [n.id, n]));
    const rects = new Map();
    content.querySelectorAll('.vnode').forEach((el) => {
      const r = el.getBoundingClientRect();
      rects.set(el.dataset.id, {
        left: r.left - sr.left, right: r.right - sr.left,
        top: r.top - sr.top, bottom: r.bottom - sr.top,
        cx: r.left - sr.left + r.width / 2, height: r.height,
        inBranch: Boolean(el.closest('.vf-branch-group')),
      });
    });

    const key=JSON.stringify([w,h,[...rects],g.edges,g.nodes.map(n=>[n.id,n.status,nodeColor(n)]),isDark(),effectivePower()]);
    if(svg.__last===key && svg.childNodes.length)return;
    const boxes=[...rects.values()];
    const defs = svgEl('defs');
    const rootG = svgEl('g');
    let idx = 0;
    for (const e of g.edges) {
      const pNode = nodeById.get(e.from);
      const cNode = nodeById.get(e.to);
      const pr = rects.get(e.from);
      const cr = rects.get(e.to);
      if (!pNode || !cNode || !pr || !cr) continue;

      let x1, y1, x2, y2, d;
      // Single-column groups have a clear outer margin. In wide branch
      // groups, approach from the row gap so sibling cards stay unobstructed.
      const leftClear=p=>boxes.every(q=>q===p || q.right>=p.right || q.bottom<=p.top || q.top>=p.bottom);
      const rail=3+(idx%3)*2;
      if(leftClear(pr)&&leftClear(cr)){
        x1=pr.left;y1=pr.top+pr.height*.63;
        x2=cr.left;y2=cr.top+cr.height*.34;
        const sign=y2>=y1?1:-1;
        d='M '+x1+' '+y1+' Q '+rail+' '+y1+' '+rail+' '+(y1+sign*8)+' V '+(y2-sign*8)+' Q '+rail+' '+y2+' '+x2+' '+y2;
      } else {
        x1=pr.cx;y1=pr.top-1;
        x2=cr.cx;y2=cr.top-1;
        const start=y1-6,end=y2-6;
        d='M '+x1+' '+y1+' V '+start+' H '+rail+' V '+end+' H '+x2+' V '+y2;
      }

      const gid = `vg-${idx}`;
      const isDone = isDoneStatus(cNode.status);
      const isRun = isRunningStatus(cNode.status);
      const isBlocked = cNode.status === 'blocked' || cNode.status === 'waiting';
      const c1 = isDone ? (isDark() ? '#5ce0bd' : '#0e7a65') : nodeColor(pNode);
      const c2 = isDone ? (isDark() ? '#5ce0bd' : '#0e7a65') : nodeColor(cNode);
      const grad = svgEl('linearGradient', { id: gid, gradientUnits: 'userSpaceOnUse', x1, y1, x2, y2 });
      grad.appendChild(svgEl('stop', { offset: '0%', 'stop-color': c1 }));
      grad.appendChild(svgEl('stop', { offset: '100%', 'stop-color': c2 }));
      defs.appendChild(grad);
      const arrow=svgEl('marker',{id:gid+'-arrow',orient:'auto',markerUnits:'userSpaceOnUse',
        viewBox:'0 0 12 12',markerWidth:12,markerHeight:12,refX:11,refY:6,overflow:'visible'});
      arrow.appendChild(svgEl('path',{d:'M1 1 L11 6 L1 11 L4 6 Z',fill:c2}));
      defs.appendChild(arrow);

      const hiddenRep = state.replaying && (pNode.order > state.replayStep || cNode.order > state.replayStep);
      const grp = svgEl('g', { class: `edge-group${e.kind==='reply'?' back':''}${isBlocked ? ' is-blocked' : ''}${isRun ? ' is-running' : ''}${isDone ? ' is-done' : ''}${hiddenRep ? ' is-hidden-replay' : ''}` });
      grp.dataset.from=e.from;grp.dataset.to=e.to;
      grp.appendChild(svgEl('path', { d, class: 'edge-base', 'marker-end':'url(#'+gid+'-arrow)', stroke: `url(#${gid})`, 'stroke-width': isRun ? 3.2 : 2.3 }));
      grp.appendChild(svgEl('path', { d, class: 'edge-ribbon', stroke: `url(#${gid})`, 'stroke-width': isRun ? 3.6 : 2.6 }));
      if (!isBlocked && effectivePower() === 'ac' && (isRun || idx % 2 === 0)) {
        const orb = svgEl('circle', { r: isRun ? 3.8 : 2.8, fill: c2, class: 'flow-orb', opacity: isRun ? 0.94 : 0.72 });
        orb.appendChild(svgEl('animateMotion', { dur: isRun ? '1.9s' : '3.8s', repeatCount: 'indefinite', path: d, begin: `${-(idx * 0.55).toFixed(2)}s` }));
        grp.appendChild(orb);
      }
      rootG.appendChild(grp);
      idx++;
    }
    svg.setAttribute('viewBox',[0,0,w,h].join(' '));
    svg.setAttribute('width',String(w));
    svg.setAttribute('height',String(h));
    svg.replaceChildren(defs,rootG);
    svg.__last=key;studio?.paint();studio?.refresh();
    if(document.body.dataset.focus==='blur')svg.pauseAnimations?.();
  }

  // Keep the reading view's coordinates untouched. Each connected component
  // has a central routing gutter. Only supplied edges enter the drawing.
  let atlas;
  const fixedHues=new Map();
  const mapTint=n=>/^#[0-9a-f]{6}$/i.test(nodeColor(n))?nodeColor(n):branchTint(n.id);
  const branchTint=id=>{
    let h=2166136261;
    for(const c of String(id))h=Math.imul(h^c.charCodeAt(0),16777619);
    if(!fixedHues.has(id)){
      let hue=Math.round(((h>>>0)*137.507764)%360);
      const others=[...fixedHues.values()];
      for(let retry=0;retry<24 && others.some(a=>Math.abs((a-hue+540)%360-180)<Math.min(36,160/(1+others.length)));retry++)
        hue=(hue+137)%360;
      fixedHues.set(id,hue);
    }
    return 'hsl('+fixedHues.get(id)+' 54% '+(isDark()?68:39)+'%)';
  };
  // Rank within connected components. Feedback edges are drawn, never used
  // to invent a hierarchy. Cyclic peers share a band when there is no root.
  function mapBranches(g,width) {
    const byId=new Map(g.nodes.map(n=>[n.id,n]));
    const links=g.edges.filter(e=>byId.has(e.from)&&byId.has(e.to)&&e.from!==e.to);
    const peers=new Map(), parents=new Map(), children=new Map();
    for(const id of byId.keys()) {
      peers.set(id,new Set()); parents.set(id,new Set()); children.set(id,new Set());
    }
    for(const {from,to,kind} of links) {
      peers.get(from).add(to); peers.get(to).add(from);
      if(kind!=='reply'){parents.get(to).add(from);children.get(from).add(to)}
    }
    const focus='alma:'+(state.data?.currentThreadId||state.data?.focusedId);
    const rank=n=>isRunningStatus(n.status)?0:isDoneStatus(n.status)?2:1;
    const sort=(a,b)=>rank(a)-rank(b)||(a.leadNo??a.order??0)-(b.leadNo??b.order??0)||a.id.localeCompare(b.id);
    const seen=new Set(), components=[], loose=[];
    const liveOnly=state.foldDone && !state.replaying && state.statusFilter!=='done';
    const keep=new Set();
    for (const n of g.nodes) {
      if (!liveOnly || rank(n)<2 || n.id===focus || !parents.get(n.id).size && children.get(n.id).size) keep.add(n.id);
    }
    for(const id of keep) for(const p of parents.get(id)) keep.add(p);
    for(const start of g.nodes) {
      if(seen.has(start.id)||!keep.has(start.id)) continue;
      const ids=new Set([start.id]);
      for(const id of ids){
        seen.add(id);
        for(const peer of peers.get(id)) if(keep.has(peer))ids.add(peer);
      }
      if(ids.size===1 && start.id!==focus){loose.push(start); continue}
      const members=[...ids].map(id=>byId.get(id));
      const main=members.find(n=>n.id===focus&&!parents.get(n.id).size);
      const degree=new Map(members.map(n=>[n.id,parents.get(n.id).size]));
      const bands=[];
      while(degree.size) {
        let band=members.filter(n=>degree.get(n.id)===0);
        if(!band.length)band=members.filter(n=>degree.has(n.id));
        band.sort((a,b)=>Number(b===main)-Number(a===main)||sort(a,b));
        for(const n of band)degree.delete(n.id);
        for(const n of band)for(const id of children.get(n.id)) if(degree.has(id))degree.set(id,degree.get(id)-1);
        bands.push(band);
      }
      components.push({bands,order:ids.has(focus)?-1:Math.min(...members.map(rank))});
    }
    components.sort((a,b)=>a.order-b.order);
    if(loose.length)components.push({bands:[loose.sort(sort)]});
    const pad=12, gap=16, H=78, rowGap=26;
    const cols=width<312?1:Math.max(2,Math.min(6,Math.floor((width-8)/194)));
    const W=Math.min(244,Math.floor((width-2*pad-gap*(cols-1))/cols));
    const pos=new Map();
    let y=14;
    for(const {bands} of components) {
      for(const band of bands) {
        for(let j=0;j<band.length;j+=cols){
          const row=band.slice(j,j+cols);
          const w=row.length===1?Math.min(width-2*pad,Math.max(W,Math.min(296,W+68))):W;
          const left=(width-row.length*w-(row.length-1)*gap)/2;
          row.forEach((n,k)=>pos.set(n.id,{n,x:left+k*(w+gap),y,w,h:H,root:!parents.get(n.id).size && !!children.get(n.id).size}));
          y+=H+rowGap;
        }
      }
      y+=4;
    }
    return {width,height:Math.max(1,y-12),pos,edges:links.filter(e=>pos.has(e.from)&&pos.has(e.to)),
      hidden:g.nodes.length-pos.size,cols,W,gap};
  }

  // Horizontal legs stay inside the gaps above / below each row. Use an
  // interior channel only when its entire vertical run clears every card.
  function routeBetween(a,b,i,boxes,rails) {
    const dir=b.y>=a.y?1:-1;
    const same=a.y===b.y;
    const port=(p,sign)=>p.x+p.w/2+sign*Math.min(22,p.w*.2);
    const side=Math.sign(b.x+b.w/2-a.x-a.w/2);
    const x=port(a,side), end=port(b,-side);
    const y=dir===1?a.y+a.h+1:a.y-1;
    const dest=same?b.y+b.h+1:dir===1?b.y-1:b.y+b.h+1;
    const startGap=y+dir*(10+i%3*2), endGap=dest-dir*(10+i%3*2);
    let points=[[x,y],[x,startGap]];
    if(!same && Math.abs(dest-y)>32){
      const low=Math.min(startGap,endGap),high=Math.max(startGap,endGap);
      const clear=r=>boxes.every(p=>p.y+p.h<=low||p.y>=high||r<=p.x-3||r>=p.x+p.w+3);
      const target=(x+end*2)/3;
      const rail=rails.filter(clear).sort((l,r)=>Math.abs(l-target)-Math.abs(r-target))[0];
      const r=rail+(i%3-1)*1.8;
      points.push([r,startGap],[r,endGap],[end,endGap]);
    }else points.push([end,startGap]);
    points.push([end,dest]);
    return points.map(([px,py],k)=>(k?'L':'M')+px+' '+py).join(' ');
  }

  function renderCanvasFlow(g){
    const world=document.getElementById('canvasWorld'), layer=document.getElementById('nodeLayer');
    const vp=document.getElementById('canvasViewport');
    if (!vp||!layer) return;
    const width=vp.clientWidth||window.innerWidth;
    const old=atlas;
    const prev=old?.pos.get(state.selectedId);
    atlas=mapBranches(g,width);
    if(state.flowLayout==='orbit')atlas=orbitMap(g,width,atlas);
    const next=atlas.pos.get(state.selectedId);
    // Keep the selected card's centre fixed across status-driven reordering.
    if (state.manualCanvas && prev && next && old.width===width && prev.n.id===next.n.id) {
      const dx=prev.x-next.x+(prev.w-next.w)/2, dy=prev.y-next.y;
      if(dx||dy){
        state.tx+=dx*state.scale;state.ty+=dy*state.scale;
        applyCanvasTransform(false);
      }
    }
    world.style.width=atlas.width+'px';world.style.height=atlas.height+'px';
    const fold=document.getElementById('foldDone');
    fold.textContent=atlas.hidden?'展开 '+atlas.hidden:'收起结束项';
    fold.setAttribute('aria-expanded',String(!atlas.hidden));
    fold.disabled=state.replaying||state.statusFilter==='done'||!g.nodes.some(n=>isDoneStatus(n.status));
    const existing=new Map([...layer.children].map(el=>[el.dataset.id,el]));
    let index=0;
    for(const {x,y,w,h,n,root} of atlas.pos.values()){
      const {name:model,no}=identity(n);
      const label=briefIdentity(n);
      const title=brief(n.actionTitle||n.roleTag);
      const usage=Number.isFinite(n.tokens?.total)?fmtCompact(n.tokens.total)+' tok':'—';
      const status=n.statusLabel||n.status;
      let b=existing.get(n.id);existing.delete(n.id);
      if(!b){
        b=document.createElement('button'); b.type='button'; b.dataset.id=n.id;
        b.innerHTML='<img alt=""><strong></strong><span></span><small></small><em class="num"></em>';
        layer.append(b);
      }
      if(layer.moveBefore && layer.children[index]!==b)layer.moveBefore(b,layer.children[index]||null);
      index++;
      b.className='flow-node branch is-'+n.status+(root?' trunk':'')+(state.selectedId===n.id?' is-selected':'')+
        (matchNode(n)?'':' is-dimmed')+(state.replaying&&n.order>state.replayStep?' is-future-replay':'');
      b.style.cssText=`left:${x}px;top:${y}px;width:${w}px;height:${h}px;--node-c:${mapTint(n)}`;
      const origin=old?.pos.get(n.id)||old?.pos.get(n.directParent);
      if(origin&&index<=32&&b.animate&&!state.isPanning&&!state.replaying&&state.powerAC&&effectivePower()==='ac'&&!document.hidden&&document.body.dataset.focus==='focus'&&(origin.x!==x||origin.y!==y)){
        b.getAnimations?.().filter(a=>a.id==='reposition').forEach(a=>a.cancel());
        b.dataset.moving='1';
        const anim=b.animate([{translate:(origin.x-x)+'px '+(origin.y-y)+'px',opacity:.65},{translate:'0px 0px',opacity:1}],{id:'reposition',duration:235,easing:'cubic-bezier(.22,.74,.22,1)'});
        anim.onfinish=()=>{delete b.dataset.moving};
      }
      const units=text=>Array.from(text).reduce((sum,c)=>sum+(c.charCodeAt(0)>255?1:0.59),0);
      const long=units(label)*15>w-47;
      const split=long && no && units(label)*13>w-20;
      // Keep the full role in the inspector and tree, separate it from a short model name on the map.
      const briefName=String(n.shortModel||'').trim();
      const heading=split && briefName && model.startsWith(briefName+' · ') ? briefName : split?model:label;
      b.classList.toggle('long-name',long);
      if(long)b.style.setProperty('--name-size',Math.min(15,Math.max(12,Math.floor((w-20)/units(heading))))+'px');
      b.setAttribute("aria-label",[label,n.actionTitle,status,usage].join(" · "));
      b.title=[label,n.actionTitle,status,usage].join(' · ');
      const img=b.firstElementChild;
      if(img.dataset.key!==String(n.avatarKey)){img.dataset.key=String(n.avatarKey);img.src=avatarSrc(n.avatarKey)}
      img.className=n.monoIcon?'mono-icon':'';
      const displayUsage=w<165 && usage.length>7 ? usage.replace(/ tok$/, '') : usage;
      b.lastElementChild.dataset.original=displayUsage;
      b.lastElementChild.dataset.originalTitle=usage;
      b.lastElementChild.title=usage;
      [heading,split?no.trim()+" "+title:title,status,displayUsage].forEach((v,k)=>{if(b.children[k+1].textContent!==v)b.children[k+1].textContent=v});
    }
    for(const el of existing.values())el.remove();
    if(!atlas.pos.size)layer.innerHTML='<div class="empty-state">'+(atlas.hidden?'结束项已收起':'暂无协作记录')+'</div>';
    layer.onclick=e=>{
      const b=e.target.closest('[data-id]');if(!b)return;
      e.stopPropagation();state.selectedId=b.dataset.id;
      layer.querySelectorAll('.flow-node').forEach(x=>x.classList.toggle('is-selected',x===b));
      renderInspector(state.selectedId);
    };
    renderCanvasEdges();
    const insp=document.getElementById('inspector');
    if(!insp.hidden){
      if(atlas.pos.has(state.selectedId))renderInspector(state.selectedId);
      else insp.hidden=true;
    }
    if((!state._didFitCanvas || old?.width!==width && !state.manualCanvas) && g.nodes.length && vp.clientWidth){
      if(state.flowLayout==='orbit'&&vp.clientHeight){
        state._didFitCanvas=true;
        state.scale=Math.min(1,vp.clientWidth/atlas.width,vp.clientHeight/atlas.height);
        state.tx=(vp.clientWidth-atlas.width*state.scale)/2;state.ty=(vp.clientHeight-atlas.height*state.scale)/2;
        applyCanvasTransform(false);
      }else resetReadable(false);
    }
  }
  function renderCanvasEdges(){
    const svg=document.getElementById('edgeLayer');if(!svg||!atlas)return;
    const {pos,edges,width,cols,W,gap}=atlas;
    const boxes=[...pos.values()],rails=[6,width-6];
    for(let col=1;col<cols;col++)rails.push(width/2+(col-cols/2)*(W+gap));
    svg.setAttribute('width',width);svg.setAttribute('height',atlas.height);
    const circles=(atlas.rings||[]).map(r=>`<circle class="hq-ring" cx="${atlas.cx}" cy="${atlas.cy}" r="${r.radius}"/>`).join('');
    const html=circles+edges.map((e,i)=>{
      const a=pos.get(e.from),b=pos.get(e.to),reply=e.kind==='reply';
      const c=mapTint((reply?a:b).n);
      const d=atlas.rings?orbitPath(a,b,reply):routeBetween(a,b,i,boxes,rails);
      const live=isRunningStatus((reply?a:b).n.status);
      const dim=!matchNode(a.n)||!matchNode(b.n)||(state.replaying&&Math.max(a.n.order,b.n.order)>state.replayStep);
      return `<g class="route${reply?' back':''}${live?' live':''}" data-from="${esc(e.from)}" data-to="${esc(e.to)}" opacity="${dim?.14:live?.95:.66}">
        <title>${esc(identity(a.n).label+' → '+identity(b.n).label+(reply?' · 回传':e.kind==='parent'?' · 分派':' · 交接'))}</title>
        <defs><marker id="tip${i}" markerWidth="8" markerHeight="8" refX="7" refY="4" orient="auto" markerUnits="userSpaceOnUse"><path d="M0,0 L8,4 L0,8 L2,4Z" fill="${c}"/></marker></defs>
        <path class="thread-line" d="${d}" stroke="${c}" marker-end="url(#tip${i})"/></g>`;
    }).join('');
    if(svg.__last!==html){svg.innerHTML=html;svg.__last=html;studio?.paint()}
  }

  function applyCanvasTransform(anim = false) {
    const world = document.getElementById('canvasWorld');
    if (!world) return;
    world.style.transition = anim && effectivePower()==='ac' && state.powerAC ? 'transform 220ms ease-out' : 'none';
    world.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
    document.getElementById('undoView').disabled=!state.cameraHistory.length;
    const zr = document.getElementById('zoomReadout');
    if (zr) zr.textContent = `${Math.round(state.scale * 100)}%`;
  }

  function saveCanvas(){
    state.cameraHistory=[...(state.cameraHistory||[]).slice(-9),{
      tx:state.tx,ty:state.ty,scale:state.scale,manualCanvas:state.manualCanvas,foldDone:state.foldDone
    }];
  }
  function resetReadable(remember=true){
    if(remember)saveCanvas();
    state._didFitCanvas=true;state.manualCanvas=false;
    state.tx=0;state.ty=0;state.scale=1;applyCanvasTransform(remember);
  }
  function undoCanvas(){
    const previous=state.cameraHistory?.at(-1);
    if(!previous)return;
    state.cameraHistory=state.cameraHistory.slice(0,-1);
    Object.assign(state,previous);
    renderCanvasFlow(currentGraph());applyCanvasTransform(true);
  }
  function fitCanvasToView(){
    const vp=document.getElementById('canvasViewport');
    if(!vp?.clientWidth||!atlas)return;
    saveCanvas();state.manualCanvas=true;
    state.foldDone=false;renderCanvasFlow(currentGraph());
    state.scale=Math.min(vp.clientWidth/atlas.width,vp.clientHeight/atlas.height,1);
    state.tx=(vp.clientWidth-atlas.width*state.scale)/2;
    state.ty=(vp.clientHeight-atlas.height*state.scale)/2;applyCanvasTransform(true);
  }
  function focusCanvasStage(stageId,id){
    const vp=document.getElementById('canvasViewport');
    const n=currentGraph().nodes.find(n=>id?n.id===id:n.stage===stageId);
    if(!n)return;
    saveCanvas();state.manualCanvas=true;
    if(!atlas?.pos.has(n.id)){state.foldDone=false;renderCanvasFlow(currentGraph())}
    const p=atlas?.pos.get(n.id);if(!p)return;
    state.scale=1;state.tx=vp.clientWidth/2-p.x-p.w/2;
    state.ty=vp.clientHeight/2-p.y-p.h/2;applyCanvasTransform(true);
  }
  function zoomCanvas(factor,x=cv.clientWidth/2,y=cv.clientHeight/2,remember=true){
    const scale=Math.min(2,Math.max(Math.min(.28,state.scale),state.scale*factor));
    if(scale===state.scale)return;
    if(remember)saveCanvas();
    const ratio=scale/state.scale;
    state.tx=x-(x-state.tx)*ratio;state.ty=y-(y-state.ty)*ratio;
    state.manualCanvas=true;state.scale=scale;applyCanvasTransform();
  }

  function renderInspector(id) {
    const insp = document.getElementById('inspector');
    const n = currentGraph().nodes.find((x) => x.id === id);
    if (!insp || !n) return;
    const focusId=insp.contains(document.activeElement)&&document.activeElement.id;
    const readTop=insp.hidden?0:insp.scrollTop;
    insp.hidden = false;
    insp.style.setProperty('--insp-c', nodeColor(n));
    insp.innerHTML = `
      <div class="insp-head">
        <div class="insp-identity">
          <div class="avatar-ring"><img class="${n.monoIcon ? 'mono-icon' : ''}" src="${esc(avatarSrc(n.avatarKey))}" alt=""/></div>
          <div><div class="insp-model">${esc(identity(n).label)}</div><div class="insp-meta">${esc(n.timeRange)} · ${esc(n.durationLabel)}</div></div>
        </div>
        <button type="button" class="icon-btn" id="inspCloseBtn">✕</button>
      </div>
      <div><span class="status-badge st-${n.status}">${esc(isDoneStatus(n.status) ? `${n.statusLabel} ✓` : n.statusLabel)}</span> <span class="tc-kind">${esc(roleOf(n))}</span></div>
      <h3 class="insp-title">${esc(n.actionTitle)}</h3>
      <p class="insp-summary">${esc(n.summary)}</p>
      <div class="usage-basis num" data-live-node="${esc(n.id)}" data-fallback-text=""></div>
      ${usageBoxHtml(n)}
      <ul class="detail-list">${(n.details || []).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
      <div class="artifact-chip">产物：${esc(n.artifact)}</div>
      <div class="insp-actions">
        <button type="button" class="insp-cta" id="inspJumpChat">在原版 HUD 会话中打开 ↗</button>
        <button type="button" class="insp-cta secondary" id="inspJumpTree">在时间树中定位 →</button>
      </div>
    `;
    liveNodes=document.querySelectorAll('[data-live-node]');
    scheduleMeter();
    insp.scrollTop=readTop;
    if(focusId)document.getElementById(focusId)?.focus({preventScroll:true});
    insp.querySelector('#inspCloseBtn')?.addEventListener('click', closeInspector);
    insp.querySelector('#inspJumpChat')?.addEventListener('click', () => jumpToHudChat({ sessionId: n.sessionId || '', taskId: n.taskId || '', eventId: n.eventId || '' }));
    insp.querySelector('#inspJumpTree')?.addEventListener('click', () => {
      pushPosition();
      jumpToTree(n.id);
    });
  }

  function closeInspector(){
    const b=[...document.querySelectorAll('#nodeLayer .branch')].find(x=>x.dataset.id===state.selectedId);
    document.getElementById('inspector').hidden=true;state.selectedId=null;
    b?.classList.remove('is-selected');b?.focus({preventScroll:true});
  }
  let replayEpoch = 0;
  function pauseReplay() {
    replayEpoch++;
    clearTimeout(state.replayTimer);
    state.replayTimer = null;
    state.replaying = false;
    document.getElementById('replayHud').hidden = true;
  }
  function startFlowReplay() {
    if (state.view !== 'flow') return;
    if (state.replaying) { pauseReplay(); renderFlow(); return; }
    const epoch = ++replayEpoch;
    const active = () => state.view === 'flow' && epoch === replayEpoch && state.replaying;
    const g = currentGraph();
    const ordered = [...g.nodes].sort((a, b) => a.order - b.order);
    if (!ordered.length) return;
    state.replaying = true; state.replayStep = 1;
    document.getElementById('replayHud').hidden = false;
    studio?.start();
    const tick = (hold=false) => {
      if (!active()) return;
      studio?.frame(tick,ordered.length);
      const cur = ordered[state.replayStep - 1];
      const tok = ordered.slice(0, state.replayStep).reduce((s, n) => s + (n.tokens?.total || 0), 0);
      document.getElementById('replayFill').style.width = `${(state.replayStep / ordered.length) * 100}%`;
      document.getElementById('replayTokText').textContent = `${fmtCompact(tok)} tok`;
      if (cur) document.getElementById('replayStepText').textContent = `${state.replayStep}/${ordered.length} · ${briefIdentity(cur)} · ${cur.actionTitle}`;
      renderFlow();
      if(hold)return;
      if (state.replayStep >= ordered.length) {
        state.replayTimer = setTimeout(() => {
          if (active()) { pauseReplay(); renderFlow(); }
        }, 700);
      } else {
        state.replayTimer = setTimeout(()=>{if(active()){state.replayStep++;tick()}}, 680);
      }
    };
    tick();
  }

  /* ---------------- 后台自动选模派单弹层 ---------------- */
  const DISPATCH_REPLY_TIMEOUT = 30_000;

  function dispatchTaskContext() {
    const context = window.hudGoalContext?.();
    const scope = state.scope;
    const threadId = context?.scope === scope ? context.threadId : state.data?.focusedId;
    return { scope, threadId: threadId || '' };
  }

  function sameDispatchTask(a, b) {
    return a?.scope === b.scope && a?.threadId === b.threadId;
  }

  function openDispatchDraft(context, goal, opener) {
    const key = JSON.stringify([context.scope, context.threadId, goal?.itemId ?? null, goal?.version ?? null]);
    let draft = state.dispatchDrafts.get(key);
    if (!draft) {
      draft = {
        context, goal, title: goal?.title || '', prompt: goal?.prompt || '',
        backend: 'auto', waveMode: 'fanout', revision: 0, selections: new Map(),
        mainBrief: '', reviewBrief: '', allowPayPerUse: false, meteredCandidates: [],
      };
      state.dispatchDrafts.set(key, draft);
    }
    if (state.dispatchActive === draft) return;
    if (state.dispatchActive) saveDispatchSelection();
    const bd = document.getElementById('dispatchBackdrop');
    if (!bd.contains(opener)) state.dispatchOpener = opener;
    state.dispatchActive = draft;
    mountDispatchModal(bd, draft);
    requestDispatchRouting(draft);
  }

  window.addEventListener('hud-goal-dispatch', (event) => {
    const goal = event.detail;
    if (!goal || !goal.scope || !goal.threadId || !goal.itemId || goal.version == null ||
        typeof goal.title !== 'string' || typeof goal.prompt !== 'string' ||
        !sameDispatchTask(window.hudGoalContext?.(), goal)) return;
    const { scope, threadId, itemId, version, title, prompt } = goal;
    openDispatchDraft({ scope, threadId }, { scope, threadId, itemId, version, title, prompt }, document.activeElement);
  });

  function saveDispatchSelection() {
    const bd = document.getElementById('dispatchBackdrop');
    const draft = state.dispatchActive;
    if (!draft) return;
    for (const id of ['dmTitle', 'dmPrompt', 'dmMainBrief', 'dmReviewBrief']) {
      const field = bd.querySelector('#' + id);
      draft.selections.set(id, [field.selectionStart, field.selectionEnd, field.selectionDirection]);
    }
  }

  function closeDispatchModal() {
    saveDispatchSelection();
    const opener = state.dispatchOpener;
    state.dispatchActive = null;
    state.dispatchOpener = null;
    const bd = document.getElementById('dispatchBackdrop');
    bd.hidden = true;
    bd.replaceChildren();
    const target = opener?.isConnected ? opener : document.getElementById(opener?.id || '') ||
      (state.view === 'goals' ? document.querySelector('#pane-goals [aria-pressed="true"]') : document.getElementById('openDispatchBtn')) ||
      document.querySelector('#mainSeg .seg-btn.is-active');
    target?.focus({ preventScroll: true });
  }

  function sendDispatchMessage(msg) {
    try {
      transport.send(msg);
    } catch {
      onMessage({ type: msg.type === 'getRouting' ? 'routingData' : 'dispatchResult', requestId: msg.requestId, dryRun: msg.dryRun, transportError: true });
    }
  }

  function requestDispatchRouting(draft) {
    const requestId = crypto.randomUUID();
    if (draft) {
      if (draft.routeRequest) state.dispatchRequests.delete(draft.routeRequest);
      draft.routeRequest = requestId;
      draft.routingError = false;
      state.dispatchRequests.set(requestId, { draft, kind: 'routing' });
      if (state.dispatchActive === draft) renderDispatchModal();
    } else {
      state.dispatchSettingsRequest = requestId;
    }
    sendDispatchMessage({ type: 'getRouting', taskType: 'general', requestId, ...(draft ? { allowPay: true } : {}) });
  }

  function receiveDispatchRouting(msg) {
    const request = state.dispatchRequests.get(msg.requestId);
    const routing = Array.isArray(msg.routing?.candidates) ? msg.routing : null;
    if (msg.requestId && msg.requestId === state.dispatchSettingsRequest) {
      state.dispatchSettingsRequest = null;
      updateDispatchRouteSummary(routing);
      if (state.settingsOpen) renderSettingsPopover();
      return;
    }
    if (request?.kind !== 'routing') return;
    state.dispatchRequests.delete(msg.requestId);
    const { draft } = request;
    draft.routeRequest = null;
    draft.routingError = !routing;
    const context = draft.goal ? window.hudGoalContext?.() : dispatchTaskContext();
    const hostCandidates = sameDispatchTask(context, draft.context) ? routing?.candidates : null;
    draft.meteredCandidates = (hostCandidates || []).filter(c => c.payPerUse === true && c.autoEligible === true && c.modelId);
    if (!draft.meteredCandidates.length) draft.meteredPreference = false;
    updateDispatchMeteredChoice(draft);
    applyDispatchRouting(draft, routing);
    if (state.dispatchActive === draft) {
      if (routing && !routing.candidates.some(c => c.payPerUse && c.autoEligible)) updateDispatchRouteSummary(routing);
      renderDispatchModal();
    }
  }

  function updateDispatchRouteSummary(routing) {
    if (!routing || (routing.updatedAt ?? 0) < (state.routing?.updatedAt ?? 0)) return;
    state.routing = routing;
    const chip = document.querySelector('#flowSubbar .route-chip');
    if (!chip) return;
    const { recommended, recommendedName, recommendedReason, recommendedRemaining, recommendedSpeed } = routing;
    chip.title = recommendedReason || '根据实时额度自动挑选可用非计费后端';
    const remaining = recommendedRemaining == null ? '' : ' · 余 ' + recommendedRemaining + '%';
    const speed = recommendedSpeed ? ' · ' + recommendedSpeed + ' tok/s' : '';
    chip.lastChild.textContent = recommended ? '自动主力：' + recommendedName + remaining + speed : '自动路由就绪';
  }

  function applyDispatchRouting(draft, routing) {
    if (Array.isArray(routing?.candidates) && (!draft.routing || routing.updatedAt == null || (draft.routing.updatedAt ?? 0) <= routing.updatedAt)) {
      draft.routing = routing;
    }
    if (!dispatchBackendAvailable(draft)) draft.plan = null;
  }

  function dispatchBackendAvailable(draft) {
    return draft.backend === 'auto' || dispatchCandidates(draft).some(c => c.id === draft.backend);
  }

  function dispatchCandidates(draft) {
    const included = (draft.routing?.candidates || []).filter(c => c.autoEligible && !c.payPerUse);
    return draft.allowPayPerUse ? [...draft.meteredCandidates, ...included] : included;
  }

  function changeDispatchParameter(draft, name, value) {
    if (draft[name] === value) return;
    draft[name] = value;
    draft.revision += 1;
    draft.plan = null;
    const pending = state.dispatchRequests.get(draft.pending);
    if (pending?.kind === 'preview') finishDispatchRequest(draft.pending, pending);
    if (!draft.pending) draft.message = '';
  }

  function updateDispatchMeteredChoice(draft) {
    changeDispatchParameter(draft, 'allowPayPerUse', draft.meteredCandidates.length > 0 && draft.meteredPreference === true);
  }

  function dispatchAssignments(draft) {
    return draft.waveMode === 'fanout' ? [
      { slot: 'main', brief: draft.mainBrief.trim() },
      { slot: 'review', taskType: 'review', brief: draft.reviewBrief.trim() },
    ] : [{ slot: 'main', brief: draft.prompt.trim() }];
  }

  function submitDispatch(draft, dryRun) {
    if (state.dispatchActive !== draft || draft.pending || draft.acceptedRevision === draft.revision) return;
    const context = draft.goal ? window.hudGoalContext?.() : dispatchTaskContext();
    const assignments = dispatchAssignments(draft);
    if (!sameDispatchTask(context, draft.context)) {
      draft.message = '当前任务已切换，请返回草稿所属任务后操作。';
    } else if (!draft.prompt.trim()) {
      draft.message = '请先输入任务内容。';
    } else if (assignments.some(slot => !slot.brief)) {
      draft.message = '请分别填写主路和复核题面，只填写各自需要的内容。';
    } else if (draft.allowPayPerUse && draft.routeRequest) {
      draft.message = '请等待本机宿主核对按量权限。';
    } else if (!dispatchBackendAvailable(draft)) {
      draft.message = '手选模型当前不可用，请重新选择并预检。';
    } else if (!dryRun && !draft.plan) {
      draft.message = '请先预检当前参数，确认各路模型后再派发。';
    } else {
      const plan = draft.plan;
      draft.plan = null;
      const requestId = dryRun ? crypto.randomUUID() : plan.requestId;
      const idempotencyKey = dryRun ? crypto.randomUUID() : plan.idempotencyKey;
      const request = {
        draft, requestId, kind: dryRun ? 'preview' : 'dispatch', revision: draft.revision,
        backend: draft.backend, idempotencyKey, plannedBackend: plan?.chosenBackend,
        slots: assignments.map(slot => slot.slot), allowPayPerUse: draft.allowPayPerUse,
        planId: plan?.planId,
        plannedSlots: plan?.lanes.map(({ slot, slotKey, modelId }) => ({ slot, slotKey, modelId })),
      };
      request.timer = setTimeout(() => dispatchUncertain(requestId, request), DISPATCH_REPLY_TIMEOUT);
      draft.pending = requestId;
      draft.message = dryRun ? '正在预检各路模型…' : '正在等待后台受理…';
      state.dispatchRequests.set(requestId, request);
      renderDispatchModal();
      sendDispatchMessage({
        type: 'dispatchTask', requestId, idempotencyKey,
        scope: draft.context.scope, ...(draft.context.threadId ? { threadId: draft.context.threadId } : {}),
        ...(draft.goal ? { goalItemId: draft.goal.itemId, goalVersion: draft.goal.version } : {}),
        title: draft.title.trim(), prompt: draft.prompt.trim(), backend: draft.backend, waveMode: draft.waveMode,
        taskType: 'general', assignments, allowPayPerUse: request.allowPayPerUse,
        dryRun, ...(dryRun ? {} : { planId: plan.planId }),
      });
      return;
    }
    renderDispatchModal();
  }

  function finishDispatchRequest(requestId, request) {
    clearTimeout(request.timer);
    state.dispatchRequests.delete(requestId);
    request.draft.pending = null;
  }

  function dispatchUncertain(requestId, request) {
    const { draft, kind } = request;
    clearTimeout(request.timer);
    if (kind === 'preview') {
      finishDispatchRequest(requestId, request);
      draft.message = '未收到有效预检结果，请重新预检。';
    } else {
      if (request.allowPayPerUse) {
        draft.meteredPreference = false;
        draft.allowPayPerUse = false;
      }
      draft.message = '派单状态未知，请在思维流核查原单。';
    }
    if (state.dispatchActive === draft) renderDispatchModal();
  }

  function receiveDispatchResult(msg) {
    const request = state.dispatchRequests.get(msg.requestId);
    if (!request || request.kind === 'routing') return;
    const { draft, kind, revision, backend } = request;
    const r = msg.result;
    if ((msg.dryRun ?? r?.dryRun) !== (kind === 'preview')) return;
    if (msg.transportError || msg.uncertain || r?.uncertain || typeof r?.ok !== 'boolean' ||
        (r.ok && kind === 'dispatch' && (r.dryRun || !r.run?.id || r.run.id === 'dry-run' || !r.run.chosenBackend || !r.run.status))) {
      dispatchUncertain(msg.requestId, request);
      return;
    }

    finishDispatchRequest(msg.requestId, request);
    if (revision === draft.revision) applyDispatchRouting(draft, r.routing);
    if (kind === 'preview') {
      if (revision !== draft.revision) {
        draft.message = '参数已更改，请重新预检。';
      } else if (!r.ok) {
        draft.message = '预检未通过：' + (r.error || '请检查当前选择。');
      } else if (r.deduplicated || (r.run?.id && r.run.id !== 'dry-run')) {
        draft.message = '已存在原单，请在思维流查看进度。';
      } else if (typeof r.planId !== 'string' || !r.planId || !Array.isArray(r.lanes) || r.lanes.length !== request.slots.length ||
                 !r.lanes.every((lane, i) => lane?.slot === request.slots[i] && lane.backend && lane.modelId &&
                   typeof lane.reason === 'string' && typeof lane.workBrief === 'string' && lane.workBrief.trim() &&
                   (!lane.payPerUse || request.allowPayPerUse)) ||
                 (backend !== 'auto' && r.run?.chosenBackend !== backend) || !dispatchBackendAvailable(draft)) {
        draft.message = '预检未确认所选模型与各路计划，请重新选择或预检。';
      } else {
        draft.plan = {
          planId: r.planId, lanes: r.lanes, requestId: msg.requestId,
          idempotencyKey: request.idempotencyKey, chosenBackend: r.run?.chosenBackend,
        };
        const chosen = dispatchBackendName(r.run?.chosenBackend, draft.routing);
        draft.message = chosen ? '预检主路：' + chosen + '。请核对各路模型后确认。' : '请核对各路模型后确认。';
      }
    } else {
      const run = r.run;
      const chosen = dispatchBackendName(run?.chosenBackend, r.routing || draft.routing);
      const routeChanged = r.ok && request.plannedBackend && run.chosenBackend !== request.plannedBackend;
      const outcomes = Array.isArray(run?.nodes) ? run.nodes.map(node => node?.outcome) : [];
      let status = !r.ok || run.status === 'blocked' || run.status === 'failed'
        ? 'failed' : run.status === 'done' ? 'done' : 'accepted';
      const nodes = draft.goal && status === 'done' && !routeChanged ? dispatchGoalNodes(request, run) : null;
      if ((status === 'done' && draft.goal && !nodes) ||
          (r.ok && (outcomes.includes('unknown') || outcomes.includes('late')))) status = 'unknown';
      draft.message = status === 'failed'
        ? '派单失败：' + (r.error || (chosen ? chosen + ' 执行受阻。' : '请检查当前选择。'))
        : status === 'unknown' ? '执行回执待核，请在思维流核查原单。'
        : status === 'done' ? chosen + ' 已完成。' : '已受理，后台模型：' + chosen + '。可在思维流查看进度。';
      if (routeChanged) draft.message += ' 实际后端与预检不一致，请核查原单。';
      if (status !== 'failed') draft.acceptedRevision = revision;
      if (status === 'done' && !routeChanged && revision === draft.revision) clearDispatchDraft(draft);
      if (draft.goal) {
        const plannedSlots = status === 'accepted' && !routeChanged && revision === draft.revision
          ? acceptedDispatchSlots(request, r) : null;
        publishDispatchGoalResult(request, run?.id || null, status, draft.message, status === 'done' ? nodes : null, plannedSlots);
        if (r.ok && !routeChanged && !run.superseded && !outcomes.includes('late') && !dispatchGoalIdentityDiffers(request, run) &&
            (status === 'accepted' || (status === 'unknown' && run.status === 'done'))) {
          state.dispatchGoalRuns.set(run.id, request);
          if (request.earlyGoalRun?.id === run.id) receiveDispatchGoalRuns([request.earlyGoalRun]);
          request.earlyGoalRun = null;
        }
      }
      if (request.allowPayPerUse) {
        draft.meteredPreference = false;
        draft.allowPayPerUse = false;
      }
    }
    if (state.dispatchActive === draft) renderDispatchModal();
  }

  function clearDispatchDraft(draft) {
    for (const [key, id] of [['title', 'dmTitle'], ['prompt', 'dmPrompt'],
      ['mainBrief', 'dmMainBrief'], ['reviewBrief', 'dmReviewBrief']]) {
      draft[key] = '';
      if (state.dispatchActive === draft) document.getElementById(id).value = '';
    }
    draft.selections.clear();
  }

  function dispatchGoalIdentityDiffers(request, run, requireAll = false) {
    const { scope, threadId, itemId, version } = request.draft.goal;
    return Object.entries({ requestId: request.requestId, scope, threadId, goalItemId: itemId, goalVersion: version })
      .some(([key, expected]) => run[key] == null ? requireAll : String(run[key]) !== String(expected));
  }

  function dispatchGoalNodes(request, run) {
    if (!run?.id || run.status !== 'done' || run.superseded || dispatchGoalIdentityDiffers(request, run, true) ||
        !Array.isArray(run.nodes) || !request.plannedSlots?.length) return null;
    const safeId = value => typeof value === 'string' && /^[\w.:-]{1,128}$/.test(value);
    if (!safeId(run.id)) return null;
    const nodes = [];
    for (const { slot, slotKey, modelId } of request.plannedSlots) {
      if (!safeId(slot) || !safeId(slotKey) || typeof modelId !== 'string' || !/^[\w .:/+-]{1,60}$/.test(modelId)) return null;
      const matching = run.nodes.filter(node => node?.slot === slot || node?.slotKey === slotKey);
      if (matching.length !== 1) return null;
      const [node] = matching;
      const receipt = node.receiptVerified === true ||
        (typeof node.receiptId === 'string' && /^[\w:.-]{1,160}$/.test(node.receiptId));
      if (!receipt || node.runId !== run.id || node.slot !== slot || node.slotKey !== slotKey || node.modelId !== modelId ||
          node.outcome !== 'result' || (node.status != null && node.status !== 'done') ||
          dispatchGoalIdentityDiffers(request, node)) return null;
      nodes.push({ runId: run.id, slotKey, slot, modelId, outcome: 'result' });
    }
    return nodes;
  }

  function acceptedDispatchSlots(request, result) {
    const { run, lanes, planId } = result;
    const planned = request.plannedSlots;
    const confirmed = lanes ?? run.lanes;
    if (!['running','accepted','assigned'].includes(run.status) || run.superseded ||
        dispatchGoalIdentityDiffers(request, run, true) ||
        !request.planId || (planId ?? run.planId) !== request.planId || (run.planId != null && run.planId !== request.planId) ||
        !planned?.length || !Array.isArray(confirmed) || confirmed.length !== planned.length) return null;
    const matches = planned.every(({ slot, slotKey, modelId }) =>
      /^[\w.:-]{1,128}$/.test(slot ?? '') && /^[\w.:-]{1,128}$/.test(slotKey ?? '') &&
      /^[\w .:/+-]{1,60}$/.test(modelId ?? '') &&
      confirmed.filter(lane => lane?.slot === slot && lane.slotKey === slotKey && lane.modelId === modelId).length === 1);
    return matches && new Set(planned.map(lane => lane.slotKey)).size === planned.length ? planned : null;
  }

  function publishDispatchGoalResult(request, runId, status, summary, nodes, plannedSlots) {
    const { scope, threadId, itemId, version } = request.draft.goal;
    window.dispatchEvent(new CustomEvent('hud-goal-result', {
      detail: { scope, threadId, itemId, version, requestId: request.requestId, runId,
        status, summary, ...(nodes ? { nodes } : {}), ...(plannedSlots ? { plannedSlots } : {}) },
    }));
  }

  function receiveDispatchGoalRuns(runs) {
    if (!Array.isArray(runs)) return;
    for (const run of runs) {
      let request = state.dispatchGoalRuns.get(run?.id);
      if (!request) {
        request = state.dispatchRequests.get(run?.requestId);
        if (request?.kind === 'dispatch' && request.draft.goal) {
          const nodes = dispatchGoalNodes(request, run);
          if (nodes) request.earlyGoalRun = { id: run.id, requestId: run.requestId, scope: run.scope,
            threadId: run.threadId, goalItemId: run.goalItemId, goalVersion: run.goalVersion, status: 'done',
            nodes: nodes.map(node => ({ ...node, receiptVerified: true })) };
        }
        continue;
      }
      if (dispatchGoalIdentityDiffers(request, run, true)) continue;
      const hasLate = Array.isArray(run.nodes) && run.nodes.some(node => node?.outcome === 'late');
      if (run.superseded || hasLate || run.status === 'blocked') {
        state.dispatchGoalRuns.delete(run.id);
        if (!run.superseded && !hasLate) {
          const summary = '执行回执待核，请在思维流核查原单。';
          publishDispatchGoalResult(request, run.id, 'unknown', summary);
        }
        continue;
      }
      const nodes = dispatchGoalNodes(request, run);
      if (!nodes) continue;
      state.dispatchGoalRuns.delete(run.id);
      const { draft, revision } = request;
      const summary = '已核实 ' + nodes.length + ' 路执行回稿。';
      if (draft.revision === revision) {
        draft.message = summary;
        clearDispatchDraft(draft);
        if (state.dispatchActive === draft) renderDispatchModal();
      }
      publishDispatchGoalResult(request, run.id, 'done', summary, nodes);
    }
  }

  function dispatchBackendName(id, routing) {
    return routing?.candidates?.find(candidate => candidate.id === id)?.name || id;
  }

  function mountDispatchModal(bd, draft) {
    bd.innerHTML = `
      <div class="dispatch-modal" role="dialog" aria-modal="true" aria-label="后台派单" style="max-height:calc(100vh - 32px);overflow:auto">
        <div class="pop-row">
          <div><div class="pop-title">后台派单</div></div>
          <button type="button" class="icon-btn" id="dmClose" aria-label="关闭派单">✕</button>
        </div>
        <div class="dm-hint" id="dmSource" hidden></div>
        <input type="text" id="dmTitle" aria-label="任务标题" placeholder="任务标题（可留空自动截取）" />
        <textarea id="dmPrompt" aria-label="任务正文" placeholder="描述你想交给后台模型完成的任务…"></textarea>
        <div class="dm-grid">
          <select id="dmBackend" aria-label="后台模型"></select>
          <select id="dmWave" aria-label="执行方式">
            <option value="fanout">1→2 并行扇出并汇聚</option>
            <option value="single">单路直达执行</option>
          </select>
        </div>
        <div class="dm-hint">
          <label><input type="checkbox" id="dmMetered" aria-describedby="dmMeteredHint" /> 允许使用可能按量计费的通道</label>
          <div id="dmMeteredHint"></div>
        </div>
        <fieldset id="dmAssignments" class="dm-grid" style="margin:0;min-width:0">
          <legend>分槽题面</legend>
          <label>主路<textarea id="dmMainBrief" placeholder="只填写主路需要的公开内容" style="min-height:48px"></textarea></label>
          <label>复核<textarea id="dmReviewBrief" placeholder="只填写复核需要的公开内容" style="min-height:48px"></textarea></label>
        </fieldset>
        <ul class="dm-hint" id="dmLanes" hidden></ul>
        <div class="dm-hint" id="dmRoute" hidden></div>
        <div class="dm-hint" id="dmHint" role="status"></div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:2px">
          <button type="button" class="mini-ghost-btn" id="dmDryRun">仅预检选模</button>
          <button type="button" class="primary-pill-btn" id="dmSubmit">确认派发</button>
        </div>
      </div>
    `;
    const field = id => bd.querySelector('#' + id);
    const source = field('dmSource');
    source.hidden = !draft.goal;
    if (draft.goal) source.textContent = '来源：主题页目标 · ' + (draft.goal.title || draft.goal.itemId);
    const bind = (id, key, type) => {
      const input = field(id);
      input.value = draft[key];
      input.addEventListener(type, () => {
        changeDispatchParameter(draft, key, input.value);
        renderDispatchModal();
      });
    };
    bind('dmTitle', 'title', 'input');
    bind('dmPrompt', 'prompt', 'input');
    bind('dmBackend', 'backend', 'change');
    bind('dmWave', 'waveMode', 'change');
    bind('dmMainBrief', 'mainBrief', 'input');
    bind('dmReviewBrief', 'reviewBrief', 'input');
    field('dmMetered').addEventListener('change', event => {
      if (!draft.routeRequest && draft.meteredCandidates.length && state.dispatchRequests.get(draft.pending)?.kind !== 'dispatch') {
        draft.meteredPreference = event.target.checked;
        updateDispatchMeteredChoice(draft);
      }
      renderDispatchModal();
    });
    field('dmClose').onclick = closeDispatchModal;
    field('dmDryRun').onclick = () => submitDispatch(draft, true);
    field('dmSubmit').onclick = () => submitDispatch(draft, false);
    bd.onclick = event => { if (event.target === bd) closeDispatchModal(); };
    let composing = false;
    const dialog = bd.firstElementChild;
    dialog.addEventListener('focusin', event => {
      if (event.target.matches('input, textarea, select')) draft.focusId = event.target.id;
    });
    dialog.addEventListener('compositionstart', () => { composing = true; });
    dialog.addEventListener('compositionend', () => { composing = false; });
    dialog.addEventListener('keydown', event => {
      if (composing || event.isComposing || event.keyCode === 229 || event.defaultPrevented) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeDispatchModal();
      } else if (event.key === 'Tab') {
        const first = field('dmClose');
        const last = field('dmSubmit');
        if (event.shiftKey ? event.target === first : event.target === last) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        }
      }
    });
    bd.hidden = false;
    renderDispatchModal();
    (field(draft.focusId) || field('dmTitle')).focus({ preventScroll: true });
    for (const [id, selection] of draft.selections) field(id).setSelectionRange(...selection);
  }

  function renderDispatchModal() {
    const draft = state.dispatchActive;
    if (!draft) return;
    const field = id => document.getElementById(id);
    const backend = field('dmBackend');
    const routing = draft.routing;
    const candidates = dispatchCandidates(draft);
    const recommended = candidates.find(c => c.id === routing?.recommended) || candidates[0];
    const unavailable = !dispatchBackendAvailable(draft);
    const options = [
      ['auto', recommended ? '自动优选 · ' + recommended.name + (recommended.payPerUse ? ' · 可能按量计费' : '') : '自动优选'],
      ...candidates.map(candidate => [candidate.id, candidate.name + (candidate.payPerUse ? ' · 可能按量计费' : '') +
        (candidate.reason ? ' · ' + candidate.reason : '')]),
    ];
    if (unavailable) options.push([draft.backend, dispatchBackendName(draft.backend, routing) + ' · 当前不可用']);
    if (backend.dataset.options !== JSON.stringify(options)) {
      backend.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
      backend.dataset.options = JSON.stringify(options);
    }
    if (backend.value !== draft.backend) backend.value = draft.backend;
    const metered = field('dmMetered');
    metered.checked = draft.allowPayPerUse && !draft.routeRequest;
    metered.setAttribute('aria-disabled', String(Boolean(draft.routeRequest || !draft.meteredCandidates.length ||
      state.dispatchRequests.get(draft.pending)?.kind === 'dispatch')));
    field('dmMeteredHint').textContent = draft.routeRequest ? '正在核对本机宿主的按量权限。' :
      draft.meteredCandidates.length ? '派发时仍需本机宿主确认具体型号和本次计费授权。' : '本机宿主未确认可用的按量通道。';
    field('dmAssignments').hidden = draft.waveMode !== 'fanout';

    const lanes = field('dmLanes');
    if (lanes.plan !== draft.plan) {
      lanes.plan = draft.plan;
      lanes.replaceChildren(...(draft.plan?.lanes || []).map(lane => {
        const row = document.createElement('li');
        const title = document.createElement('span');
        title.textContent = lane.slot + ' · ' + (window.__HUD_SLOT_LABEL__?.(lane.slotKey,lane.modelId) || ((lane.modelName || dispatchBackendName(lane.backend, routing)) + ' / ' + lane.modelId)) +
          (lane.payPerUse ? ' · 可能按量计费' : '') + (lane.reason ? ' · ' + lane.reason : '');
        const details = document.createElement('details');
        const summary = document.createElement('summary');
        summary.textContent = '查看本槽将收到的题面';
        const brief = document.createElement('pre');
        brief.style.whiteSpace = 'pre-wrap';
        brief.style.overflowWrap = 'anywhere';
        brief.textContent = lane.workBrief;
        details.append(summary, brief);
        row.append(title, details);
        return row;
      }));
      lanes.hidden = !draft.plan;
    }

    const route = field('dmRoute');
    route.hidden = !unavailable;
    route.textContent = unavailable ? '手选模型当前不可用，请重新选择并预检。' : '';
    const hint = draft.message || (draft.routingError ? '未取得模型列表，可尝试预检。' :
      recommended ? '当前推荐：' + recommended.name : draft.routeRequest ? '正在查询可用后台模型…' : '请选择模型并预检。');
    if (field('dmHint').textContent !== hint) field('dmHint').textContent = hint;
    const cannotRequest = Boolean(draft.pending || unavailable || (draft.allowPayPerUse && draft.routeRequest) ||
      draft.acceptedRevision === draft.revision);
    field('dmDryRun').setAttribute('aria-disabled', String(cannotRequest));
    const confirm = field('dmSubmit');
    confirm.textContent = draft.plan?.lanes.some(lane => lane.payPerUse) ? '确认派发（可能按量计费）' : '确认派发';
    confirm.setAttribute('aria-disabled', String(cannotRequest || !draft.plan));
  }

  /* ---------------- 模块 3：完成态差异着色 + 竖脊流光时间树 ---------------- */
  function jumpToTree(id, mode = 'all') {
    state.treeSearch = '';
    state.treeMode = mode;
    state.revealTreeId=id;
    state.expandedTreeIds.add(id);
    state.selectedId = id;
    setView('tree');
    state.revealTreeId=null;
    const epoch = navigationEpoch;
    requestAnimationFrame(() => {
      if (epoch !== navigationEpoch) return;
      const row = [...document.querySelectorAll('#treeInner [data-tid]')].find(el => el.dataset.tid === id);
      row?.firstElementChild?.scrollIntoView?.({ block:'center' });
      row?.focus({preventScroll:true});
    });
  }
  function brief(value,limit=30) {
    const clean=String(value||'').replace(/https?:\/\/\S+|(?:\.\.\/|\/Users\/)\S+/g,'文件')
      .replace(/^[#>*\s-]+|\*\*|^请(?:你|帮我)?/g,'').replace(/\s+/g,' ').trim();
    if(/^\[Context:|^<reminder>|^\[The \d+ earliest|^Conversation emotion system/i.test(clean))return '处理对话任务';
    if(/^(?:[a-zA-Z_]+=|\/bin\/|bash |cd |python3 |node |bun |<|\{)/.test(clean)){
      if(/test|check|playwright/i.test(clean))return '检查实现与运行结果';
      if(/patch|write|edit/i.test(clean))return '修改项目文件';
      if(/build/i.test(clean))return '构建项目';
      return '执行项目工具';
    }
    const phrase=clean.split(/[。！？；\n]/).map(x=>x.trim()).find(x=>x.length>=4)||clean||'查看任务记录';
    const parts=Array.from(phrase);
    return parts.length>limit?parts.slice(0,limit-1).join('')+'…':phrase;
  }

  const archive={sessions:[],rows:new Map(),activity:new Map(),next:null,started:false,busy:false,error:false};
  const treeFold=new Map(),searchFold=new Map(), limits=new Map();
  function moreHistory(){
    if(archive.busy || (archive.started&&!archive.next&&!archive.error))return;
    archive.busy=true;archive.error=false;
    transport.send({type:'tree-history',cursor:archive.next});
  }
  function acceptHistory(msg){
    archive.busy=false;
    if(msg.error){archive.error=true}
    else{
      if(msg.data.sessions?.length)archive.sessions=[...new Map([...archive.sessions,...msg.data.sessions].map(e=>[e.id,e])).values()];
      for(const e of msg.data.exchanges||[])if(!archive.rows.has(e.id))archive.rows.set(e.id,e);
      for(const e of msg.data.activity||[])if(!archive.activity.has(e.id))archive.activity.set(e.id,e);
      archive.started=true;archive.next=msg.data.next;
    }
    if(state.view==='tree'){
      paintActive();
      const epoch=navigationEpoch;
      if(!archive.error&&state.treeSearch.trim()&&archive.next)setTimeout(()=>{
        if(epoch===navigationEpoch&&state.view==='tree'&&state.treeSearch.trim())moreHistory();
      },50);
    }
  }
  function stamp(ms){
    return ms?new Date(ms).toLocaleString('zh-CN',{hour12:false}):'时间未知';
  }
  // TREE-519. A separate, acyclic projection. Never change the graph or infer
  // a reporting relationship from a timestamp, color, status or model name.
  function projectTime(items,g,q,pass){
    const nodes=new Map(g.nodes.map(n=>[n.id,n])), tasks=new Map(), members=new Map();
    const sources=new Map(), titles=new Map(), aliases=new Map();
    const unique=(m,k,v)=>{if(k)m.set(k,m.has(k)&&m.get(k)!==v?null:v)};
    for(const t of state.data?.tasks||[]){
      titles.set(t.id,t.title);
      for(const id of t.sources||[])unique(sources,id,t.id);
    }
    for(const n of g.nodes){
      unique(aliases,n.id,n.id);unique(aliases,n.sessionId,n.id);
    }
    const resolve=id=>nodes.has(id)?id:aliases.get(id);
    const incoming=new Map(), up=new Map(),down=new Map();
    const add=(m,k,v)=>{if(!m.has(k))m.set(k,new Set());m.get(k).add(v)};
    const link=(a,b)=>{if(a&&b&&a!==b){add(up,b,a);add(down,a,b)}};
    const raw=new Map();
    for(const e of g.edges||[]){
      if(!['parent','reply','exchange','supersedes'].includes(e.kind))continue;
      const a=resolve(e.from),b=resolve(e.to);
      if(!a||!b||a===b)continue;
      link(a,b);
      if(!raw.has(b))raw.set(b,new Map());
      const edges=raw.get(b);
      if(!edges.has(a)||e.kind==='parent')edges.set(a,e.kind);
      if(e.kind==='parent'||e.kind==='reply')add(incoming,b,a);
    }
    const rank=it=>it.stateGroup==='running'?0:it.stateGroup==='attention'?1:2;
    function branch(id,title,kind,it){
      return {id,title,kind,it,children:[],rank:it?rank(it):2,ts:it?.tsMs||0,parents:[],count:it?1:0};
    }
    const explicit=n=>n?.taskId||sources.get(n?.id)||sources.get(n?.sessionId);
    function owner(id){
      const seen=new Set();
      while(id&&!seen.has(id)){
        seen.add(id);
        const t=explicit(nodes.get(id));if(t)return t;
        const p=incoming.get(id);
        if(p?.size!==1)break;
        id=[...p][0];
      }
      return null;
    }
    const hit=new Set(), visible=new Set();
    for(const it of items){
      const n=it.node,e=it.ex,ev=it.event;
      const sid=n?.id||ev?.session||(ev?'alma:'+ev.threadId:e?.from?.sessionId);
      const id=resolve(sid), tid=n?.taskId||e?.taskId||ev?.taskId||owner(id)||sources.get(sid)||
        (state.scope!=='live'&&g.scope===state.scope&&id?state.scope:null);
      const key=JSON.stringify([state.scope,tid||null]);
      const name=titles.get(tid)||tid||'未归组记录';
      if(!tasks.has(key))tasks.set(key,branch('task/'+key,name,'task'));
      const t=tasks.get(key);
      t.known=!!tid;t.ref=tid;
      const x=branch(it.id,n?identity(n).label:ev?.title||e?.summary,n?'member':'record',it);
      x.owner=t;x.sid=id;
      if(n){members.set(id,x);x.parents=[...(raw.get(id)||[])];}
      else{
        if(e){x.sid=resolve(e.from.sessionId);x.target=resolve(e.to.sessionId);
          if(e.replyTo&&archive.rows.has(e.replyTo))link('ex:'+e.replyTo,x.id);
          if(state.selectedId===x.id){link(x.sid,x.id);link(x.id,x.target)}
          else{if(x.sid===state.selectedId)link(x.sid,x.id);if(x.target===state.selectedId)link(x.id,x.target)}
        }else link(id,x.id);
      }
      t.children.push(x);
      if(pass.has(x.id)&&(!q||[it.searchHay,name,tid,x.title,n&&roleOf(n),n?.artifact,e&&identity(e.to).label,stamp(it.tsMs)].join(' ').toLowerCase().includes(q)))hit.add(x.id);
    }
    // A single structural parent owns a join. Other proven edges remain jump targets.
    for(const t of tasks.values()){
      const roots=[];
      for(const x of t.children){
        const candidates=x.kind==='member'?[...(incoming.get(x.id)||[])]:[x.sid];
        const choices=candidates.map(id=>members.get(id)).filter(p=>p&&p.owner===t)
          .sort((a,b)=>b.ts-a.ts||a.id.localeCompare(b.id));
        const p=choices.find(p=>{for(let a=p;a;a=a.parent)if(a===x)return false;return true});
        if(p){p.children.push(x);x.parent=p;x.edge=raw.get(x.id)?.get(p.id)}
        else roots.push(x);
      }
      t.children=roots;
    }
    const order=(a,b)=>a.rank-b.rank||b.ts-a.ts||a.id.localeCompare(b.id);
    function prune(x){
      x.children=x.children.filter(prune).sort(order);
      if(!hit.has(x.id)&&!x.children.length)return false;
      for(const y of x.children){
        x.rank=Math.min(y.rank,x.rank);x.ts=Math.max(x.ts,y.ts);x.count+=y.count;
      }
      visible.add(x.id);return true;
    }
    const groups=[...tasks.values()].filter(prune).sort(order);
    function reach(m){
      const result=new Set(),stack=[state.selectedId];
      while(stack.length){
        const id=stack.pop();if(result.has(id))continue;
        result.add(id);for(const y of m.get(id)||[])stack.push(y);
      }
      return result;
    }
    const ancestors=reach(up), descendants=reach(down);
    // Reciprocal exchanges must not turn every sibling into an ancestor.
    return {groups,nodes,up:ancestors,down:descendants,hit,visible};
  }

  const timeKey=(scope,id)=>JSON.stringify([scope,id]);
  const timeColor=id=>{
    let h=0;for(const ch of id)h=(h*31+ch.codePointAt(0))>>>0;
    return ['#277869','#ae552e','#436c9b','#947028','#397386'][h%5];
  };
  const treeIcons={
    fold:'M7 4l5 5-5 5', search:'M13 8a5 5 0 1 1-10 0 5 5 0 1 1 10 0M12 12l4 4',
    flow:'M3 6h4v6H3zM11 2h4v4h-4zM11 12h4v4h-4zM7 9h2V4h2M9 9v5h2',
    rise:'M4 14L14 4M5 4h9v9', return:'M6 4L2 8l4 4M2 8h9a4 4 0 0 1 4 4v2',
    task:'M3 4a1 1 0 1 0 2 0 1 1 0 1 0-2 0M4 5v7q0 2 2 2h3M4 6q0 2 2 2h3M10 8h5m-5 6h5'
  };
  const ti=k=>'<svg aria-hidden="true" viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="'+treeIcons[k]+'"/></svg>';
  const timeAnimations=new Map();
  let timeWatch,timePending=false;
  function timePower(){
    const active=state.view==='tree'&&document.body.dataset.focus==='focus'&&!document.hidden&&effectivePower()==='ac';
    document.getElementById('treeInner')?.classList.toggle('tt-on',active);
    if(!active)for(const a of [...timeAnimations.values()])a.finish();
    return active;
  }
  function focusChanged(e){
    const active=!document.hidden && e?.type!=='blur' && (e?.type==='focus'||document.hasFocus());
    document.body.dataset.focus=active?'focus':'blur';
    timePower();
    studio?.refresh();
    for(const svg of document.querySelectorAll('#vflowEdgeLayer, #canvasWorld svg')){
      if(active&&effectivePower()==='ac'&&state.view==='flow')svg.unpauseAnimations?.();else svg.pauseAnimations?.();
    }
  }
  window.addEventListener('focus',focusChanged);
  window.addEventListener('blur',focusChanged);
  document.addEventListener('visibilitychange',focusChanged);
  focusChanged();
  function timeTransition(el,open){
    const old=timeAnimations.get(el);
    if(old){old.reverse();return}
    if(!timePower()||!el.animate)return;
    const container=el.closest('#treeScroll').getBoundingClientRect();
    const bounds=el.getBoundingClientRect();
    if(bounds.top>=container.bottom||bounds.bottom<=container.top){if(!open)renderTree();return}
    el.style.overflow='clip';const anim=el.animate([{height:'0px',opacity:0},{height:el.scrollHeight+'px',opacity:1}],
      {duration:220,easing:'cubic-bezier(.28,.7,.22,1)',direction:open?'normal':'reverse'});
    timeAnimations.set(el,anim);
    anim.oncancel=()=>{el.style.overflow='';timeAnimations.delete(el)};
    anim.onfinish=()=>{el.style.overflow='';timeAnimations.delete(el);if(el.isConnected&&state.view==='tree'&&!timeAnimations.size)renderTree()};
  }
  // Reuse rows by ID and leave unchanged text nodes, selections and editors alone.
  function timePatch(dst,src){
    if(dst.isEqualNode(src))return;
    if(dst.nodeType===3){dst.data=src.data;return}
    for(const a of [...dst.attributes])if(a.name!=='data-seen'&&!src.hasAttribute(a.name))dst.removeAttribute(a.name);
    for(const a of src.attributes)if(dst.getAttribute(a.name)!==a.value)dst.setAttribute(a.name,a.value);
    const keyed=new Map([...dst.children].filter(e=>e.dataset.key).map(e=>[e.dataset.key,e]));
    let cur=dst.firstChild;
    for(const want of [...src.childNodes]){
      const key=want.dataset?.key;
      let got=key?keyed.get(key):cur;
      if(!got||got.nodeName!==want.nodeName||got.dataset?.key!==key){
        dst.insertBefore(want,cur);continue;
      }
      if(got!==cur)(dst.moveBefore||dst.insertBefore).call(dst,got,cur);
      timePatch(got,want);cur=got.nextSibling;
    }
    while(cur){const next=cur.nextSibling;cur.remove();cur=next}
  }
  function timeDetail(it,model){
    if(it.ex){const e=it.ex,kindLabel=e.replyTo?'回信':'发信';return `<div class="tree-source">${esc(kindLabel)} · ${stamp(it.tsMs)} · ${esc(e.from.client)} / ${esc(e.from.sessionId)} → ${esc(e.to.client)} / ${esc(e.to.sessionId)}</div><div class="ev-timeline">
                        <span class="ev-chip">原生状态 ${esc(e.state)}</span>
                        ${e.chain?`<span class="ev-chip">消息链 ${esc(e.chain)} · 第 ${esc(e.count??'—')} 条</span>`:''}
                        ${e.answered!=null?`<span class="ev-chip">answered=${e.answered?'true':'false'} · ${e.replyVerified?'已核对反向回信':e.answered?'已处理，未记录反向回信':'未标记处理'}</span>`:''}
                        ${e.waitsForUser?'<span class="ev-chip">等待用户决定</span>':''}
                        ${e.pickUp?'<span class="ev-chip">原生取件</span>':''}
                        ${e.nativeReason?`<span class="ev-chip">${esc(e.nativeReason)}</span>`:''}
                        ${(e.events || []).map((ev) => `<span class="ev-chip">${stamp(ev.atMs)} · ${esc(ev.state)}${ev.reason ? ' · ' + esc(ev.reason) : ''}</span>`).join('')}
                        ${e.repliedBy?`<span class="ev-chip">${e.replyVerified?'回信':'待核关联'} ${esc(e.repliedBy)}</span>`:''}
                        ${e.replyTo ? `<span class="ev-chip">回复: ${esc(e.replyTo)}</span>` : ''}
                        ${e.taskId ? `<span class="ev-chip">${esc(e.taskId)}</span>` : ''}
                      </div>
                      ${exchangeRail(e)}<div class="ex-full-text">${esc(e.fullText)}</div>
                      <div class="detail-foot">
                        <span class="artifact-chip">${esc(e.id)}</span>
                        <div style="display:flex;gap:5px">
                          <button type="button" class="jump-link-btn" data-jump-chat-ex="${esc(e.id)}">在 HUD 会话打开 ↗</button>
                        </div>
                      </div>
  `}
    if(it.node){const n=it.node;return `<div class="tree-source">${esc(n.host)} · ${stamp(it.tsMs)}</div><div class="ex-full-text">${esc(n.actionTitle)} · ${esc(n.summary)}</div>
                    ${usageBoxHtml(n)}
                    <ul class="detail-list">${(n.details || []).map((d) => `<li>${esc(d)}</li>`).join('')}</ul>
                    <div class="detail-foot">
                      <span class="artifact-chip">${esc(n.artifact)}</span>
                      <div style="display:flex;gap:5px">
                        <button type="button" class="jump-link-btn" data-jump-flow="${esc(n.id)}">思维流定位 ↗</button>
                        <button type="button" class="jump-link-btn" data-jump-chat-n="${esc(n.id)}">原对话 ↗</button>
                      </div>
                    </div>
`}
    const e=it.event;
    return `${stamp(e.at)} · ${esc(e.title)}${e.duration!=null?' · '+esc(e.duration)+' ms':''}${e.total!=null?' · '+fmtNum(e.total)+' tok':''}
              ${e.session?`<br>来源 · ${esc(e.source)} · ${esc(e.session)}<br>${e.usage?'输入 '+fmtNum(e.usage.input||0)+' · 输出 '+fmtNum(e.usage.output||0)+' · 缓存 '+fmtNum(e.usage.read||0):'无用量明细'}<button class="jump-link-btn" data-index="${esc(e.session)}">原会话 ↗</button>`:!model.nodes.has('alma:'+e.threadId)?'':`<button class="jump-link-btn" data-jump-flow="${esc('alma:'+e.threadId)}">思维流定位 ↗</button>` }`;
  }
  function renderTree(live=false) {
    if(state.data&&!archive.started&&!archive.error)moreHistory();
    const host = document.getElementById('treeInner');
    if (!host) return;
    if(!live)for(const anim of [...timeAnimations.values()])anim.cancel();
    if(live && (timeAnimations.size || document.hidden || host.querySelector('#treeSearchBox')?.composing ||
      (host.contains(document.getSelection()?.anchorNode)&&!document.getSelection().isCollapsed))){
      timePending=true;return;
    }
    timePending=false;
    const g = currentGraph();
    const task=state.data?.tasks?.find(t=>t.id===state.scope);
    const ids=new Set([...(task?.sources||[]),...g.nodes.map(n=>n.sessionId||n.id)]);
    for(const e of state.data?.exchanges||[])archive.rows.set(e.id,e);
    for(const e of state.data?.activity||[])archive.activity.set(e.id,e);
    const exs = [...archive.rows.values()].filter(e=>state.scope==='live'||e.taskId===state.scope||
        (e.parentThread && task?.sources?.includes('alma:'+e.parentThread))||
        (!e.taskId && (ids.has(e.from.sessionId)||ids.has(e.to.sessionId))));
    const q = state.treeSearch.trim().toLowerCase();

    const unified = [];
    // Include records outside the live graph in searches and the history view.
    if(q||state.treeMode==='history'||state.revealTreeId?.startsWith('index:')){
      const current=new Set(g.nodes.map(n=>n.id));
      for(const e of archive.sessions){
        if((current.has(e.id)&&state.treeMode!=='history')||state.scope!=='live'&&!ids.has(e.id)&&e.taskId!==state.scope)continue;
        const event={id:'index:'+e.id,threadId:e.id,title:e.title,at:e.ts,model:e.model||e.source,
          total:e.total,source:e.source,session:e.id,taskId:e.taskId,usage:e.usage};
        unified.push({kind:'event',id:event.id,event,tsMs:e.ts,stateGroup:'record',color:'var(--accent)',
          searchHay:[e.id,e.title,e.model,e.source,e.taskId].join(' ').toLowerCase()});
      }
    }
    for (const ex of exs) {
      const stCls=phaseOf(ex)[0];
      unified.push({
        kind: 'exchange', id: `ex:${ex.id}`, tsMs: ex.sentAtMs || 0, time: ex.timeLabel,
        stateGroup: stCls,
        color: isDark() ? ex.from.darkColor : ex.from.lightColor,
        searchHay: `${ex.id} ${ex.replyTo||""} ${ex.chain||""} ${ex.state} ${ex.stateLabel} ${ex.from.modelName} ${ex.to.modelName} ${ex.summary} ${ex.fullText} ${ex.taskId || ''}`.toLowerCase(),
        ex,
      });
    }
    for (const n of g.nodes) {
      const stCls = isDoneStatus(n.status) ? 'done' : n.status==='running' ? 'running' : 'attention';
      unified.push({
        kind: 'node', id: n.id, tsMs: n.tsMs || 0, time: (n.time||'').slice(0, 5),
        stateGroup: stCls,
        color: nodeColor(n),
        searchHay: `${n.modelName} ${n.actionTitle} ${n.summary} ${(n.details || []).join(' ')}`.toLowerCase(),
        node: n,
      });
    }
    for(const event of archive.activity.values()){
      const sid='alma:'+event.threadId;
      if(state.scope!=='live' && !ids.has(sid))continue;
      const n=g.nodes.find(x=>x.id===sid);
      unified.push({kind:'event',id:event.id,tsMs:event.at,stateGroup:event.failed?'attention':'record',
        color:n?nodeColor(n):'var(--accent)',event,searchHay:(event.model+' '+event.title).toLowerCase()});
    }
    unified.sort((a, b) => (b.tsMs || 0) - (a.tsMs || 0));

    const doneTotal = unified.filter((it) => it.stateGroup === 'done').length;
    const runTotal = unified.filter((it) => it.stateGroup === 'running').length;
    const exTotal = unified.filter((it) => it.kind === 'exchange').length;

    const filtered = unified.filter((it) => {
      if(state.treeMode==='history'&&!it.event?.session)return false;
      if (state.treeMode === 'exchange' && it.kind !== 'exchange') return false;
      if (state.treeMode === 'done' && it.stateGroup !== 'done') return false;
      if (state.treeMode === 'running' && it.stateGroup !== 'running') return false;
      if (state.treeMode==='attention'&&it.stateGroup!=='attention')return false;
      return true;
    });

    const model=projectTime(unified,g,q,new Set(filtered.map(x=>x.id)));
    const scope=state.scope,mode=state.treeMode,scroll=host.parentElement;
    const folds=q?searchFold:treeFold, reveal=state.revealTreeId;
    const byId=new Map(), force=new Set();
    const index=(x,p)=>{
      byId.set(x.id,x);
      if(p)x.navParent=p;
      if(reveal===x.id)for(let a=x;a;a=a.navParent)force.add(a.id);
      x.children.forEach(y=>index(y,x));
    };
    model.groups.forEach(t=>index(t,null));
    // Keep a changed status from hiding the selected item during an incremental update.
    if(live){
      for(const el of [host.querySelector('.tt-row.chosen'),document.activeElement?.closest?.('.tt-row')]){
        for(let p=byId.get(el?.dataset.tid);p?.navParent;p=p.navParent)force.add(p.id);
      }
    }
    const key=x=>timeKey(scope,[mode,x.id]);
    // Reveal both upstream paths even if the secondary branch was already finished.
    if(state.selectedId&&byId.has(state.selectedId)){
      for(const id of model.up)for(let p=byId.get(id)?.navParent;p;p=p.navParent)p.route=true;
    }
    const doneKey=x=>'past/'+key(x);
    const expanded=x=>folds.get(key(x))??(x.route||(x.rank<2&&(x.kind==='task'||x.children.some(y=>y.rank<2)))||!!q||mode!=='all');
    const path=state.selectedId && byId.get(state.selectedId);
    const statusText=(x)=>{
      const i=x.it;
      if(!i)return '';
      const label=i.ex?phaseOf(i.ex)[1]:i.node?.statusLabel||(i.event?.failed?'失败':'记录');
      return '<span class="tt-state '+i.stateGroup+'">'+
        ({running:'◉ ',attention:'△ ',done:'✓ ',record:''}[i.stateGroup])+esc(label)+'</span>';
    };
    const img=n=>'<img width="24" height="24" alt="" class="'+(n.monoIcon?'mono-icon':'')+'" src="'+esc(avatarSrc(n.avatarKey))+'">';
    const name=n=>esc(identity(n).label);
    const join=(x)=>{
      if(!x.parents.length)return '';
      const multi=x.parents.length>1;
      const refs=x.parents.filter(([p])=>multi||x.parent?.id!==p);
      return refs.length?'<div class="tt-links">'+(multi?'汇合 · ':'')+refs.map(([id,kind])=>{
        const n=model.nodes.get(id);
        return '<button data-jump-flow="'+esc(id)+'" title="在全景图定位 '+name(n)+'">'+
          ({parent:'来自',reply:'回复',exchange:'互发自',supersedes:'更新关联'}[kind])+' '+name(n)+'</button>';
      }).join('')+'</div>':'';
    };
    function draw(x,depth,pos,size,last,connected=true){
      const i=x.it,n=i?.node,e=i?.ex,ev=i?.event;
      const id=esc(x.id), root=!i, kids=x.children, has=kids.length>0;
      if(reveal&&force.has(x.id)){
        folds.set(key(x),true);folds.set(doneKey(x),true);
      }else if(live&&kids.some(y=>force.has(y.id))&&folds.get(key(x))!==false){
        folds.set(key(x),true);
        if(kids.some(y=>y.rank===2&&force.has(y.id))&&folds.get(doneKey(x))!==false)folds.set(doneKey(x),true);
      }
      const open=has&&expanded(x), detail=!root&&state.expandedTreeIds.has(x.id);
      const selected=x.id===state.selectedId;
      const active=selected?' chosen':!path?'':model.up.has(x.id)?' before':model.down.has(x.id)?' after':'';
      const label=root?x.title:n?identity(n).label:e?identity(e.from).label+' → '+identity(e.to).label:ev.model||'进度记录';
      const when=i?.tsMs?new Date(i.tsMs).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false}):'—';
      const attrs='data-tid="'+id+'" role="treeitem" aria-level="'+depth+'" aria-posinset="'+pos+'" aria-setsize="'+size+'" aria-selected="'+selected+'" aria-label="'+esc([label,n?.actionTitle||e?.summary||ev?.title,n?.statusLabel||e?.stateLabel,root?'':stamp(i.tsMs)].filter(Boolean).join('，'))+'"';
      const fold=has?'<button tabindex="-1" aria-label="'+(open?'收起':'展开')+'分支" class="tt-fold" data-fold="'+id+'" aria-expanded="'+open+'">'+ti('fold')+'</button>':'<i class="tt-stop"></i>';
      const summary=n?(x.parent?'':roleOf(n)):e?(e.replyTo?'回传':'派发'):ev?.source||'进度';
      const title=n?.actionTitle||e?.summary||ev?.title||'';
      const display=e?'<span>'+name(e.from)+'</span> → <span>'+name(e.to)+'</span>':esc(label);
      const needs=kids.filter(c=>c.rank===1).length, busy=kids.filter(c=>c.rank===0).length;
      const badges=has&&!open?'<span class="studio-group'+(needs?' warn':'')+'">'+kids.length+' 路'+(busy?' · '+busy+' 活跃':'')+(needs?' · '+needs+' 待看':'')+'</span>':'';
      const line=root?'<b>'+esc(x.title)+'</b><small>'+x.count+' 项</small>'+badges:
        (n?img(n):e?img(e.from):'')+'<b>'+display.replace(/ #(?=\d+)/g,'&nbsp;#')+'</b>'+statusText(x)+badges;
      const metrics=n? (Number.isFinite(n.tokens?.total)?fmtNum(n.tokens.total)+' tok':'— tok')+
        (Number.isFinite(n.speed?.value)?'　'+(n.speed.live?'':'均 ')+esc(n.speed.value)+' tok/s':''):'';
      const parentName=x.parent?.it?.node&&identity(x.parent.it.node).label;
      const parentTag=parentName?.match(/#\d+$/)?.[0]||parentName;
      const hint=!root&&!x.parent&&!x.owner?.known?'关系待核':
        n&&parentTag?(x.parents.length>1?'汇合 '+x.parents.length+' 路':(x.edge==='reply'?'回复 ':'派自 ')+parentTag):'';
      const isReturn=e?.replyTo||x.edge==='reply';
      const loc=q&&i&&model.hit.has(x.id)?'<button class="tt-locate" data-locate="'+id+'">返回原位置 ↗</button>':'';
      const sub=root?'':'<div class="tt-desc">'+esc(title)+'</div><div class="tt-info">'+
        '<time title="'+esc(stamp(i.tsMs))+'">'+when+'</time>'+
        (summary?'<span>'+esc(summary)+'</span>':'')+(metrics?'<span title="节点记录，顶部显示当前聊天累计">'+(x.parent?'':'节点 ')+metrics+'</span>':'')+
        (hint?'<span>'+esc(hint)+'</span>':'')+(depth>3&&n?'<span>第 '+depth+' 层</span>':'')+'</div>';
      // The elbow signals hierarchy. The text and arrow identify the real endpoints.
      const arrow=connected&&!root?'<svg class="tt-arm" aria-hidden="true" height="26" width="16">'+
        '<path d="M1.5 0 V12 Q1.5 19 8.5 19 H10"/>'+
        '</svg>':'';
      const jump=root&&x.known&&x.children.some(c=>c.it?.node)?'<button class="tt-map" title="查看任务全景" aria-label="查看任务全景" data-jump-flow="'+esc(x.children.find(c=>c.it?.node).id)+'">'+ti('flow')+'</button>':n||x.sid||x.target?'<button class="tt-map" data-jump-flow="'+esc(n?.id||x.sid||x.target)+'" aria-label="在全景图定位 '+esc(label)+'" title="全景图">'+ti('flow')+'</button>':'';
      const heading='<div class="tt-line">'+arrow+fold+'<div class="tt-main">'+
        '<button tabindex="-1" class="tt-title" '+(root?'data-fold':'data-ttoggle')+'="'+id+'" aria-expanded="'+(root?open:detail)+'">'+
        '<span class="tt-name">'+line+'</span>'+sub+'</button>'+join(x)+loc+'</div>'+jump+'</div>';
      const info=detail?'<div class="tt-detail" data-key="detail">'+(n&&parentName?'<div class="tt-route">'+esc(roleOf(n))+' · '+(x.parents.length>1?'汇合自 '+x.parents.map(([p])=>name(model.nodes.get(p))).join('、'):(x.edge==='reply'?'回复 ':'接自 ')+esc(parentName))+'</div>':'')+timeDetail(i,model)+'</div>':'';
      let children='';
      if(open){
        const pastIndex=kids.findIndex(y=>y.rank===2);
        const hide=mode==='all'&&!q&&pastIndex>0&&kids.length>pastIndex;
        const showPast=folds.get(doneKey(x))??!!x.route;
        const count=hide&&!showPast?pastIndex:kids.length;
        let limit=limits.get(key(x))||24;
        const needed=kids.reduce((max,y,k)=>force.has(y.id)?k+1:max,0);
        if(needed>limit){limit=needed;limits.set(key(x),limit)}
        const shown=kids.slice(0,Math.min(limit,count));
        children=shown.map((y,j)=>draw(y,depth+1,j+1,kids.length,j===shown.length-1,root?x.known:true)).join('');
        if(count>limit)children+='<button class="tt-more" data-more="'+id+'">再显示 '+Math.min(24,count-limit)+' 条 · 余 '+(count-limit)+'</button>';
        if(hide)children+='<button class="tt-more" data-past="'+id+'" aria-expanded="'+showPast+'">'+(showPast?'收起':'展开')+'已结束与记录 · '+(kids.length-pastIndex)+'</button>';
      }
      const color=root?' style="--branch:'+timeColor(x.ref||x.id)+'"':'';
      return '<div data-key="row/'+id+'" class="tt-wrap '+x.kind+(last?' last':'')+(depth>=4?' capped':'')+(depth>=3?' limit':'')+(isReturn?' returning':'')+(!connected?' unlinked':'')+'"'+color+'>'+
        '<div class="tt-row'+active+(i?.stateGroup==='running'?' active':'')+'" '+attrs+' tabindex="-1" '+(has?'aria-expanded="'+open+'"':'')+'>'+heading+info+
        '<div class="tt-kids" data-key="kids" role="group"'+(open?'':' hidden')+'>'+children+'</div></div></div>';
    }
    const groups=model.groups;
    const count=unified.filter(it=>it.stateGroup==='attention').length;
    const bar=new Map();
    for(const n of g.nodes)if(Number.isFinite(n.tokens?.total)){
      const label=identity(n).name.replace(/ #\d+$/,'');
      bar.set(label,(bar.get(label)||0)+n.tokens.total);
    }
    const modes=[['all','全部',unified.length],['running','执行中',runTotal],['attention','待处理',count],['done','已完成',doneTotal],['exchange','互发',exTotal],['history','历史会话',archive.sessions.length]];
    const oldFocus=document.activeElement,wasIn=host.contains(oldFocus);
    const anchorTop=scroll.getBoundingClientRect().top;
    // Hit-test the viewport first; avoid forcing layout for every previous row.
    const bounds=scroll.getBoundingClientRect();
    const atTop=document.elementFromPoint?.(bounds.left+bounds.width*.5,anchorTop+3)?.closest('.tt-line,.tt-detail');
    const anchor=!reveal&&scroll.scrollTop>5&&(atTop&&host.contains(atTop)?atTop:[...host.querySelectorAll('.tt-line,.tt-detail')].find(el=>el.getBoundingClientRect().bottom>anchorTop));
    const anchorId=anchor&&anchor.parentElement.dataset.tid, y=anchor&&anchor.parentElement.getBoundingClientRect().top;
    const fallbackTop=scroll.scrollTop;
    const prev=host.querySelector('.tt-row[tabindex="0"]')?.dataset.tid;
    const held=oldFocus?.closest?.('.tt-row')?.dataset.tid;
    if(anchorId)for(let p=byId.get(anchorId);p?.navParent;p=p.navParent)force.add(p.id);
    const tmp=host.cloneNode(false);
    tmp.innerHTML=`<div class="tt-tools" data-key="tools">
      <select id="ttScope" aria-label="任务范围"><option value="live">全部任务</option>${(state.data?.tasks||[]).map(t=>`<option value="${esc(t.id)}">${esc(t.title||t.id)}</option>`).join('')}</select>
      <label>${ti('search')}<input id="treeSearchBox" aria-label="搜索全部记录" type="search" placeholder="搜索记录"></label>
      <button id="treeExpandAll" title="展开全部分支与详情">展开</button><button id="treeCollapseAll">收起</button>
    </div>
    <div class="tt-stats" data-key="stats"><select id="ttFilter" aria-label="筛选记录">${modes.map(([m,l,num])=>`<option value="${m}" data-tm="${m}">${l} ${num}</option>`).join('')}</select>
    <button data-tm="running" aria-pressed="${mode==='running'}">◉ 执行中 ${runTotal}</button>
    <button data-tm="attention" aria-pressed="${mode==='attention'}">△ 待处理 ${count}</button>
    <button id="ttUsage" aria-expanded="${!!host.querySelector('#ttTotals:not([hidden])')}">用量⌄</button></div>
    <div id="ttTotals" data-key="totals" ${host.querySelector('#ttTotals:not([hidden])')?'':'hidden'}>任务总计 ${fmtNum(g.totalTokens)} tok · 峰值 ${esc((scope==='live'?state.data?.liveTelemetry?.peakTokPerSec:g.peakSpeed)??'—')} tok/s · 已完成 ${doneTotal}
    ${[...bar].map(([name,v])=>`<div>${esc(name)}　${fmtNum(v)} tok</div>`).join('')}</div>
    <div class="tt-history" data-key="history">${archive.busy?'载入中…':archive.error||archive.next?`<button data-older>${archive.error?'重试读取':'载入更早记录 ↑'}</button>`:'已到最早记录'}${q?' · 命中 '+model.hit.size+' 条':''}</div>
    <div role="tree" aria-label="任务、分工与记录" data-key="tree">${groups.map((t,j)=>draw(t,1,j+1,groups.length,true)).join('')||'<p>没有匹配记录</p>'}</div>`;
    studio?.tree(filtered,[scope,mode,q].join("|"),live);
    timePatch(host,tmp);
    const box=host.querySelector('#treeSearchBox');
    if(!box.composing&&box.value!==state.treeSearch)box.value=state.treeSearch;
    host.querySelector('#ttScope').value=scope;host.querySelector('#ttFilter').value=mode;
    const find=id=>id?host.querySelector('[data-tid="'+CSS.escape(id)+'"]'):null;
    const row=find(reveal)||find(prev)||find(state.selectedId)||host.querySelector('.tt-row');
    if(row)row.tabIndex=0;
    if(wasIn&&document.activeElement!==oldFocus&&held)(find(held)||row)?.focus({preventScroll:true});
    if(anchorId&&find(anchorId))scroll.scrollTop+=find(anchorId).getBoundingClientRect().top-y;
    else if(live&&!reveal&&fallbackTop>5)scroll.scrollTop=fallbackTop;
    if(!timeWatch&&typeof IntersectionObserver!=='undefined'){
      timeWatch=new IntersectionObserver(entries=>{for(const x of entries)x.target.toggleAttribute('data-seen',x.isIntersecting)}, {root:scroll});
    }
    for(const el of host._monitored||[])if(!el.isConnected||!el.parentElement.classList.contains('active')){
      timeWatch?.unobserve(el);el.removeAttribute('data-seen');
    }
    host._monitored=new Set(host.querySelectorAll('.active>.tt-line'));
    for(const el of host._monitored)timeWatch?.observe(el);
    timePower();
    function focus(id){
      const el=find(id);
      if(!el)return;
      host.querySelector('.tt-row[tabindex="0"]')?.setAttribute('tabindex','-1');
      el.tabIndex=0;el.focus({preventScroll:true});el.firstElementChild.scrollIntoView({block:'nearest'});
    }
    function fold(id){
      document.querySelector('.studio-guide')?.setAttribute('hidden','');
      const x=byId.get(id),el=find(id);
      if(!x?.children.length||!el)return;
      const open=!expanded(x), panel=el.lastElementChild;
      folds.set(key(x),open);
      if(timeAnimations.has(panel)){el.setAttribute('aria-expanded',String(open));el.querySelector('.tt-fold').setAttribute('aria-expanded',String(open));timeTransition(panel,open);return}
      if(open||!timePower()){renderTree();if(open)timeTransition(find(id).lastElementChild,true)}
      else {el.setAttribute('aria-expanded','false');el.querySelector('.tt-fold').setAttribute('aria-expanded','false');timeTransition(panel,false)}
    }
    function select(id){
      state.selectedId=id;
      const set=state.expandedTreeIds;
      if(set.has(id))set.delete(id);else set.add(id);
      // Show the other inputs of a merge, even after a manual collapse.
      const join=byId.get(id);
      if(join?.parents.length>1)for(const [parent] of join.parents){
        for(let p=byId.get(parent);p?.navParent;p=p.navParent){
          const a=p.navParent;
          folds.set(key(a),true);folds.set(doneKey(a),true);
          limits.set(key(a),Math.max(limits.get(key(a))||24,a.children.indexOf(p)+1));
        }
      }
      renderTree();focus(id);
    }
    const filter=m=>{state.treeMode=m;searchFold.clear();scroll.scrollTop=0;renderTree()};
    box.oncompositionstart=()=>box.composing=true;
    box.oncompositionend=()=>{box.composing=false;box.oninput({})};
    box.oninput=e=>{
      if(e.isComposing||box.composing)return;
      state.treeSearch=box.value;searchFold.clear();scroll.scrollTop=0;
      if(state.treeSearch.trim()&&archive.next)moreHistory();
      renderTree();
    };
    host.querySelector('#ttFilter').onchange=e=>filter(e.target.value);
    host.querySelector('#ttScope').onchange=e=>{
      state.scopeChosen=true;state.scope=e.target.value;state.scopeRev=0;state.activeGraph=null;
      state.selectedId=null;state.selectedSession='';state.filterModelKey=null;state.statusFilter='all';state._didFitCanvas=false;
      state.treeSearch='';state.treeMode='all';scroll.scrollTop=0;mountGoals();
      transport.send({type:'setScope',scope:state.scope});
    };
    host.onclick=e=>{
      const b=e.target.closest('button');if(!b)return;
      const d=b.dataset;
      if(d.fold){focus(d.fold);fold(d.fold);return}
      if(d.locate){pushPosition();jumpToTree(d.locate,d.locate.startsWith('index:')?'history':'all');return}
      if(d.ttoggle){select(d.ttoggle);return}
      if(d.tm)return filter(mode===d.tm?'all':d.tm);
      if(d.past){const k=doneKey(byId.get(d.past));folds.set(k,b.getAttribute('aria-expanded')!=='true');renderTree();return}
      if(d.more){const k=key(byId.get(d.more));limits.set(k,(limits.get(k)||24)+24);renderTree();return}
      if(d.older!==undefined){moreHistory();renderTree();return}
      if(b.id==='ttUsage'){const t=host.querySelector('#ttTotals');t.hidden=!t.hidden;b.setAttribute('aria-expanded',String(!t.hidden));return}
      if(b.id==='treeExpandAll'||b.id==='treeCollapseAll'){
        const expand=b.id==='treeExpandAll';
        for(const x of byId.values()){
          folds.set(key(x),expand);folds.set(doneKey(x),expand);
          if(expand&&x.it)state.expandedTreeIds.add(x.id);
        }
        if(!expand)state.expandedTreeIds.clear();
        renderTree();return;
      }
      if(d.index)return jumpToHudChat({sessionId:d.index});
      if(d.jumpChatEx){const m=archive.rows.get(d.jumpChatEx);if(m)jumpToHudChat({sessionId:m.from.sessionId,taskId:m.taskId||''});return}
      if(d.jumpChatN){const n=model.nodes.get(d.jumpChatN);if(n)jumpToHudChat({sessionId:n.sessionId||'',taskId:n.taskId||'',eventId:n.eventId||''});return}
      if(d.jumpFlow){
        pushPosition();state.selectedId=d.jumpFlow;state.filterModelKey=null;state.statusFilter='all';
        state.flowLayout='canvas';state.userPinnedLayout=true;state.foldDone=false;
        setView('flow');focusCanvasStage('',d.jumpFlow);
        document.querySelector('#nodeLayer [data-id="'+CSS.escape(d.jumpFlow)+'"]')?.focus({preventScroll:true});
      }
    };
    host.onfocusin=e=>{
      const el=e.target.closest('.tt-row');
      if(el){host.querySelector('.tt-row[tabindex="0"]')?.setAttribute('tabindex','-1');el.tabIndex=0}
    };
    host.onkeydown=e=>{
      if(e.isComposing||!e.target.matches('.tt-row'))return;
      const el=e.target,id=el.dataset.tid,x=byId.get(id);
      const list=[...host.querySelectorAll('.tt-row')].filter(r=>!r.parentElement.closest('[aria-expanded=false]')),at=list.indexOf(el);
      const go=i=>focus(list[i]?.dataset.tid);
      switch(e.key){
        case 'ArrowUp':go(at-1);break;
        case 'ArrowDown':go(at+1);break;
        case 'Home':go(0);break;
        case 'End':go(list.length-1);break;
        case 'ArrowRight':if(x.children.length){if(!expanded(x))fold(id);else if(list[at+1]?.closest('.tt-wrap')?.parentElement===el.lastElementChild)go(at+1)}break;
        case 'ArrowLeft':if(x.children.length&&expanded(x))fold(id);else focus(x.navParent?.id);break;
        case ' ':case 'Enter':if(x.it)select(id);else fold(id);break;
        case 'Escape':if(q){pushPosition();jumpToTree(id,id.startsWith('index:')?'history':'all')}break;
        default:return;
      }
      e.preventDefault();e.stopPropagation();
    };
  }
  function resumeTime(){
    if(timePending&&!document.hidden&&state.view==='tree')renderTree(true);
  }
  document.addEventListener('selectionchange',resumeTime);
  document.addEventListener('visibilitychange',resumeTime);

  /* ---------------- 模块 4：用量统计大屏（左模型卡片 + 右图表 & 可点击会话/群聊卡片） ---------------- */
  function requestStats() {
    lastStats=Date.now();
    state.statsLoading = true;
    transport.send({
      type: 'getStats',
      range: state.statsRange,
      agent: state.statsAgent,
      excludeCache: state.statsExcludeCache,
    });
  }

  function sparklineSvg(vals, strokeColor = 'var(--mute)') {
    if (!Array.isArray(vals) || vals.length < 2) return '';
    const W = 160, H = 26, pad = 2;
    const max = Math.max(1, ...vals);
    const pts = vals.map((v, i) => {
      const x = pad + (i / (vals.length - 1)) * (W - pad * 2);
      const y = H - pad - ((v || 0) / max) * (H - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    return `<svg class="kpi-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
      <polyline fill="none" stroke="${strokeColor}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" points="${pts.join(' ')}" opacity="0.72"/>
    </svg>`;
  }

  function renderStats() {
    const host = document.getElementById('statsInner');
    if (!host) return;
    const meterExpanded=host.querySelector('#statsMeter details')?.open;
    const st = state.statsData;
    const k = st?.kpis;
    const hm = st?.heatmap;
    const buckets = st?.buckets || [];
    const topModels = st?.topModels || [];
    const providers = st?.providers || [];
    const recentCards = st?.recentCards || [];
    const tel = state.data?.liveTelemetry || st?.liveTelemetry;

    const TW = 600, TH = 190, padT = 18, padB = 8;
    const maxB = Math.max(1, st?.peakBucketTokens || 1);
    const barGap = buckets.length > 20 ? 3 : 6;
    const stepW = buckets.length ? TW / buckets.length : TW;
    const barW = Math.max(3, stepW - barGap);
    const modelColorMap = new Map(topModels.map((m) => [m.id, m.color]));
    const barsSvg = buckets.map((b, i) => {
      const x = i * stepW + barGap / 2;
      let y = TH - padB;
      const entries = Object.entries(b.byModel || {}).filter(([, v]) => v > 0).sort((a, c) => c[1] - a[1]);
      if (!entries.length && b.total > 0) {
        const h = (b.total / maxB) * (TH - padT - padB);
        return `<rect x="${x.toFixed(1)}" y="${(y - h).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="2.5" fill="#d97757"><title>${esc(b.label)}: ${fmtCompact(b.total)}</title></rect>`;
      }
      return entries.map(([mid, val], j) => {
        const h = (val / maxB) * (TH - padT - padB);
        if (h < 0.8) return '';
        y -= h;
        const fill = modelColorMap.get(mid) || (j === 0 ? '#0e7a65' : j === 1 ? '#3057bf' : '#d97757');
        return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${fill}"><title>${esc(b.label)} · ${esc(mid.split(':').pop())}: ${fmtCompact(val)}</title></rect>`;
      }).join('');
    }).join('');

    const totalProvTok = providers.reduce((s, p) => s + p.tokens, 0) || 1;
    let offset = 0;
    const donutCircles = providers.filter((p) => p.tokens > 0).map((p) => {
      const frac = p.tokens / totalProvTok;
      const c = isDark() ? p.darkColor : p.lightColor;
      const len = frac * 1000;
      const seg = `<circle cx="66" cy="66" r="50" fill="none" stroke="${c}" stroke-width="14" pathLength="1000" stroke-dasharray="${len.toFixed(1)} 1000" stroke-dashoffset="${(-offset * 1000).toFixed(1)}" transform="rotate(-90 66 66)"/>`;
      offset += frac;
      return seg;
    }).join('');

    const activeName = state.statsAgent === 'all' ? '全部模型' : (providers.find((p) => p.id === state.statsAgent)?.name || state.statsAgent);

    host.innerHTML = `
      <div class="stats-topbar">
        <div class="stats-title-group">
          <h2>用量与额度总览</h2>${state.scope!=='live'?`<div class="scope-caption">当前群聊 · ${esc(brief(currentGraph().title))} · ${fmtCompact(currentGraph().totalTokens)} tok　下方为全局账本</div>`:''}
          <span class="stats-live-badge num">${tel?.peakTokPerSec ? `实时峰值 ${tel.peakTokPerSec} tok/s` : '实时账本已连接'}</span>
        </div>
        <div class="stats-controls-right">
          <select class="stats-sel" id="statsTokMode" aria-label="Token 口径">
            <option value="0"${!state.statsExcludeCache ? ' selected' : ''}>全部 Token</option>
            <option value="1"${state.statsExcludeCache ? ' selected' : ''}>不含缓存读取</option>
          </select>
          <div class="stats-range-seg">
            ${[['today', '今天'], ['7d', '7 天'], ['30d', '30 天'], ['90d', '90 天'], ['1y', '一年']].map(([r, l]) =>
              `<button type="button" class="sr-btn${state.statsRange === r ? ' is-active' : ''}" data-srange="${r}">${l}</button>`
            ).join('')}
          </div>
        </div>
      </div>

      <section id="statsMeter" class="num">
        <div class="meter-head"><b>当前聊天</b><span data-meter="state"></span><span class="meter-unit">与桌面同步</span></div>
        ${trendMarkup()}
      </section>
      ${state.statsLoading && !st ? '<div class="empty-state">正在读取 Agent HUD 账本统计数据…</div>' : `
      <!-- 5 KPI 微折线大卡 -->
      <div class="kpi-grid">
        <div class="kpi-card">
          <span class="kpi-label">Token（${esc(activeName)}）</span>
          <strong class="kpi-value num">${k ? fmtCompact(k.totalTokens) : '—'}</strong>
          <span class="kpi-sub num">${k ? `日均 ≈ ${fmtCompact(k.avgTokensPerDay)}` : ''}</span>
          ${sparklineSvg(k?.tokensSpark, '#0e7a65')}
        </div>
        <div class="kpi-card">
          <span class="kpi-label">按 API 价格折合</span>
          <strong class="kpi-value num">${k ? fmtMoney(k.apiCostUSD) : '—'}</strong>
          <span class="kpi-sub num">${k ? `日均 ≈ ${fmtMoney(k.avgCostPerDay)}` : ''}</span>
          ${sparklineSvg(k?.costSpark, '#ab5140')}
        </div>
        <div class="kpi-card">
          <span class="kpi-label">订阅回本</span>
          <strong class="kpi-value num">${k?.planReturnMultiple ? `${k.planReturnMultiple}×` : '—'}</strong>
          <span class="kpi-sub num">${k ? `$${k.planMonthlyUSD} 订阅换来 ${fmtMoney(k.planSavedUSD)}` : ''}</span>
          ${sparklineSvg(k?.planSpark, '#3057bf')}
        </div>
        <div class="kpi-card">
          <span class="kpi-label">会话</span>
          <strong class="kpi-value num">${k ? fmtNum(k.sessionCount) : '—'}</strong>
          <span class="kpi-sub num">${k ? `日均 ≈ ${k.avgSessionsPerDay}` : ''}</span>
          ${sparklineSvg(k?.sessionSpark, '#b45309')}
        </div>
        <div class="kpi-card">
          <span class="kpi-label">缓存命中率</span>
          <strong class="kpi-value num">${k ? `${k.cacheHitRate}%` : '—'}</strong>
          <span class="kpi-sub num">${k ? `${fmtCompact(k.cacheReadTokens)} 从缓存读取` : ''}</span>
          ${sparklineSvg(k?.cacheSpark, '#026b80')}
        </div>
      </div>

      <!-- 主体左右双栏：左侧模型独立可选卡片 + 右侧图表与可点击会话/群聊卡片 -->
      <div class="stats-split-layout">
        <aside class="model-cards-rail" aria-label="模型独立筛选卡片">
          <button type="button" class="model-sel-card${state.statsAgent === 'all' ? ' is-active' : ''}" data-sag="all" style="--mc-c:var(--done)">
            <div class="msc-top">
              <img class="msc-av" src="${esc(avatarSrc('HUDMain.png'))}" alt=""/>
              <div class="msc-head-info">
                <div class="msc-name">全部模型总览</div>
                <div class="msc-route is-primary">汇总全部活跃渠道</div>
              </div>
              <span class="msc-val num">${k ? fmtCompact(k.totalTokens) : '—'}</span>
            </div>
            <div class="msc-foot num">
              <span>${providers.length} 个模型通道</span>
              <span class="msc-spd">${tel?.peakTokPerSec ? `峰值 ${tel.peakTokPerSec} tok/s` : '实时同步'}</span>
            </div>
          </button>

          ${providers.map((p) => {
            const c = isDark() ? p.darkColor : p.lightColor;
            const q = p.quota;
            const pct = typeof q?.usedPercent === 'number' ? q.usedPercent : 0;
            const filled = q?.usedPercent !== null && q?.usedPercent !== undefined ? Math.round((pct / 100) * 12) : 0;
            const qCls = q?.status === 'critical' ? ' critical' : q?.status === 'warning' ? ' warning' : '';
            const rtCls = p.autoRouteState === '自动主力' ? ' is-primary' : p.autoRouteState === '额度保护' ? ' is-protected' : '';
            const isPct = typeof q?.usedPercent === 'number' && /%$/.test(String(q?.displayValue || ''));
            const valLabel = isPct ? '已用' : (q?.remainingText && /余额/.test(q.remainingText) ? '余额' : '');
            const hasSpeed = p.tokens > 0 && p.speedTokPerSec;
            const open = state.quotaDetailId === p.id;
            const quotaLine = isPct
              ? `已用 ${pct}%${typeof q?.secondaryPercent === 'number' ? ` · 周限已用 ${q.secondaryPercent}%` : ''}${q?.remainingText ? ` · ${q.remainingText}` : ''}`
              : (q?.remainingText || '—');
            const callLine = q?.calls != null
              ? `${q.calls} 次调用 · 输出 ${q.tokensOut != null ? fmtCompact(q.tokensOut) + ' tok' : '—'}`
              : '按实际调用计费，无固定窗口';
            return `<div class="model-sel-card${state.statsAgent === p.id ? ' is-active' : ''}${open ? ' is-open' : ''}" role="button" tabindex="0" data-sag="${esc(p.id)}" style="--mc-c:${c}" aria-expanded="${open}">
              <div class="msc-top">
                <img class="msc-av${p.monoIcon ? ' mono-icon' : ''}" src="${esc(avatarSrc(p.avatarKey))}" alt=""/>
                <div class="msc-head-info">
                  <div class="msc-name">${esc(p.name)}</div>
                  <div class="msc-route${rtCls}">${esc(p.autoRouteState || '独立记录')}</div>
                </div>
                <span class="msc-val-wrap">${valLabel ? `<i class="msc-val-tag">${valLabel}</i>` : ''}<span class="msc-val num${qCls === ' critical' ? ' is-critical' : qCls === ' warning' ? ' is-warning' : ''}">${esc(q?.displayValue || fmtCompact(p.tokens))}</span></span>
              </div>
              <div class="seg-track">${Array.from({ length: 12 }, (_, i) => `<span class="${i < filled ? 'on' + qCls : ''}"></span>`).join('')}</div>
              <div class="msc-foot num">
                <span>${fmtCompact(p.tokens)} tok · ${p.sessions} 会话</span>
                <span class="${hasSpeed ? 'msc-spd' : ''}" title="${esc(hasSpeed ? '窗口平均速度（非瞬时）' : '该通道近期无输出 Token，不显示速率')}">${esc(hasSpeed ? p.speedLabel : '暂无速率')}</span>
              </div>
              <div class="msc-detail-bar">
                <span class="msc-detail-hint">${esc([q?.statusText, q?.resetText].filter(Boolean).join(' · ') || '实时快照')}</span>
                <button type="button" class="msc-more" data-qdetail="${esc(p.id)}" aria-expanded="${open}" aria-label="展开 ${esc(p.name)} 额度详情">${open ? '收起 ▴' : '额度详情 ▾'}</button>
              </div>
              <div class="msc-detail"${open ? '' : ' hidden'}>
                <div class="msc-d-row"><span>口径</span><b>${esc(q?.sub || '—')}</b></div>
                <div class="msc-d-row"><span>额度</span><b class="num">${esc(quotaLine)}</b></div>
                <div class="msc-d-row"><span>重置</span><b>${esc(q?.resetText || '—')}</b></div>
                <div class="msc-d-row"><span>节奏</span><b>${esc(q?.paceText || '—')}</b></div>
                <div class="msc-d-row"><span>均速</span><b class="num">${esc(q?.speedText || '暂无实时速率')}</b></div>
                <div class="msc-d-row"><span>调用</span><b class="num">${esc(callLine)}</b></div>
              </div>
            </div>`;
          }).join('')}
        </aside>

        <div class="stats-right-col">
          <section class="glass-panel-card">
            <div class="card-head">
              <div>
                <h3 class="card-title">使用节奏（${esc(activeName)}）</h3>
                <div class="card-sub">悬停查看每日 Token 与主要模型${st?.coverageNotice ? ' · ' + esc(st.coverageNotice) : ''}</div>
              </div>
              <div class="stats-range-seg">
                <button type="button" class="sr-btn${state.statsRhythmMode === 'day' ? ' is-active' : ''}" data-rh="day">按天</button>
                <button type="button" class="sr-btn${state.statsRhythmMode === 'hour' ? ' is-active' : ''}" data-rh="hour">按小时</button>
              </div>
            </div>
            <div class="rhythm-layout">
              <div>
                ${state.statsRhythmMode === 'hour'
                  ? `<div class="hm-hours">${(hm?.hours || []).map((h) => `<div class="hm-hour-cell" data-lv="${h.level}" title="${esc(h.hour)}: ${fmtCompact(h.tokens)} tok"><span>${esc(h.hour.slice(0, 2))}</span><strong class="num">${h.tokens ? fmtCompact(h.tokens) : ''}</strong></div>`).join('')}</div>`
                  : `<div class="hm-grid-wrap"><div class="hm-grid">${(hm?.days || []).map((d) => `<div class="hm-cell" data-lv="${d.level}" title="${esc(d.date)} · ${fmtCompact(d.tokens)} tok${d.topModels.length ? ' · ' + d.topModels.join(', ') : ''}"></div>`).join('')}</div></div>`}
                <div class="hm-legend">
                  <span>${hm?.days?.[0]?.date ? `自 ${hm.days[0].date} 起记录` : '本机实时统计'}</span>
                  <span class="hm-scale">少 <i style="background:var(--hm0)"></i><i style="background:var(--hm1)"></i><i style="background:var(--hm2)"></i><i style="background:var(--hm3)"></i><i style="background:var(--hm4)"></i> 多</span>
                </div>
              </div>
              <div class="rhythm-metrics">
                <div class="rm-item"><div class="rm-k">活跃天数</div><div class="rm-v num">${hm ? `${hm.activeDays} / ${hm.totalDays}` : '—'}</div><div class="rm-s">有用量的天数</div></div>
                <div class="rm-item"><div class="rm-k">活跃日平均</div><div class="rm-v num">${hm ? fmtCompact(hm.avgActiveDayTokens) : '—'}</div><div class="rm-s">平均 Token</div></div>
                <div class="rm-item"><div class="rm-k">峰值单日</div><div class="rm-v num">${hm?.peakDay ? fmtCompact(hm.peakDay.tokens) : '—'}</div><div class="rm-s">${hm?.peakDay?.date || ''}</div></div>
                <div class="rm-item"><div class="rm-k">连续使用</div><div class="rm-v num">${hm ? `${hm.currentStreak} 天` : '—'}</div><div class="rm-s">${hm ? `最长 ${hm.longestStreak} 天` : ''}</div></div>
              </div>
            </div>
          </section>

          <div class="stats-bottom-grid">
            <section class="glass-panel-card">
              <div class="card-head">
                <div>
                  <h3 class="card-title">Token 趋势</h3>
                  <div class="card-sub">${topModels.slice(0, 3).map((m) => m.name).join(' · ') || '全模型堆叠'}</div>
                </div>
                <div style="text-align:right">
                  <strong class="num" style="font-size:18px">${k ? fmtCompact(k.totalTokens) : '—'}</strong>
                  <div class="card-sub num">≈ ${k ? fmtMoney(k.apiCostUSD) : '—'}</div>
                </div>
              </div>
              <svg class="trend-svg" viewBox="0 0 ${TW} ${TH}" preserveAspectRatio="none">
                <line x1="0" y1="${padT}" x2="${TW}" y2="${padT}" stroke="var(--line)" stroke-dasharray="3 3" stroke-width="0.7"/>
                <text x="${TW}" y="${padT - 4}" text-anchor="end" font-size="10" fill="var(--mute)">${fmtCompact(maxB)}</text>
                ${barsSvg}
              </svg>
              <div class="trend-ticks num">
                <span>${buckets[0]?.label || ''}</span>
                <span>${buckets[Math.floor(buckets.length / 2)]?.label || ''}</span>
                <span>${buckets[buckets.length - 1]?.label || ''}</span>
              </div>
            </section>

            <section class="glass-panel-card">
              <div class="card-head">
                <div>
                  <h3 class="card-title">各模型占比</h3>
                  <div class="card-sub">点击行或左侧卡片联动筛选</div>
                </div>
              </div>
              <div class="donut-wrap">
                <div class="donut-box">
                  <svg viewBox="0 0 132 132">
                    <circle cx="66" cy="66" r="50" fill="none" stroke="var(--shade)" stroke-width="14"/>
                    ${donutCircles}
                  </svg>
                  <div class="donut-center">
                    <strong class="num">${k ? fmtCompact(k.totalTokens) : '—'}</strong>
                    <span>${k ? fmtMoney(k.apiCostUSD) : ''}</span>
                  </div>
                </div>
                <div class="agent-rank-list">
                  ${providers.filter((p) => p.tokens > 0).map((p) => {
                    const c = isDark() ? p.darkColor : p.lightColor;
                    return `<button type="button" class="ar-row${state.statsAgent === p.id ? ' is-active' : ''}" data-sag="${esc(p.id)}">
                      <span class="ar-dot" style="background:${c}"></span>
                      <img class="ar-avatar${p.monoIcon ? ' mono-icon' : ''}" src="${esc(avatarSrc(p.avatarKey))}" alt=""/>
                      <div class="ar-info">
                        <div class="ar-name">${esc(p.name)}</div>
                        <div class="ar-sub num">${fmtMoney(p.costUSD)} · ${p.sessions} 会话</div>
                      </div>
                      <div class="ar-val num">${fmtCompact(p.tokens)}<span class="ar-share">${p.share}%</span></div>
                    </button>`;
                  }).join('') || '<div class="empty-state">暂无用量占比</div>'}
                </div>
              </div>
            </section>
          </div>

          <!-- 关联独立会话与任务群聊可点击卡片网格 -->
          <section class="glass-panel-card">
            <div class="card-head">
              <div>
                <h3 class="card-title">关联会话与任务群聊（${esc(activeName)}）</h3>
                <div class="card-sub">点击任意卡片直达原版 HUD 会话或动态思维流</div>
              </div>
            </div>
            <div class="recent-cards-grid">
              ${recentCards.map((c) => {
                const col = isDark() ? c.darkColor : c.lightColor;
                return `<button type="button" class="recent-card-btn${c.status === 'done' ? ' is-done' : ''}" data-rc-id="${esc(c.id)}" data-rc-kind="${c.kind}" style="--rc-c:${col}">
                  <div class="rc-head">
                    <img class="rc-av${c.monoIcon ? ' mono-icon' : ''}" src="${esc(avatarSrc(c.avatarKey))}" alt=""/>
                    <span class="rc-kind${c.kind === 'task' ? ' is-group' : ''}">${c.kind === 'task' ? '协作群聊' : '独立会话'}</span>
                    <span class="rc-time num">${esc(c.timeLabel)}</span>
                  </div>
                  <div class="rc-title">${esc(c.title)}</div>
                  <div class="rc-foot num">
                    <span>${c.tokens > 0 ? `${fmtCompact(c.tokens)} tok` : esc(c.model)}</span>
                    <span class="rc-spd">${esc(c.speedText)}</span>
                  </div>
                </button>`;
              }).join('') || '<div class="empty-state">当前筛选下暂无关联卡片</div>'}
            </div>
          </section>
        </div>
      </div>
      `}
    `;

    host.querySelectorAll('[data-qdetail]').forEach((b) => b.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = b.dataset.qdetail;
      state.quotaDetailId = state.quotaDetailId === id ? null : id;
      renderStats();
    }));
    const pickAgent = (el) => {
      const target = el.dataset.sag;
      state.statsAgent = target === state.statsAgent && target !== 'all' ? 'all' : target;
      requestStats();
      renderStats();
    };
    host.querySelectorAll('[data-sag]').forEach((b) => {
      b.addEventListener('click', (e) => {
        if (e.target.closest('[data-qdetail]')) return;
        pickAgent(b);
      });
      if (b.tagName === 'DIV') {
        b.addEventListener('keydown', (e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pickAgent(b); }
        });
      }
    });
    if(meterExpanded)host.querySelector('#statsMeter details').open=true;
    paintMeter();
    host.querySelectorAll('[data-srange]').forEach((b) => b.addEventListener('click', () => {
      state.statsRange = b.dataset.srange;
      requestStats();
      renderStats();
    }));
    host.querySelectorAll('[data-rh]').forEach((b) => b.addEventListener('click', () => {
      state.statsRhythmMode = b.dataset.rh;
      renderStats();
    }));
    host.querySelector('#statsTokMode')?.addEventListener('change', (e) => {
      state.statsExcludeCache = e.target.value === '1';
      requestStats();
      renderStats();
    });
    host.querySelectorAll('[data-rc-id]').forEach((b) => b.addEventListener('click', () => {
      const id = b.dataset.rcId;
      const kind = b.dataset.rcKind;
      if (kind === 'task') {
        jumpToHudChat({ taskId: id });
      } else {
        jumpToHudChat({ sessionId: id });
      }
    }));
  }

  /* ---------------- 设置弹窗（底色 + 深浅 + 动效 + 自动路由 + 桌面通道） ---------------- */
  function renderSettingsPopover() {
    const pop = document.getElementById('settingsPopover');
    if (!pop) return;
    const ds = state.desktopStatus;
    const r = state.routing;
    const badge = (s) => s === 'background' ? 'st-done">后台就绪' : s === 'foreground' ? 'st-waiting">前台占用中' : 'st-blocked">' + esc(s || '待检测');

    const previousFocus=pop.contains(document.activeElement)?document.activeElement:null;
    const focusKey=previousFocus?.getAttributeNames().find(k=>['data-pth','data-ppal','data-pmo'].includes(k));
    const savedTop=pop.scrollTop;
    pop.innerHTML = `
      <div class="pop-row">
        <div><div class="pop-title">工作台设置与通道状态</div><div class="pop-sub">Alma × HUD v3.2 · 纸墨统一风格</div></div>
        <button type="button" class="icon-btn" id="popClose">✕</button>
      </div>
      <div class="pop-section">
        <div class="pop-row"><span>阅读底色</span>
          <div class="palette-dots">${['linen', 'mist', 'tide', 'silver','dusk'].map((p) => `<button type="button" class="pdot${state.palette === p ? ' is-active' : ''}" data-ppal="${p}" aria-label="${p==='dusk'?'暮色':p}" title="${p==='dusk'?'暮色':p}"></button>`).join('')}</div>
        </div>
        <div class="pop-row"><span>明暗外观</span>
          <div class="layout-switch">${[['auto', '自动'], ['light', '浅'], ['dark', '深']].map(([k, l]) => `<button type="button" class="ls-btn${state.theme === k ? ' is-active' : ''}" data-pth="${k}">${l}</button>`).join('')}</div>
        </div>
        <div class="pop-row"><span>动效策略</span>
          <div class="layout-switch">${[['auto', '自动'], ['on', '增强'], ['off', '静态']].map(([k, l]) => `<button type="button" class="ls-btn${state.motion === k ? ' is-active' : ''}" data-pmo="${k}">${l}</button>`).join('')}</div>
        </div>
      </div>
      <div class="pop-section">
        <div style="font-size:11.5px;font-weight:640;color:var(--second)">自动额度选模路由</div>
        ${(r?.candidates || []).map((c) => `
          <div class="status-row">
            <span>${esc(c.name)}</span>
            <span class="status-badge ${c.routeLabel === '自动主力' ? 'st-done' : c.autoEligible ? 'st-running' : 'st-blocked'}">${esc(c.routeLabel)}</span>
          </div>`).join('') || '<div class="pop-sub">等待额度数据…</div>'}
      </div>
      <div class="pop-section">
        <div style="font-size:11.5px;font-weight:640;color:var(--second)">桌面版 Claude / Gemini 接力</div>
        <div class="status-row"><span>Claude 桌面 (Sonnet 5.6)</span><span class="status-badge ${badge(ds?.sonnet)}</span></div>
        <div class="status-row"><span>Gemini 桌面 (Neon)</span><span class="status-badge ${badge(ds?.neon)}</span></div>
        <div class="status-row"><span>Computer Use 权限</span><span class="status-badge ${ds?.cuReady ? 'st-done">已就绪' : 'st-blocked">' + esc(ds?.cuMessage || '待授权')}</span></div>
      </div>
    `;
    studio?.prefs(pop);
    pop.scrollTop=savedTop;
    if(focusKey)pop.querySelector('['+focusKey+'="'+previousFocus.getAttribute(focusKey)+'"]')?.focus({preventScroll:true});
    else if(previousFocus?.id==='popClose')pop.querySelector('#popClose')?.focus({preventScroll:true});
    pop.querySelector('#popClose')?.addEventListener('click', () => { state.settingsOpen = false; pop.hidden = true; });
    pop.querySelectorAll('[data-ppal]').forEach((b) => b.addEventListener('click', () => {
      state.palette = b.dataset.ppal; safeSet('hud_v3_palette', state.palette); applyPrefs();
      transport.send({ type: 'updatePref', patch: { palette: state.palette } }); renderSettingsPopover();
    }));
    pop.querySelectorAll('[data-pth]').forEach((b) => b.addEventListener('click', () => {
      state.theme = b.dataset.pth; safeSet('hud_v3_theme', state.theme); applyPrefs();
      transport.send({ type: 'updatePref', patch: { theme: state.theme } }); renderSettingsPopover();
    }));
    pop.querySelectorAll('[data-pmo]').forEach((b) => b.addEventListener('click', () => {
      state.motion = b.dataset.pmo; safeSet('hud_v3_motion', state.motion); applyPrefs();
      transport.send({ type: 'updatePref', patch: { motion: state.motion } }); renderSettingsPopover();
    }));
  }

  function renderAll() {
    renderTopbar();
    applyPrefs();
    ensureHudChatIframe();
    if (state.view === 'flow') {
      renderFlow();
    } else if (state.view === 'tree') {
      paintActive();
    } else if (state.view === 'stats') {
      renderStats();
      if (!state.statsLoading && (!state.statsData || Date.now()-lastStats>2200)) requestStats();
    }
  }

  /* ---------------- 交互绑定 ---------------- */
  const toggleMeter=()=>{
    const section=document.getElementById('liveMonitor');
    section.hidden=!section.hidden;
    const pill=document.getElementById('topRatePill');
    pill.setAttribute('aria-expanded',String(!section.hidden));
    if(section.hidden)pill.focus({preventScroll:true});
    paintMeter();
  };
  document.getElementById('topRatePill').onclick=toggleMeter;
  document.getElementById('meterHide').onclick=toggleMeter;
  document.querySelectorAll('#mainSeg .seg-btn').forEach((btn) => btn.addEventListener('click', () => setView(btn.dataset.view)));
  document.getElementById('refreshBtn')?.addEventListener('click', () => {
    if(state.view==='legion'){loadLegion();return}
    state.refreshing = true; renderTopbar();
    transport.send({ type: 'refresh' });
    if (state.view === 'stats') requestStats();
    document.getElementById('hudchatFrame')?.contentWindow?.postMessage({ type: 'hud-force-refresh' }, '*');
  });
  document.getElementById('settingsBtn')?.addEventListener('click', (e) => {
    e.stopPropagation();
    const pop = document.getElementById('settingsPopover');
    state.settingsOpen = !state.settingsOpen;
    pop.hidden = !state.settingsOpen;
    if (state.settingsOpen) {
      renderSettingsPopover();
      transport.send({ type: 'getDesktopStatus' });
      requestDispatchRouting();
    }
  });
  document.getElementById('openWideBtn')?.addEventListener('click', () => transport.send({ type: 'openWide' }));
  document.getElementById('hudchatRetryBtn')?.addEventListener('click', () => transport.send({ type: 'openWide' }));
  document.getElementById('replayResetBtn')?.addEventListener('click', () => {
    pauseReplay();
    if (state.view === 'flow') renderFlow();
  });

  // Canvas pan / zoom
  let lastZoomWheel=-Infinity;
  const cv = document.getElementById('canvasViewport');
  cv?.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const rect = cv.getBoundingClientRect();
      const ox = e.clientX - rect.left, oy = e.clientY - rect.top;
      const now=performance.now();
      zoomCanvas(Math.exp(-Math.max(-60, Math.min(60, e.deltaY)) * 0.008),ox,oy,now-lastZoomWheel>220);
      lastZoomWheel=now;return;
    } else {
      state.manualCanvas=true;
      state.tx -= e.deltaX; state.ty -= e.deltaY;
    }
    applyCanvasTransform(false);
  }, { passive: false });
  cv?.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.flow-node') || e.target.closest('.canvas-controls')) return;
    state.manualCanvas=true;
    state.isPanning = true; state.panStartX = e.clientX; state.panStartY = e.clientY; state.panTx = state.tx; state.panTy = state.ty;
    cv.classList.add('is-panning'); cv.setPointerCapture(e.pointerId);
  });
  cv?.addEventListener('pointermove', (e) => {
    if (!state.isPanning) return;
    state.tx = state.panTx + (e.clientX - state.panStartX); state.ty = state.panTy + (e.clientY - state.panStartY);
    applyCanvasTransform(false);
  });
  function stopPan(){
    state.isPanning=false;cv.classList.remove('is-panning');
    if(state.deferredPan&&state.view==='flow')renderFlow();
    state.deferredPan=false;
  }
  for(const event of ['pointerup','pointercancel','lostpointercapture'])cv.addEventListener(event,stopPan);
  document.getElementById('zoomInBtn').onclick=()=>zoomCanvas(1.18);
  document.getElementById('zoomOutBtn').onclick=()=>zoomCanvas(1/1.18);
  document.getElementById('fitViewBtn').onclick=fitCanvasToView;
  document.getElementById('readableBtn').onclick=()=>resetReadable();
  document.getElementById('undoView').onclick=undoCanvas;
  document.getElementById('foldDone').onclick=()=>{
    saveCanvas();state.foldDone=!state.foldDone;renderCanvasFlow(currentGraph());resetReadable(false);
  };
  cv.addEventListener('focusin',e=>{
    const p=atlas?.pos.get(e.target.dataset.id);
    if(!p||!e.target.matches(':focus-visible'))return;
    const y=p.y*state.scale+state.ty,x=p.x*state.scale+state.tx;
    // Preserve manual zoom and partially visible cards. Only scroll a
    // keyboard destination into reach if its centre is outside the viewport.
    const midX=x+p.w*state.scale/2,midY=y+p.h*state.scale/2;
    if(midX<0||midX>cv.clientWidth||midY<0||midY>cv.clientHeight){
      saveCanvas();state.manualCanvas=true;
      if(midX<0||midX>cv.clientWidth)state.tx+=cv.clientWidth/2-midX;
      if(midY<0||midY>cv.clientHeight)state.ty+=cv.clientHeight/2-midY;
      applyCanvasTransform();
    }
  });
  document.getElementById('cflowWrap').addEventListener('keydown',e=>{
    if(e.altKey||e.ctrlKey||e.metaKey)return;
    const move={ArrowUp:[0,56],ArrowDown:[0,-56],ArrowLeft:[56,0],ArrowRight:[-56,0]}[e.key];
    if(e.key==='Escape'&&!document.getElementById('inspector').hidden)closeInspector();
    else if(e.key==='Escape')undoCanvas();
    else if(move&&cv.contains(e.target)){
      state.manualCanvas=true;state.tx+=move[0];state.ty+=move[1];applyCanvasTransform();
    }else if(e.key==='0'||e.key==='Home')resetReadable();
    else if(e.key==='f'||e.key==='F')fitCanvasToView();
    else if(['+','=','-'].includes(e.key))zoomCanvas(e.key==='-'?1/1.18:1.18);
    else if(e.key==='Enter'&&e.target.dataset.id){
      e.target.click();document.getElementById('inspCloseBtn')?.focus({preventScroll:true});
    }else return;
    e.preventDefault();
  });

  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if (ev.source!==document.getElementById('hudchatFrame')?.contentWindow || state.view!=='hudchat') return;
    if (msg.type === 'hudchat-active-task'){
      studio?.sendLocation(msg.id);
      autoOpened=true;
      if (typeof msg.id !== 'string' || !msg.id) return;
      state.scopeChosen = true;
      state.selectedSession=msg.isTask ? '' : msg.id;
      const matches=state.data?.tasks?.filter(t=>msg.isTask?t.id===msg.id:t.sources?.includes(msg.id));
      const id=matches?.length===1 ? matches[0].id : 'live';
      if(id!==state.scope) {state.scopeRev=0;state.scope=id;state.activeGraph=null;state._didFitCanvas=false;transport.send({type:'setScope',scope:id});}
      mountGoals();
    }else if (msg.type === 'hudchat-open-flow') {
      pushPosition();
      if (typeof msg.id === 'string' && state.data?.tasks?.some(t=>t.id===msg.id)) {
        state.scopeChosen = true;
        state.selectedSession = '';
        state.scopeRev = 0;
        state.activeGraph = null;
        state.scope = msg.id;
        transport.send({ type: 'setScope', scope: msg.id });
      }
      setView('flow');
    } else if (msg.type === 'hudchat-theme') {
      state.theme = msg.dark ? 'dark' : 'light';
      safeSet('hud_v3_theme', state.theme);
      applyPrefs();
    } else if (msg.type === 'hudchat-motion') {
      if (!['on','off','auto'].includes(msg.motion) || state.motion === msg.motion) return;
      state.motion = msg.motion;
      safeSet('hud_v3_motion', state.motion);
      transport.send({type:'updatePref',patch:{motion:state.motion}});
      applyPrefs();
    } else if (msg.type === 'hudchat-copy') {
      navigator.clipboard?.writeText(msg.text || '').catch(() => {});
    }
  });

  document.addEventListener('click', (e) => {
    const pop = document.getElementById('settingsPopover');
    if (state.settingsOpen && pop && !e.composedPath().includes(pop) && !e.target.closest('#settingsBtn')) {
      state.settingsOpen = false; pop.hidden = true;
    }
  });

  let resizeFrame=0,lastNarrow;
  window.addEventListener('resize', () => {
    if(resizeFrame)return;
    resizeFrame=requestAnimationFrame(()=>{
      resizeFrame=0;updateSegThumb();scheduleMeter();
      if(state.view!=='flow')return;
      const narrow=(document.getElementById('vflowStage')?.clientWidth||innerWidth)<=640;
      if(state.flowLayout==='vertical'&&narrow===lastNarrow)renderVerticalEdges();
      else renderFlow();
      lastNarrow=narrow;
    });
  });

  sysDarkMQ?.addEventListener?.('change', ()=>{applyPrefs();paintActive()});
  reducedMQ?.addEventListener?.('change', applyPrefs);
  if (navigator.getBattery) {
    navigator.getBattery().then((bat) => {
      const sync = () => { state.powerAC = bat.charging===true && state.data?.onAC===true; applyPrefs(); };
      sync(); bat.addEventListener('chargingchange', sync);
    }).catch(() => {});
  }

  // Each transition is a projection of a stored event. No synthetic progress.
  function phaseOf(e) {
    if(e.waitsForUser)return ['attention','待你决定'];
    const s=e.state;
    if(['uncertain','unknown','cancelled','held','failed','refused','blocked','waiting'].includes(s))
      return ['attention',e.stateLabel||'待核对'];
    if(s==='verified'||s==='approved_result')return ['done','已验收'];
    if(e.replyVerified)return ['record','已核对回信'];
    if(s==='completed')return ['done','已完成'];
    if(['started','running','working'].includes(s))return ['running',s==='started'?'已启动':'执行中'];
    return ['record',({queued:'已入队',sent:'已发出',dispatched:'已派发',delivered:'已送达',received:'已收到',
      accepted:'已接单',draft:'已回稿',replied:'已回复',answered:'已处理',kept:'已留存'})[s]||e.stateLabel||'待核对'];
  }
  function exchangeRail(e) {
    const seen=[];
    for(const ev of [...(e.events||[]),e]){
      const [kind,label]=phaseOf(ev);
      if(seen.at(-1)?.label!==label)seen.push({kind,label});
    }
    return '<div class="studio-rail" aria-label="已记录的状态">'+seen.slice(-8).map(({kind,label})=>'<span class="'+kind+'">'+esc(label)+'</span>').join('<i aria-hidden="true">›</i>')+'</div>';
  }
  // Positions depend on relationships and stable IDs, never simulated work.
  const orbitCamera=new Map();
  function switchMap(next){
    orbitCamera.set(state.flowLayout,{scale:state.scale,tx:state.tx,ty:state.ty,manualCanvas:state.manualCanvas,_didFitCanvas:state._didFitCanvas,scope:state.scope});
    const saved=orbitCamera.get(next);
    if(saved&&saved.scope===state.scope)Object.assign(state,saved);
    else Object.assign(state,{manualCanvas:false,_didFitCanvas:false,scale:1,tx:0,ty:0});
    state.flowLayout=next;state.cameraHistory=[];safeSet('hud-layout',next);
    applyCanvasTransform(false);
  }
  function orbitMap(g,width,base){
    const all=[...base.pos.values()];
    if(!all.length)return base;
    const by=new Map(all.map(x=>[x.n.id,x])),children=new Map(),parents=new Set();
    for(const e of base.edges){
      if(e.kind==='reply')continue;
      parents.add(e.to);
      if(!children.has(e.from))children.set(e.from,[]);
      children.get(e.from).push(e.to);
    }
    const central=by.get('alma:'+state.data?.currentThreadId)||all.find(v=>!parents.has(v.n.id))||all[0];
    const pos=new Map(), rings=[],used=new Set([central.n.id]);
    let frontier=[central.n.id], radius=0;
    while(used.size<all.length){
      const layer=[];
      for(const id of frontier)for(const k of children.get(id)||[]){
        if(by.has(k)&&!used.has(k)){layer.push(k);used.add(k)}
      }
      if(!layer.length)for(const k of by.keys())if(!used.has(k)){layer.push(k);used.add(k)}
      frontier=layer;
      layer.sort((a,b)=>(by.get(a).n.leadNo||0)-(by.get(b).n.leadNo||0)||a.localeCompare(b));
      let at=0;
      while(at<layer.length){
        radius+=228;
        const ids=layer.slice(at,at+Math.floor(2*Math.PI*radius/228));
        at+=ids.length;rings.push({ids,radius});
      }
    }
    const cx=Math.max(width/2,radius+122),cy=radius+84;
    const put=(id,x,y,root=false)=>pos.set(id,{...by.get(id),x:x-88,y:y-48,w:176,h:96,root});
    put(central.n.id,cx,cy,true);
    for(const ring of rings)ring.ids.forEach((id,i)=>{
      const a=2*Math.PI*i/ring.ids.length-Math.PI/2;
      put(id,cx+ring.radius*Math.cos(a),cy+ring.radius*Math.sin(a));
    });
    return {...base,width:cx*2,height:cy*2,pos,rings,cx,cy};
  }
  function orbitPath(a,b,reply){
    const x=a.x+a.w/2,y=a.y+a.h/2,dx=b.x+b.w/2-x,dy=b.y+b.h/2-y;
    const k=1/Math.max(Math.abs(dx)/(a.w/2+4),Math.abs(dy)/(a.h/2+4));
    const m=(reply?28:12)/Math.hypot(dx,dy);
    return 'M'+(x+dx*k)+' '+(y+dy*k)+' Q'+(x+dx/2-dy*m)+' '+(y+dy/2+dx*m)+' '+(x+dx*(1-k))+' '+(y+dy*(1-k));
  }
  function installNavigator(){
    const $=id=>document.getElementById(id), create=(tag,p,text,cls)=>{
      const el=document.createElement(tag);if(cls)el.className=cls;
      el.textContent=text||'';p.appendChild(el);return el;
    };
    const titles={hudchat:'会话',flow:'思维流',tree:'时间树',stats:'用量统计',legion:'军团',goals:'目标工作簿'};
    const opener=create('button',document.querySelector('.topbar-left'),'⌘ K','hq-launch');
    opener.title='工作台目录 · ⌘ K';opener.setAttribute('aria-label','工作台目录');
    const dialog=create('dialog',document.body,'','hq-nav');
    dialog.setAttribute('aria-label','工作台目录');
    const top=create('div',dialog,'','hq-row');
    create('strong',top,'工作台目录');
    const close=create('button',top,'关闭  Esc');close.onclick=()=>dialog.close();
    const search=create('input',dialog);search.placeholder='搜索功能、模型、任务和成果';search.type='search';
    const list=create('div',dialog,'','hq-list');
    const read=key=>{try{return JSON.parse(safeGet(key,'[]')).filter(v=>views.includes(v))}catch{return []}};
    const pins=read('hud.pins'),recent=read('hud.recent'),places=new Map();
    let keys=[],index=0;
    function choose(v){
      if(dialog.open)dialog.close();
      if(v===state.view)return;
      pushPosition();
      setView(v);
    }
    function draw(){
      list.replaceChildren();keys=[];index=0;
      const q=search.value.trim().toLowerCase();
      const pick=(title,detail,action,v)=>{
        if(!String(title+' '+detail).toLowerCase().includes(q)||keys.length>=50)return;
        const row=create('div',list,'','hq-row');
        const btn=create('button',row,'','hq-dest');keys.push(btn);
        create('b',btn,title);create('small',btn,detail);
        btn.onclick=()=>{dialog.close();action()};
        if(v){
          const star=create('button',row,pins.includes(v)?'★':'☆');
          star.setAttribute('aria-label','固定 '+title);star.setAttribute('aria-pressed',String(pins.includes(v)));
          star.onclick=()=>{const i=pins.indexOf(v);if(i<0)pins.unshift(v);else pins.splice(i,1);safeSet('hud.pins',JSON.stringify(pins));draw();search.focus()};
        }
      };
      const g=currentGraph();
      const details={flow:g.nodes.length+' 个节点',tree:(state.data?.exchanges||[]).length+' 条互发记录',hudchat:(state.data?.tasks||[]).length+' 个任务组',stats:fmtCompact(g.totalTokens||0)+' tok',legion:'成员与分工',goals:'目标、约束与验收'};
      for(const v of new Set([...pins,...recent,...views]))pick(titles[v],(recent.includes(v)?'最近 · ':'')+details[v]+' · ⌥'+(views.indexOf(v)+1),()=>choose(v),v);
      pick('星轨视图','按任务关系展开',()=>{choose('flow');$('layout-orbit')?.click()});
      for(const n of g.nodes.slice(0,300)){
        pick(briefIdentity(n),[n.actionTitle,n.statusLabel].filter(Boolean).join(' · '),()=>{pushPosition();studio.jumpMember(n.id)});
        if(n.artifact&&n.artifact!=='—')pick('关联 · '+n.artifact,briefIdentity(n),()=>{pushPosition();jumpToTree(n.id)});
      }
      for(const t of state.data?.tasks||[])pick(t.title||t.id,'任务组',()=>jumpToHudChat({taskId:t.id}));
      if(!keys.length)create('p',list,'没有匹配记录');
      keys[0]?.classList.add('current');
    }
    function show(){if(dialog.open){dialog.close();return}search.value='';draw();dialog.showModal();search.focus()}
    opener.onclick=show;search.oninput=draw;
    dialog.onclose=()=>{list.replaceChildren();keys=[];opener.focus({preventScroll:true})};
    search.onkeydown=e=>{
      if(e.isComposing||!keys.length)return;
      if(e.key==='Enter'){e.preventDefault();keys[index].click();return}
      if(!['ArrowUp','ArrowDown'].includes(e.key))return;
      e.preventDefault();keys[index].classList.remove('current');
      index=(index+(e.key==='ArrowDown'?1:-1)+keys.length)%keys.length;
      keys[index].classList.add('current');keys[index].scrollIntoView({block:'nearest'});
    };
    document.addEventListener('keydown',e=>{
      if(e.defaultPrevented||e.isComposing||e.repeat)return;
      if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();show();return}
      if(dialog.open||e.target.closest?.('input,textarea,select,[contenteditable]'))return;
      if(e.altKey&&/^Digit[1-6]$/.test(e.code)){e.preventDefault();choose(views[Number(e.code.slice(-1))-1])}
      if(e.key==='Escape'&&!dialog.open&&returns.length&&!state.replaying&&!state.settingsOpen&&!state.selectedId)$('navBack').click();
    });
    function leave(v){
      const panel=$('pane-'+state.view);
      if(panel)places.set(state.view,[...panel.querySelectorAll('[id]')].filter(el=>el.scrollTop||el.scrollLeft).slice(0,12).map(el=>[el.id,el.scrollTop,el.scrollLeft]));
      const i=recent.indexOf(v);if(i>=0)recent.splice(i,1);recent.unshift(v);recent.length=Math.min(3,recent.length);safeSet('hud.recent',JSON.stringify(recent));
    }
    let transition;
    function enter(v,restore){
      const pane=$('pane-'+v);if(!pane)return;
      transition?.cancel();transition=null;
      if(restore)for(const [id,y,x] of places.get(v)||[]){const el=$(id);if(el&&pane.contains(el)){el.scrollTop=y;el.scrollLeft=x}}
      if(effectivePower()==='ac'&&!document.hidden&&document.body.dataset.focus==='focus'&&pane.animate)
        transition=pane.animate([{opacity:.58,transform:'translateY(5px) scale(.993)'},{opacity:1,transform:'none'}],{duration:210,easing:'cubic-bezier(.2,.76,.24,1)'});
    }
    return {show,leave,enter,stop(){transition?.cancel();transition=null}};
  }

  function initStudio(){
    const $=id=>document.getElementById(id), flow=$('pane-flow'), scroll=$('treeScroll');
    const active=()=>!document.hidden&&document.body.dataset.focus==='focus';
    const motion=()=>active()&&effectivePower()==='ac';
    const selector='.vnode[data-id],#nodeLayer .branch[data-id]';
    let hover='',pinned='',graph,sketch='',timer,tipTimer,unread=0,treeKey='',baseline=null,phaseKey='',lastEvent='',audio;
    const make=(tag,cls,where)=>{const x=document.createElement(tag);x.className=cls;where.appendChild(x);return x};
    const banner=make('div','studio-banner',flow);banner.hidden=true;
    const hint=make('button','studio-guide',document.body);hint.hidden=true;
    const news=make('button','studio-news',scroll.parentElement);news.hidden=true;
    const dust=make('div','studio-dust',flow.querySelector('.flow-body'));dust.setAttribute('aria-hidden','true');
    document.body.classList.toggle('studio-mini',!!BOOT.mini);
    let sound=safeGet('hud_sound','off')==='on', ambience=safeGet('hud_ambience','on')!=='off';
    const tips={flow:'悬停看上下游 · 单击展开 · 双击回到会话',tree:'展开分支看细节 · 有新进展时点提示定位',hudchat:'选择会话阅读 · 可从思维流返回原文',stats:'选择模型，查看用量变化',goals:'展开目标查看进度和验收条件',legion:'选择一位成员，查看职责'};
    function learn(v){
      clearTimeout(tipTimer);hint.hidden=true;
      if(!v||safeGet('studio_seen_'+v,'')||BOOT.mini)return;
      hint.textContent=tips[v]+'  ×';hint.hidden=false;
      const finish=()=>{safeSet('studio_seen_'+v,'1');hint.hidden=true};
      hint.onclick=finish;tipTimer=setTimeout(finish,5800);
    }
    function chime(){
      if(!sound||!motion()||audio?.state!=='running')return;
      const tone=audio.createOscillator(),gain=audio.createGain(),t=audio.currentTime;
      tone.frequency.value=620;gain.gain.value=.018;gain.gain.exponentialRampToValueAtTime(.0001,t+.1);
      tone.connect(gain);gain.connect(audio.destination);tone.start();tone.stop(t+.11);
    }
    function refresh(){
      const go=motion()&&state.view==='flow';
      if(!go){
        navigatorHUD?.stop();clearTimeout(timer);hover='';paint();
        flow.querySelectorAll('.hq-seed').forEach(x=>x.remove());
        flow.querySelectorAll('[data-moving]').forEach(x=>{x.getAnimations?.().forEach(a=>a.cancel());delete x.dataset.moving});
      }
      if(!active()&&audio?.state==='running')void audio.suspend().catch(()=>{});
      if(active()&&sound&&motion()&&audio?.state==='suspended')void audio.resume().catch(()=>{});
      document.body.classList.toggle('studio-still',!motion());
      const svg=$('vflowEdgeLayer');
      if(go&&state.flowLayout==='vertical')svg?.unpauseAnimations?.();else svg?.pauseAnimations?.();
      const empty=go&&ambience&&graph&&!graph.nodes.length&&!state.replaying;
      if(empty&&!dust.childNodes.length){
        for(let i=0;i<20;i++){const p=make('i','',dust);p.style.cssText='left:'+(25+i*2.55)+'%;top:'+(34+Math.sin(i*.42)*5)+'%;animation-delay:'+(-i*.29)+'s'}
      }else if(!empty&&dust.childNodes.length)dust.replaceChildren();
      if(!active()&&state.replaying){clearTimeout(state.replayTimer);state.replayTimer=null;toggle.textContent='继续'}
      if(!go)flow.querySelectorAll('.studio-arrive,.studio-transfer').forEach(x=>x.classList.remove('studio-arrive','studio-transfer'));
    }
    function paint(){
      const id=hover||pinned;
      const host=state.flowLayout==='vertical'?$('vflowStage'):$('canvasWorld');
      if(!host)return;
      const nodes=host.querySelectorAll(selector);
      const hit=id&&[...nodes].some(el=>el.dataset.id===id);
      const up=new Set(),down=new Set();
      for(const e of host.querySelectorAll('.edge-group[data-from],.route[data-from]')){
        const {from,to}=e.dataset;
        if(hit&&to===id)up.add(from);
        if(hit&&from===id)down.add(to);
        e.classList.toggle('studio-up',!!hit&&to===id);e.classList.toggle('studio-down',!!hit&&from===id);
        e.classList.toggle('studio-away',!!hit&&from!==id&&to!==id);
      }
      for(const el of nodes){
        const k=el.dataset.id;
        el.classList.toggle('studio-hot',!!hit&&k===id);
        el.classList.toggle('studio-up',up.has(k));el.classList.toggle('studio-down',down.has(k));
        el.classList.toggle('studio-away',!!hit&&k!==id&&!up.has(k)&&!down.has(k));
      }
      const n=hit&&graph?.nodes.find(n=>n.id===id);
      if(n)hint.hidden=true;
      banner.hidden=!n;
      if(n)banner.textContent=[briefIdentity(n),n.statusLabel,n.durationLabel,'上游 '+up.size+' · 下游 '+down.size,n.actionTitle].filter(Boolean).join('  ·  ');
    }
    function clear(){hover=pinned='';clearTimeout(timer);paint()}
    function preview(el,delay){
      clearTimeout(timer);
      if(!el){hover='';paint();return}
      timer=setTimeout(()=>{if(el.isConnected){hover=el.dataset.id;paint()}},delay);
    }
    for(const [type,enter] of [['pointerover',true],['pointerout',false],['focusin',true],['focusout',false]]){
      flow.addEventListener(type,e=>{
        const el=e.target.closest(selector);if(!el||el.contains(e.relatedTarget))return;
        preview(enter?el:null,type==='focusin'?0:140);
      });
    }
    flow.addEventListener('click',e=>{
      const el=e.target.closest(selector);
      if(el&&!e.target.closest('.vnode-expand')){pinned=el.dataset.id;paint();hint.hidden=true}
      else if(e.target.id==='inspCloseBtn'||e.target.closest('#inspCloseBtn')||e.target.id==='canvasViewport')clear();
    });
    function locate(id){
      const n=graph?.nodes.find(x=>x.id===id);if(!n)return;
      jumpToHudChat({sessionId:n.sessionId||n.id,taskId:n.taskId||'',eventId:n.eventId||''});
    }
    flow.addEventListener('dblclick',e=>{const el=e.target.closest(selector);if(el&&!e.target.closest('.vnode-expand'))locate(el.dataset.id)});
    flow.addEventListener('keydown',e=>{
      const el=e.target.closest(selector);
      if(e.key==='Escape'){clear();if(state.replaying){pauseReplay();renderFlow()}return}
      if(!el||e.target.closest('.vnode-expand'))return;
      if(e.key==='Enter'&&(e.metaKey||e.ctrlKey)){e.preventDefault();locate(el.dataset.id);return}
      if(!['ArrowDown','ArrowUp','ArrowRight','ArrowLeft'].includes(e.key))return;
      const id=el.dataset.id, forward=['ArrowDown','ArrowRight'].includes(e.key);
      const cards=[...el.parentElement.closest('#canvasWorld,#vflowStage').querySelectorAll(selector)];
      const edge=graph.edges.find(x=>forward?x.from===id:x.to===id);
      const dest=cards.find(x=>x.dataset.id===(forward?edge?.to:edge?.from))||cards[cards.indexOf(el)+(forward?1:-1)];
      if(dest){
        e.preventDefault();e.stopPropagation();(dest.querySelector('.vnode-head')||dest).focus({preventScroll:true});
        if(state.flowLayout!=='vertical')focusCanvasStage('',dest.dataset.id);
        else dest.scrollIntoView({block:'nearest',behavior:motion()?'smooth':'instant'});
      }
    },true);
    const slider=make('input','studio-scrub',$('replayHud'));
    slider.type='range';slider.min='1';slider.setAttribute('aria-label','浏览回放步骤');
    const toggle=make('button','studio-play',$('replayHud'));toggle.textContent='暂停';
    let resume;
    toggle.onclick=()=>{
      if(!state.replaying)return;
      if(state.replayTimer!==null){clearTimeout(state.replayTimer);state.replayTimer=null;toggle.textContent='继续'}
      else {toggle.textContent='暂停';resume?.()}
    };
    slider.oninput=()=>{
      clearTimeout(state.replayTimer);state.replayTimer=null;state.replayStep=Number(slider.value);
      toggle.textContent='继续';resume?.(true);
    };
    function frame(tick,max){resume=tick;slider.max=String(max);slider.value=String(state.replayStep)}
    function graphUpdate(g){
      if(!g.nodes.length)pinned=hover='';
      const k=state.scope+'|'+state.flowLayout;
      if(sketch!==k)graph=null;
      if(sketch!==k){clear();sketch=k;phaseKey='';lastEvent=''}
      const previous=sketch===k?graph:null;
      graph=g;
      const focus=g.nodes.find(n=>n.status==='blocked'||n.status==='waiting')||g.nodes.find(n=>n.status==='running');
      flow.style.setProperty('--hq-active',focus?mapTint(focus):'var(--accent)');
      if(previous&&motion()&&!state.replaying){
        const old=new Map(previous.nodes.map(n=>[n.id,n]));
        let budget=3;
        for(const n of g.nodes){
          const pre=old.get(n.id);if(!pre||!budget||pre.status===n.status)continue;
          const node=flow.querySelector((state.flowLayout==='vertical'?'.vnode':'.branch')+'[data-id="'+CSS.escape(n.id)+'"]');
          if(!node||node.querySelector('.hq-seed'))continue;
          budget--;node.classList.add('studio-arrive');
          const target=node.querySelector('.vnode-head')||node;
          for(let j=0;j<6;j++){
            const dot=make('i','hq-seed',target);dot.setAttribute('aria-hidden','true');
            dot.style.setProperty('--x',Math.cos(j*Math.PI/3)*65+'px');dot.style.setProperty('--y',Math.sin(j*Math.PI/3)*34+'px');
            dot.style.animationDirection=isDoneStatus(n.status)?'normal':'reverse';
            dot.onanimationend=dot.onanimationcancel=()=>dot.remove();
          }
        }
      }
      const ex=(state.data?.exchanges||[]).find(x=>state.scope==='live'||x.taskId===state.scope);
      const signature=ex&&[ex.id,ex.state,ex.replyVerified,ex.answered,ex.waitsForUser].join('|');
      if(!state.replaying&&signature&&phaseKey!==signature){
        if(phaseKey&&motion()){
          const ids=[ex.from?.sessionId,ex.to?.sessionId];
          if(ids.every(Boolean))for(const edge of flow.querySelectorAll('g[data-from]')){
            if(edge.dataset.from===ids[0]&&edge.dataset.to===ids[1])edge.classList.add('studio-transfer');
          }
          for(const el of flow.querySelectorAll(selector)){
            if(ids.includes(el.dataset.id))el.classList.add('studio-arrive');
          }
          if(ex.replyVerified||ex.waitsForUser)chime();
        }
        phaseKey=signature;
      }
      if(ex&&!state.replaying){
        const label=phaseOf(ex)[1];
        const info=[ex.from?.shortModel||ex.from?.modelName,ex.to?.shortModel||ex.to?.modelName].filter(Boolean).join(' → ');
        const msg=info+' · '+label;
        if(lastEvent!==msg){eventBtn.textContent=msg;lastEvent=msg}
        eventBtn.onclick=()=>{pushPosition();jumpToTree('ex:'+ex.id)};
      }
      eventBtn.hidden=!ex||state.replaying;
      refresh();paint();
    }
    const eventBtn=make('button','studio-event',flow);eventBtn.hidden=true;eventBtn.setAttribute('aria-live','polite');
    flow.insertBefore(eventBtn,$('replayHud'));
    flow.addEventListener('animationend',e=>{if(e.animationName==='studio-arrive'||e.animationName==='studio-transfer')e.target.classList.remove(e.animationName)});
    function reset(){unread=0;news.hidden=true}
    function tree(items,key,live){
      const next=new Map(items.slice(0,512).map(i=>[i.id,i.stateGroup+'|'+(i.ex?.state||i.node?.statusLabel||'')]));
      if(treeKey!==key||!live||!baseline||scroll.scrollTop<=5)reset();
      else{
        let latest=null;
        for(const i of items.slice(0,512)){
          if((baseline.has(i.id)&&baseline.get(i.id)!==next.get(i.id))||(!baseline.has(i.id)&&i.tsMs>lastTime)){
            unread++;if(!latest||i.tsMs>latest.tsMs)latest=i;
          }
        }
        if(latest){
          news.hidden=false;news.textContent=unread+' 条新进展 ↑';
          news.onclick=()=>{reset();pushPosition();jumpToTree(latest.id)};
        }
      }
      baseline=next;treeKey=key;lastTime=items.reduce((v,x)=>Math.max(v,x.tsMs||0),0);
    }
    let lastTime=0;
    scroll.addEventListener('scroll',()=>{if(scroll.scrollTop<=5)reset()},{passive:true});
    function prefs(pop){
      const box=pop.querySelector('[data-pmo]')?.closest('.pop-section');if(!box)return;
      for(const [name,key,get,set] of [
        ['空闲光点','hud_ambience',()=>ambience,v=>ambience=v],
        ['提示音','hud_sound',()=>sound,v=>sound=v]
      ]){
        const btn=make('button','studio-option',box);
        const sync=()=>{btn.textContent=name+' · '+(get()?'开启':'关闭');btn.setAttribute('aria-pressed',String(get()))};
        sync();btn.onclick=()=>{
          set(!get());safeSet(key,get()?'on':'off');sync();refresh();
          if(key==='hud_sound'&&sound&&motion()&&window.AudioContext){
            audio ||= new AudioContext();audio.resume().then(chime).catch(()=>{});
          }else if(!sound&&audio){audio.close().catch(()=>{});audio=null}
        };
      }
    }
    window.addEventListener('pagehide',()=>{clearTimeout(timer);clearTimeout(tipTimer);audio?.close().catch(()=>{});audio=null});
    const share=typeof BroadcastChannel==='function' && BOOT.mode==='http' && BOOT.token
        ? new BroadcastChannel('hud-location-'+BOOT.token.slice(-16)) : null;
    const link=make('button','studio-link',document.body);link.hidden=true;
    let lastId='';
    function sendLocation(id){
      if(!share||!id||typeof id!=='string'||id.length>110)return;
      lastId=id;link.hidden=true;share.postMessage({id,mini:!!BOOT.mini});
    }
    if(share)share.onmessage=({data})=>{
      if(data?.dock && !BOOT.mini && !data.id){setView('flow');return}
      if(!data||typeof data.id!=='string'||data.id===lastId||data.mini===!!BOOT.mini)return;
      if(!/^[a-zA-Z0-9:_-]{1,110}$/.test(data.id))return;
      const id=data.id;
      link.textContent=BOOT.mini?'查看主窗所选 ↗':'查看小窗所选 ↗';link.hidden=false;
      link.onclick=()=>{link.hidden=true;lastId=id;jumpToHudChat(id.startsWith('task:')?{taskId:id}:{sessionId:id})};
    };
    window.addEventListener('pagehide',()=>share?.close());
    if(BOOT.mini&&share){
      const dock=make('button','hq-dock',document.querySelector('.topbar-right'));dock.textContent='联看';dock.title='同步当前定位并查看思维流';
      dock.onclick=()=>{if(lastId)sendLocation(lastId);if(share)share.postMessage({dock:true,mini:true,id:lastId});setView('flow')};
    }
    function jumpMember(id){
      state.scope='live';state.activeGraph=state.data?.graph||null;state.statusFilter='all';state.filterModelKey=null;
      setView('flow');
      const n=graph?.nodes.find(x=>x.id===id||x.sessionId===id);
      if(!n)return;
      state.selectedId=pinned=n.id;state.foldDone=false;renderFlow();
      if(state.flowLayout!=='vertical'){focusCanvasStage('',n.id);renderInspector(n.id)}
      else flow.querySelector('.vnode[data-id="'+CSS.escape(n.id)+'"]')?.scrollIntoView({block:'center',behavior:motion()?'smooth':'instant'});
    }
    learn(state.view);
    return {graphUpdate,paint,refresh,tree,prefs,frame,clear,sendLocation,jumpMember,view(v){clear();learn(v);refresh()},start(){toggle.textContent='暂停'}};
  }

  studio=initStudio();navigatorHUD=installNavigator();
  // Expose minimal read-only debug hook for Playwright verification
  window.__HUD_DEBUG__ = { setView, getState: () => ({ view: state.view, power: effectivePower(), statsAgent: state.statsAgent, hasStats: Boolean(state.statsData), graphNodes: currentGraph().nodes.length }) };

  applyPrefs();
  syncChatVisibility();
  renderAll();
  if (transport.isPanel) window.alma.onMessage(onMessage);
  transport.send({ type: 'ready' });
  requestAnimationFrame(updateSegThumb);
})();
