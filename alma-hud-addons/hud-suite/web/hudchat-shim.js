/* ==========================================================================
 * Embedded Original HUDChat Native WebKit Shim v3.0
 * - Maps window.webkit.messageHandlers.hud.postMessage({ op, key }) to /api/hudchat
 * - Removes retired coordinator label/avatar references completely
 * - Upgrades real-time group-chat auto-refresh with scroll anchor preservation
 * - Deduplicates legacy static 7-field shared context using Alma live native context
 * ========================================================================== */
(function () {
  'use strict';

  const SHIM = window.__HUDCHAT_SHIM__ || { token: '', palette: 'linen', theme: 'auto', motion: 'auto', mini: false };
  const TOKEN = SHIM.token || '';
  const tokQ = encodeURIComponent(TOKEN);
  const EXCLUDED_RE = /协调员|dot[-_\s]?coordinator|\bcoordinator\b/i;

  function apiPost(body) {
    return fetch('/api/hudchat?token=' + tokQ, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + TOKEN,
      },
      body: JSON.stringify(body),
    }).then((r) => r.json());
  }

  function apiGet(path) {
    const sep = path.includes('?') ? '&' : '?';
    return fetch(path + sep + 'token=' + tokQ, {
      headers: { Authorization: 'Bearer ' + TOKEN },
    }).then((r) => r.json());
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    }[c]));
  }

  const sysDark = window.matchMedia?.('(prefers-color-scheme: dark)');
  const sysReduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  let railAnimation = null;

  function applyPrefs() {
    if (!document.body) return;
    const { palette = 'linen', theme = 'auto', motion = 'auto', onAC } = SHIM;
    const isDark = theme === 'dark' || (theme === 'auto' && Boolean(sysDark?.matches));
    const enabled = motion !== 'off';
    const plugged = onAC === true;
    const reduced = Boolean(sysReduced?.matches);
    const enhanced = enabled && plugged && !reduced;
    document.body.dataset.palette = palette;
    document.body.dataset.theme = isDark ? 'dark' : 'light';
    document.body.dataset.power = enhanced ? 'ac' : 'battery';
    if (typeof window.theme === 'function') window.theme(isDark);
    else document.body.classList.toggle('dark', isDark);

    window.setDesktopPower?.({
      ac: plugged,
      enabled,
      glass: enhanced,
      reduced,
      size: Number(localStorage.getItem('hud-text')) || 15.5,
    });
    if (document.body.classList.contains('mini')) {
      window.setMiniPower?.({ motion: enhanced, glass: enhanced });
    }
    if (!enhanced) {
      railAnimation?.cancel();
      document.getAnimations?.().forEach((animation) => animation.cancel());
    }
  }

  sysDark?.addEventListener?.('change', applyPrefs);
  sysReduced?.addEventListener?.('change', applyPrefs);

  // Intercept original Swift WKScriptMessageHandler bridge BEFORE chat.js executes
  // Keep only a short-lived, same-view read. Never persist discussion bodies.
  const recent=new Map(), pendingLoads=new Set();
  let warmTimer=0,warmRequest=null,revision=0;
  const fingerprint=g=>JSON.stringify([g.id,g.ts,g.boardStamp,g.eventStamp,g.sources,g.aliases]);
  const privatePane=()=>!paneActive||document.hidden||document.body?.matches('.locked,.protected');
  function clearRooms(){clearTimeout(warmTimer);recent.clear();warmRequest=null;revision++}
  window.hudStopWarm=()=>clearTimeout(warmTimer);
  window.hudCheckRooms=list=>{
    for(const [k,v] of recent){
      const record=list.find(g=>g.id===k)
      if(!record||fingerprint(record)!==v.stamp)recent.delete(k)
    }
  };
  function rememberRoom(res,at){
    if(at!==revision||privatePane()||!res?.task?.autoGrouped||res.messages?.some(m=>m.privateNote))return
    const k=res.task.id;
    const text=JSON.stringify(res);
    if(text.length>4000000)return;
    recent.delete(k);
    const entry={stamp:fingerprint(res.task),text,until:Date.now()+12000};
    recent.set(k,entry);
    while(recent.size>2)recent.delete(recent.keys().next().value);
    setTimeout(()=>{if(recent.get(k)===entry)recent.delete(k)},12050);
  }
  window.hudWarmRoom=g=>{
    clearTimeout(warmTimer);
    if(!g?.autoGrouped||privatePane()||g.id===current?.id||recent.has(g.id)||pendingLoads.has(g.id))return
    warmTimer=setTimeout(()=>{
      if(privatePane()||warmRequest||pendingLoads.has(g.id)||g.id===current?.id||recent.has(g.id))return
      const at=revision,task=g.id;
      const item=warmRequest={key:task,request:apiPost({op:'load',key:task}).catch(()=>null)};
      item.request.then(res=>{
        if(warmRequest!==item)return;
        warmRequest=null;
        if(res?.task&&fingerprint(g)===fingerprint(res.task))rememberRoom(res,at)
      });
    },140);
  };
  document.addEventListener('visibilitychange',()=>{if(document.hidden)clearRooms()});
  document.addEventListener('click',e=>{if(e.target.closest?.('#privacy,#refresh'))clearRooms()},true);
  window.addEventListener('pagehide',clearRooms);
  let preload=null, presentedRoom='';
  window.hudInitialRoom=()=>!userInteracted && preload?.key;
  function roomRead(op,key){
    if(op==='load'&&key.startsWith('task:')&&key!=='task:list'&&!privatePane()){
      const entry=recent.get(key);
      if(entry&&entry.until>Date.now()&&current?.id===key&&fingerprint(current)===entry.stamp){
        recent.delete(key);return Promise.resolve(JSON.parse(entry.text))
      }
      if(warmRequest?.key===key){
        const read=warmRequest.request;warmRequest=null;
        return read.then(d=>d?.task?.id===key?d:apiPost({op,key}));
      }
    }
    if(op==='load' && key===preload?.key){
      const request=preload.request;preload=null;
      return request.then(res=>res && !res.error?res:apiPost({op,key}));
    }
    return apiPost({op,key});
  }
  window.webkit = {
    messageHandlers: {
      hud: {
        postMessage(req) {
          if (!req || typeof req !== 'object') return;
          const op = req.op;
          const key = req.key == null ? '' : String(req.key);

          if(op==='regroup')clearRooms()
          if (op === 'load' || op === 'syncList' || op === 'syncDetail' || op === 'regroup') {
            if(op==='load' && pendingLoads.has(key))return;
            if(op==='load')pendingLoads.add(key);
            const issued=revision;
            roomRead(op,key)
              .finally(()=>{if(op==='load')pendingLoads.delete(key)})
              .then((data) => {
                if (op === 'syncList' && typeof window.liveList === 'function') {
                  window.liveList(data);
                } else if (op === 'syncDetail' && typeof window.liveDetail === 'function') {
                  window.liveDetail(key, data);
                } else if (typeof window.receive === 'function') {
                  if(key===data?.task?.id)rememberRoom(data,issued);
                  window.receive(key, data, false);
                  if(key==='list' && data?.rows)preload?.present?.();
                }
              })
              .catch(() => {
                if (typeof window.receive === 'function') {
                  window.receive(key, { error: '读取本地记录失败，请点击刷新重试。' }, false);
                }
              });
            return;
          }

          if (op === 'taskNote') {
            clearRooms();
            let taskId = '';
            try { taskId = JSON.parse(key).task || ''; } catch {}
            apiPost({ op: 'taskNote', key })
              .then((res) => {
                if (typeof window.taskNoteDone === 'function') window.taskNoteDone(taskId, res);
              })
              .catch(() => {
                if (typeof window.taskNoteDone === 'function') window.taskNoteDone(taskId, { ok: false, error: '保存失败' });
              });
            return;
          }

          if (op === 'readPacket') {
            apiPost({ op: 'readPacket', key })
              .then((res) => {
                if (typeof window.packetResult === 'function') {
                  window.packetResult(key, res && res.ok ? res.content : '');
                }
              })
              .catch(() => {
                if (typeof window.packetResult === 'function') window.packetResult(key, '');
              });
            return;
          }

          if (op === 'copy') {
            if (navigator.clipboard && navigator.clipboard.writeText) {
              navigator.clipboard.writeText(key).catch(() => {});
            } else {
              window.parent?.postMessage({ type: 'hudchat-copy', text: key }, '*');
            }
            return;
          }

          if (op === 'open' || op === 'reveal') {
            apiPost({ op, key }).catch(() => {});
            return;
          }

          if (op === 'mini') {
            fetch('/api/reader',{method:'POST',headers:{Authorization:'Bearer '+TOKEN}}).catch(()=>{});
            return;
          }
          if (op === 'rail') {
            const [start, end] = key.split(',').map(Number);
            if (document.body.dataset.power !== 'ac' || !Number.isFinite(start) || !Number.isFinite(end)) return;
            railAnimation?.cancel();
            const rail = document.createElement('div');
            rail.className = 'hc-scroll-rail';
            rail.style.top = `${end}px`;
            rail.setAttribute('aria-hidden', 'true');
            document.body.append(rail);
            const animation = rail.animate(
              [{ transform: `translateY(${start - end}px)` }, { transform: 'none', opacity: 0 }],
              { duration: 250, easing: 'ease-out' }
            );
            railAnimation = animation;
            const clearRail = () => {
              rail.remove();
              if (railAnimation === animation) railAnimation = null;
            };
            animation.finished.then(clearRail, clearRail);
            return;
          }
          if(op==='font'){
            const size=Math.max(11,Math.min(25,Number(key)||15.5));
            localStorage.setItem('hud-text',String(size));window.setDesktopText?.(size);
            return;
          }

          if (op === 'paperDark') {
            window.parent?.postMessage({ type: 'hudchat-theme', dark: key === 'true' }, '*');
            return;
          }

          if (op === 'motion') {
            window.parent?.postMessage({ type: 'hudchat-motion', motion: key === 'on' ? 'on' : 'off' }, '*');
            return;
          }
        },
      },
    },
  };

  // Render deduplicated Alma live shared context card inside handover popover
  let activeCtxKey = '';
  function injectSharedContextCard(briefEl) {
    if (!briefEl || briefEl.dataset.almaDedupDone === '1') return;
    briefEl.dataset.almaDedupDone = '1';

    let taskId = '';
    try {
      if (typeof current !== 'undefined' && current && String(current.id || '').startsWith('task:')) {
        taskId = String(current.id);
      }
    } catch {}
    if (!taskId) {
      const m = briefEl.textContent.match(/task:[0-9a-f]{18}/);
      if (m) taskId = m[0];
    }

    // Hide duplicate legacy static 7-field summary & redundant local reference cards
    // while keeping seat grid, first answers, handover packet files, and dispatch history!
    const legacySelectors = [
      '.excerpt.goal', '.excerpt.keep', '.excerpt.facts', '.excerpt.open',
      '.excerpt.next', '.excerpt.decision', '.excerpt.note',
    ];
    briefEl.querySelectorAll(legacySelectors.join(',')).forEach((el) => el.classList.add('alma-dedup-hidden'));
    const heads = [...briefEl.querySelectorAll('.brief-head')];
    const sharedHead = heads.find((h) => h.textContent && h.textContent.includes('共享上下文'));
    if (sharedHead) {
      const copyBtn = sharedHead.querySelector('button');
      if (copyBtn) copyBtn.classList.add('alma-dedup-hidden');
      const hint = sharedHead.nextElementSibling;
      if (hint && hint.classList.contains('hint')) hint.classList.add('alma-dedup-hidden');
    }

    const card = document.createElement('section');
    card.className = 'alma-shared-ctx-card';
    card.innerHTML = `
      <div class="asc-head">
        <div class="asc-title-wrap">
          <b>Alma 实时共享上下文</b>
          <span class="asc-badge">已去重</span>
        </div>
        <button type="button" class="asc-refresh">刷新</button>
      </div>
      <p class="asc-note">正在读取 Alma 原生长期记忆与活跃会话上下文…</p>
    `;

    const anchor = briefEl.querySelector('.packet-list') || sharedHead?.nextElementSibling || briefEl.firstChild;
    if (sharedHead) {
      sharedHead.after(card);
    } else if (anchor) {
      briefEl.insertBefore(card, anchor);
    } else {
      briefEl.prepend(card);
    }

    const load = () => {
      const reqKey = `${taskId}:${Date.now()}`;
      activeCtxKey = reqKey;
      const btn = card.querySelector('.asc-refresh');
      if (btn) btn.textContent = '同步中…';
      apiGet('/api/shared-context' + (taskId ? '?taskId=' + encodeURIComponent(taskId) : ''))
        .then((ctx) => {
          if (activeCtxKey !== reqKey || !card.isConnected) return;
          const ts = new Date(ctx.generatedAt || Date.now()).toTimeString().slice(0, 8);
          const mems = Array.isArray(ctx.memoryHighlights) ? ctx.memoryHighlights : [];
          const threads = Array.isArray(ctx.activeThreads) ? ctx.activeThreads : [];
          const arts = Array.isArray(ctx.taskArtifacts) ? ctx.taskArtifacts : [];
          card.innerHTML = `
            <div class="asc-head">
              <div class="asc-title-wrap">
                <b>Alma 实时共享上下文</b>
                <span class="asc-badge">已自动去重</span>
              </div>
              <button type="button" class="asc-refresh">刷新 · ${escHtml(ts)}</button>
            </div>
            <p class="asc-note">${escHtml(ctx.note || '已合并 Alma 原生全文共享上下文，移除旧版重复静态摘要。')}</p>
            ${mems.length ? `
              <div class="asc-section-label">Alma 长期记忆要点</div>
              <div class="asc-list">
                ${mems.map((m) => `<div class="asc-item"><b>${escHtml(m.section)}</b>${escHtml(m.text)}</div>`).join('')}
              </div>` : ''}
            ${threads.length ? `
              <div class="asc-section-label">近期活跃 Alma 会话</div>
              <div class="asc-list">
                ${threads.slice(0, 4).map((t) => `<div class="asc-thread-row">
                  <span class="asc-thread-title">${escHtml(t.title)}</span>
                  <span class="asc-thread-tag${t.isGenerating ? ' asc-live-tag' : ''}">${t.isGenerating ? '● 生成中' : escHtml(t.model ? t.model.split(':').pop().slice(0, 14) : '已就绪')}</span>
                </div>`).join('')}
              </div>` : ''}
            ${arts.length ? `
              <div class="asc-section-label">任务交付文件（${arts.length}）</div>
              <div class="asc-list">
                ${arts.slice(0, 4).map((a) => `<div class="asc-thread-row">
                  <span class="asc-thread-title">${escHtml(a.name)}</span>
                  <span class="asc-thread-tag">${Math.max(1, Math.round((a.sizeBytes || 0) / 1024))} KB</span>
                </div>`).join('')}
              </div>` : ''}
          `;
          card.querySelector('.asc-refresh')?.addEventListener('click', load);
        })
        .catch(() => {
          if (btn) btn.textContent = '重试';
          const note = card.querySelector('.asc-note');
          if (note) note.textContent = '暂时无法读取 Alma 实时共享上下文，请稍后重试。';
        });
    };

    card.querySelector('.asc-refresh')?.addEventListener('click', load);
    load();
  }

  function scrubCoordinatorUi() {
    document.querySelectorAll('.seat-cell, .person, .row, option').forEach((el) => {
      if (el.closest('.group-lines') || el.matches('.seat-cell,.person,.row'))return;
      if (EXCLUDED_RE.test(el.textContent || '')) el.remove();
    });
  }

  // Silent real-time refresh helper for active group chat or session
  let paneActive=true;
  let pendingRefresh=false,refreshTimer=0,inRefresh=false;
  function silentRefreshCurrent(){
    pendingRefresh=true;
    if(refreshTimer || inRefresh || document.hidden || !paneActive)return;
    refreshTimer=setTimeout(async()=>{
      refreshTimer=0;
      if(document.hidden || !paneActive)return;
      if(String(getSelection() || '').trim() || document.querySelector('#searchbar:not([hidden]),.group-pop:not([hidden]),.note-editor') ||
         document.body.matches('.locked,.protected')){silentRefreshCurrent();return;}
      inRefresh=true;pendingRefresh=false;
      try{
        const id=typeof current!=='undefined' && current?.id;
        if(typeof window.hudSignal==='function')window.hudSignal();
        if(id && !id.startsWith('task:')){
          const detail=await apiPost({op:'syncDetail',key:id});
          if(detail && !detail.error && current?.id===id && !String(getSelection()||'').trim())window.liveDetail?.(id,detail);
        }else if(!id && !document.body.classList.contains('task-mode')){
          const list=await apiPost({op:'syncList',key:'list'});
          if(list?.rows)window.liveList?.(list);
        }
      }catch{}finally{
        inRefresh=false;if(pendingRefresh)silentRefreshCurrent();
      }
    },270);
  }
  document.addEventListener('visibilitychange',()=>{if(pendingRefresh)silentRefreshCurrent();});

  // Patch extended vendor labels, brands & icons after chat.js/studio.js load
  document.addEventListener('DOMContentLoaded', () => {
    try {
      if (typeof names === 'object' && names) {
        names.alma = 'Alma';
        names.deepseek = 'DeepSeek';
        names.gemini = 'Gemini 桌面';
        names.claude = 'Claude 桌面';
        delete names.coordinator;
      }
    } catch {}

    try {
      const origBrand = typeof window.brand === 'function' ? window.brand : null;
      if (origBrand) {
        window.brand = function (m, s) {
          const mm = String(m || '').toLowerCase();
          const ss = String(s || '').toLowerCase();
          if (mm.includes('deepseek') || ss === 'deepseek') return 'dsh-flash';
          if (mm.includes('5.6') || mm.includes('5-6')) return 'sonnet56';
          if (ss === 'alma' || (mm.includes('alma') && !mm.includes('gemini') && !mm.includes('claude'))) return 'alma';
          if (ss === 'gemini' || mm.includes('gemini desktop')) return 'gemini';
          if (ss === 'claude' || mm.includes('claude desktop')) return 'claude';
          return origBrand(m, s);
        };
      }
    } catch {}

    const fixImg = (img) => {
      if (!img || img.dataset.tokFixed) return;
      const src = img.getAttribute('src') || '';
      if (src.startsWith('icons/') && !src.includes('token=')) {
        img.dataset.tokFixed = '1';
        img.setAttribute('src', '/hudchat/' + src + '?token=' + tokQ);
      }
    };
    const obs = new MutationObserver((muts) => {
      for (const mut of muts) {
        for (const node of mut.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.tagName === 'IMG') fixImg(node);
          node.querySelectorAll?.('img').forEach(fixImg);
          if (node.matches?.('.group-lines.brief')) injectSharedContextCard(node);
          node.querySelectorAll?.('.group-lines.brief').forEach(injectSharedContextCard);
        }
      }
      scrubCoordinatorUi();
    });
    obs.observe(document.documentElement, { childList: true, subtree: true });
    document.querySelectorAll('img').forEach(fixImg);
    document.querySelectorAll('.group-lines.brief').forEach(injectSharedContextCard);
    scrubCoordinatorUi();

    // Hide archived option visually so default view stays clutter-free
    const scopeSel = document.getElementById('scope');
    if (scopeSel) {
      Array.from(scopeSel.options).forEach((o) => {
        if (o.value === 'archive') o.textContent = '已归档（隐藏）';
      });
    }

    // Add vendor options to #vendor select dynamically (zero changes to original index.html!)
    const sel = document.getElementById('vendor');
    if (sel) {
      for (const [val, label] of [['Alma', 'Alma'], ['DeepSeek', 'DeepSeek'], ['Gemini', 'Gemini 桌面'], ['Claude', 'Claude 桌面']]) {
        if (!Array.from(sel.options).some((o) => o.value === val || o.text === label)) {
          const opt = document.createElement('option');
          opt.value = val;
          opt.textContent = label;
          sel.appendChild(opt);
        }
      }
    }

    // Add compact "思维流 ↗" jump pill in header
    const header = document.querySelector('main > header');
    if (header && !document.getElementById('hudFlowJump')) {
      const btn = document.createElement('button');
      btn.id = 'hudFlowJump';
      btn.type = 'button';
      btn.textContent = '思维流 ↗';
      btn.title = '在协同思维流中打开当前会话或任务群';
      btn.addEventListener('click', () => {
        try {
          const curId = typeof current !== 'undefined' && current ? current.id : '';
          window.parent?.postMessage({ type: 'hudchat-open-flow', id: curId }, '*');
        } catch {
          window.parent?.postMessage({ type: 'hudchat-open-flow', id: '' }, '*');
        }
      });
      header.appendChild(btn);
    }

    const sidebar = document.querySelector('aside');
    const main = document.querySelector('main');
    const toggle = document.getElementById('collapse');
    const narrow = window.matchMedia('(max-width: 520px)');
    if (sidebar && main && toggle) {
      const scrim = document.createElement('div');
      scrim.className = 'hc-scrim';
      scrim.setAttribute('aria-hidden', 'true');
      document.body.appendChild(scrim);
      const closeButton = document.createElement('button');
      closeButton.type = 'button';
      closeButton.className = 'hc-drawer-close';
      closeButton.setAttribute('aria-label', '收起会话列表');
      closeButton.textContent = '✕';
      sidebar.appendChild(closeButton);

      // Only choose an initial state. Resizing changes the presentation of the same state.
      if (narrow.matches) document.body.classList.add('noside');
      sidebar.id ||= 'hc-sidebar';
      toggle.setAttribute('aria-controls', sidebar.id);
      const syncSidebar = () => {
        const open = !document.body.classList.contains('noside');
        const drawerOpen = open && narrow.matches && !document.body.classList.contains('protected');
        const focusInMain = main.contains(document.activeElement);
        const focusOnClose = document.activeElement === closeButton;
        toggle.setAttribute('aria-expanded', String(open));
        main.toggleAttribute('inert', drawerOpen);
        if (drawerOpen && focusInMain) closeButton.focus({ preventScroll: true });
        if (open && !drawerOpen && focusOnClose) toggle.focus({ preventScroll: true });
      };
      const closeDrawer = () => {
        document.body.classList.add('noside');
        syncSidebar();
        toggle.focus({ preventScroll: true });
      };

      scrim.addEventListener('click', closeDrawer);
      closeButton.addEventListener('click', closeDrawer);
      document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || !main.hasAttribute('inert')) return;
        event.preventDefault();
        event.stopPropagation();
        closeDrawer();
      }, true);
      narrow.addEventListener?.('change', syncSidebar);
      new MutationObserver(syncSidebar).observe(document.body, { attributes: true, attributeFilter: ['class'] });
      syncSidebar();
    }

    applyPrefs();

  });

  let userInteracted=false;
  document.addEventListener('pointerdown',()=>{userInteracted=true;preload=null;},true);
  document.addEventListener('keydown',()=>{userInteracted=true;preload=null;},true);
  // Listen to parent workbench commands (theme sync, live update signal, vendor filter, open group, locate)
  window.addEventListener('message', (ev) => {
    const msg = ev.data;
    if (!msg || typeof msg !== 'object') return;
    if(ev.source!==window.parent)return;
    if(msg.type==='hud-visible'){
      paneActive=!!msg.active;
      window.hudHistoryPaused=!paneActive;
      if(paneActive)window.dispatchEvent(new Event('hud-history-resume'));
      if(paneActive && pendingRefresh)silentRefreshCurrent();
      return;
    }
    if(msg.type==='hud-reply'){window.focusReply?.(msg.id,msg.at);return}
    if (msg.type === 'hud-prefs') {
      for (const key of ['palette', 'theme', 'motion', 'onAC']) {
        if (msg[key] !== undefined) SHIM[key] = msg[key];
      }
      applyPrefs();
    } else if (msg.type === 'hud-signal' || msg.type === 'hud-force-refresh') {
      if(msg.type==='hud-force-refresh'||!msg.changedTaskIds?.length)clearRooms();
      else {revision++;warmRequest=null;for(const k of msg.changedTaskIds)recent.delete(k)}
      silentRefreshCurrent({ changedTaskIds: msg.changedTaskIds, force: msg.type === 'hud-force-refresh' });
    } else if (msg.type === 'hud-filter-vendor') {
      const targetVendor = String(msg.vendor || '');
      const allBtn = document.getElementById('allSessions');
      allBtn?.click();
      setTimeout(() => {
        const sel = document.getElementById('vendor');
        if (sel) {
          sel.value = targetVendor;
          sel.dispatchEvent(new Event('change', { bubbles: true }));
        }
        const firstRow = document.querySelector('#threads .row');
        if (firstRow && !msg.keepSelection) firstRow.click();
      }, 120);
    } else if (msg.type === 'hud-open-group') {
      if(msg.automatic && userInteracted)return;
      const tid=String(msg.taskId||'');
      if(!/^task:[a-f0-9]{18}$/.test(tid))return;
      if(msg.automatic && typeof current!=='undefined' && current?.id===tid)return;
      // Overlap the authorized host room read with the index, but only display
      // through the normal list selection. Drop stale reads on user navigation.
      if(msg.automatic && !pendingLoads.has(tid) && !document.querySelector('#threads .room')){
        const entry=preload={key:tid,request:apiPost({op:'load',key:tid}).catch(()=>null)};
        if(ev.origin===location.origin && typeof msg.hostSource==='string' && msg.hostSource.startsWith('alma:')){
          entry.present=()=>entry.request.then(result=>{
            if(result?.task?.id===tid && preload===entry && paneActive && !document.hidden && !userInteracted)
              if(window.hudPresentBoundRoom?.(result.task,msg.hostSource))presentedRoom=tid;
          });
          entry.present();
        }
        setTimeout(()=>{if(preload===entry)preload=null},4000);
      }
      if(!document.body.classList.contains('task-mode'))document.getElementById('teams')?.click();
      let count=0;
      const locate=()=>{
        if(msg.automatic && (userInteracted||presentedRoom===tid))return;
        const row=document.querySelector('#threads .row[data-id="'+CSS.escape(tid)+'"],#threads .row[data-aliases~="'+CSS.escape(tid)+'"]');
        if(row){
          if(!msg.automatic || typeof current==='undefined' || current?.id!==tid)row.click();
          return;
        }
        if(++count<45)setTimeout(locate,100);
      };
      locate();
    } else if (msg.type === 'hud-locate') {
      if (msg.taskId && typeof window.taskNoteDone !== 'undefined') {
        const teamsBtn = document.getElementById('teams');
        teamsBtn?.click();
        setTimeout(() => {
          const byTask = document.getElementById('byTask');
          byTask?.click();
          setTimeout(() => {
            const row = document.querySelector(`.row[data-id="${CSS.escape(msg.taskId)}"]`);
            row?.click();
            if (msg.eventId) {
              setTimeout(() => {
                window.roomTools?.locate?.(msg.eventId);
              }, 350);
            }
          }, 260);
        }, 120);
      } else if (msg.sessionId) {
        const allBtn = document.getElementById('allSessions');
        allBtn?.click();
        setTimeout(() => {
          const row = document.querySelector(`.row[data-id="${CSS.escape(msg.sessionId)}"]`);
          row?.click();
        }, 200);
      }
    }
  });

  // Notify parent workbench whenever user clicks a thread or task row inside HUDChat
  document.addEventListener('click', (ev) => {
    const row = ev.target && ev.target.closest ? ev.target.closest('#threads .row[data-id]') : null;
    if (!row) return;
    const id = row.dataset.id || '';
    if (!id) return;
    window.parent?.postMessage({ type: 'hudchat-active-task', id, isTask: id.startsWith('task:') }, '*');
  }, true);
})();

;(()=>{
 const sync=e=>{if(document.body)document.body.dataset.focus=!document.hidden&&e?.type!=='blur'&&document.hasFocus()?'focus':'blur'};
 window.addEventListener('focus',sync);window.addEventListener('blur',sync);
 document.addEventListener('visibilitychange',sync);document.addEventListener('DOMContentLoaded',sync);sync();
})();
