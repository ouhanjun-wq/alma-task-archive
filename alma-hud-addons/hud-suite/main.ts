import {UsageTrend} from './bridge/usageTrend';
import {AsyncLocalStorage} from 'node:async_hooks';
import { createHash } from 'node:crypto';
import {legion} from './bridge/legion';
import path from 'node:path';
import { AgentHudClient } from './bridge/agentHudClient';
import { HudChatClient } from './bridge/hudChatClient';
import { RealtimeAggregator, type HudSuiteConfig } from './bridge/realtimeAggregator';
import { LocalServer, dispatchParams } from './bridge/localServer';
import { createAlmaLeadHost } from './bridge/leadHost';
import { createLeadAdapter, type LeadHost } from './bridge/leadAdapter';
import type { DispatchParams } from './bridge/swarmRouting';
import { DesktopRelayBridge } from './bridge/desktopRelay';
import { ModelOrchestrator } from './bridge/orchestrator';
import { HOME, redactText, loadAvatarDataUrls, safeReadTextPacket, validateSessionId, validateTaskId } from './bridge/sanitize';
import { buildHttpHtml, buildInlineHtml } from './web/template';

const PANEL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="7" r="2.6"/><circle cx="18" cy="7" r="2.6"/><circle cx="12" cy="17.5" r="2.6"/><path d="M8.6 7h6.8M7.3 9.3l3.4 6M16.7 9.3l-3.4 6"/></svg>';

function readConfig(settings: any): HudSuiteConfig {
  const palette = settings.get('hudSuite.palette', 'linen');
  const theme = settings.get('hudSuite.theme', 'auto');
  const motion = settings.get('hudSuite.motion', 'auto');
  const pollMs = Number(settings.get('hudSuite.pollMs', 4000));
  const maskEmails = Boolean(settings.get('hudSuite.maskEmails', true));
  return {
    palette: ['linen', 'mist', 'tide', 'silver','dusk'].includes(palette) ? palette : 'linen',
    theme: ['auto', 'light', 'dark'].includes(theme) ? theme : 'auto',
    motion: ['auto', 'on', 'off'].includes(motion) ? motion : 'auto',
    pollMs: Number.isFinite(pollMs) ? Math.max(2000, Math.min(60000, pollMs)) : 4000,
    maskEmails,
  };
}

export async function activate(context: any) {
  const { logger, ui, commands, tools, events, settings, storage } = context;
  const webDir = path.join(context.extensionPath, 'web');
  const avatarsDir = path.join(webDir, 'avatars');
  const inlineAvatars = loadAvatarDataUrls(avatarsDir);

  const agentHud = new AgentHudClient(logger);
  const hudChat = new HudChatClient();
  const desktopRelay = new DesktopRelayBridge(context.extensionPath);
  // Only an in-process capability may describe identity, ACLs or billable models.
  // Never derive them from the webview, a list of recent chats or a tool argument.
  // This read is independent of any task or thread advertised by the webview.
  const almaHost = createAlmaLeadHost(context, () => hudChat.getTaskList());
  const binding: LeadHost = context.leadHost ?? almaHost;
  async function refreshLead() {
    if (binding !== almaHost) return '';
    try {
      const status = await almaHost.refresh();
      return status.ok===true ? '' : status.unavailable || '尚未核实当前宿主权限';
    } catch { return '当前宿主无法核验线程、型号或授权'; }
  }
  const host: LeadHost | undefined = binding && typeof binding.current === 'function' &&
    typeof binding.inventory === 'function' ? {
      current: () => binding.current(), inventory: () => binding.inventory(),
      confirm: binding.confirm?.bind(binding), ui: binding.ui || ui,
      contextWindow: binding.contextWindow?.bind(binding), ledger: binding.ledger,
      port: binding.port, fetch: binding.fetch?.bind(binding), pollMs: binding.pollMs, attempts: binding.attempts,
    } : undefined;
  let activated: string | undefined;
  const identity = () => {
    try {
      const s = host?.current();
      if (s && (activated === undefined || activated === s.threadId)) return s;
    } catch { /* No verified identity. */ }
    return undefined;
  };
  // An explicit activation can bind a local workbook. Dispatch still requires identity().
  const currentThreadId = () => identity()?.threadId || activated || '';
  // A request-local workbook selection must never replace another window's
  // selected task. Native views resolve membership from their host task list.
  const currentScope = () => binding === almaHost ? '' : identity()?.scope || '';
  const adapter = createLeadAdapter(host && { ...host, current: identity });
  const orchestrator = new ModelOrchestrator({ hudChat, desktopRelay, adapter });
  const routingFor = async (taskType: Parameters<ModelOrchestrator['getRouting']>[0], allowPay: boolean) => {
    const error = await refreshLead();
    if (error) return { ok:false, error, candidates:[] };
    return orchestrator.getRouting(taskType,allowPay);
  };
  const dispatchBound = async (p: DispatchParams, tool: boolean) => {
    const s = identity();
    if (tool) p.threadId ??= s?.threadId;
    if (!s || !s.threadId || !p.threadId || s.threadId !== p.threadId ||
        (p.scope !== undefined && s.scope !== p.scope) ||
        (p.taskId !== undefined && s.taskId !== p.taskId) ||
        (p.goalItemId !== undefined && s.goalItemId !== p.goalItemId) ||
        (p.goalVersion !== undefined && s.goalVersion !== p.goalVersion)) {
      return { ok: false as const, lanes: [], dryRun: p.dryRun !== false, error: '请确认当前宿主、线程、任务和目标版本后重新预检' };
    }
    return adapter.dispatch(orchestrator, { ...p, scope: s.scope, taskId: s.taskId,
      threadId: s.threadId, goalItemId: s.goalItemId, goalVersion: s.goalVersion });
  };
  const dispatch = async (p: DispatchParams, tool = false) => {
    const error = await refreshLead();
    if (error) return { ok:false as const, dryRun:p.dryRun !== false, lanes:[], error };
    if (binding !== almaHost || tool) return dispatchBound(p,tool);
    return almaHost.withWorkbook(p, () => dispatchBound(p,tool));
  };
  // Project host records, never a plan or a transcript. Keep terminal failure
  // states so the requesting window can retire late or superseded requests.
  const dispatchGoalRuns = () => {
    const s = identity();
    if (!s) return [];
    return orchestrator.getRuns().flatMap(run => {
      if (run.threadId !== s.threadId || !run.scope || !run.requestId || !run.goalItemId ||
          run.goalVersion == null) return [];
      if (binding !== almaHost) {
        if (run.scope !== s.scope || run.taskId !== s.taskId) return [];
      } else if (run.taskId !== undefined) {
        if (run.taskId !== run.scope || !linkedTask(run.taskId,s.threadId)) return [];
      } else if (!['live','thread:'+s.threadId,'alma:'+s.threadId].includes(run.scope)) return [];
      const nodes = run.nodes.filter(n=>n.runId===run.id && n.slot && n.slotKey).map(n => ({
        runId:n.runId, slot:n.slot, slotKey:n.slotKey, outcome:n.outcome, status:n.status,
        modelId:n.outcome === 'result' ? n.modelId : undefined,
        receiptVerified:!!n.receiptId && /^[\w:.-]{1,160}$/.test(n.receiptId),
      }));
      const {id,scope,threadId,goalItemId,goalVersion,requestId,status,superseded} = run;
      return [{id,scope,threadId,goalItemId,goalVersion,requestId,status,superseded,nodes}];
    });
  };
  const initialConfig = readConfig(settings);
  const aggregator = new RealtimeAggregator(agentHud, hudChat, initialConfig, logger);
  aggregator.attachOrchestrator(orchestrator);

  const trend=new UsageTrend();
  let liveUsage:any=null;
  let meterHealth='awaiting-host';
  const localServer = new LocalServer({
    liveUsage:()=>liveUsage,
    meterHealth:()=>meterHealth,
    aggregator,
    hudChat,
    orchestrator, dispatch, routingFor, currentThreadId, currentScope, dispatchGoalRuns,
    webDir,
    inlineAvatars,
    runtimeFile: path.join(HOME, '.config', 'alma', 'plugin-runtime', 'hud-suite.json'),
    renderHtml: (bootJson) => buildHttpHtml(bootJson),
    getDesktopStatus: () => desktopRelay.getStatus(),
    onConfigPatch: (patch: Record<string, unknown>) => {
      aggregator.updateConfig(patch as Partial<HudSuiteConfig>);
      if (patch.palette) void settings.update('hudSuite.palette', patch.palette);
      if (patch.theme) void settings.update('hudSuite.theme', patch.theme);
      if (patch.motion) {
        
        void settings.update('hudSuite.motion', patch.motion);
      }
    },
  });

  const consoleUrl = await localServer.start().catch((err) => {
    logger.warn(`[hud-suite] localServer failed: ${err?.message || err}`);
    return '';
  });

  const panelHtml = buildInlineHtml(webDir, inlineAvatars, {
    mode: 'panel',
    token: localServer.getToken(),
    apiBase: localServer.getBaseUrl(),
    consoleUrl,
    mini: false,
    edge: false,
    tab: 'hudchat',
  });

  const panel = ui.createPanel({
    id: 'workspace',
    title: 'HUD 工作台',
    icon: PANEL_ICON,
    html: panelHtml,
  });

  const badge=ui.createStatusBarItem({id:'working',alignment:'left',priority:45});
  badge.command='hud-suite.showWorking';
  // Independent item: leave the working badge and its Lead fan intact.
  const meter=typeof context.watchHudUsage==='function' ?
    ui.createStatusBarItem({id:'meter',alignment:'right',priority:44}):null;
  let meterText='',meterThread='';
  if(meter)meter.command='hud-suite.showMeter';
  let meterBind:ReturnType<typeof AsyncLocalStorage.snapshot>|undefined;
  const publishMeter=(v:any)=>{
    if(v===undefined)return;
    liveUsage=v;
    if(meter && !v){
      meter.hide();meterText='';meterThread='';
    }else if(meter && v){
      const speed=v.rate!=null ? v.rate.toFixed(1) :
        v.windowRate!=null ? '通道均 '+v.windowRate.toFixed(1) : v.estimate!=null ? '≈'+v.estimate.toFixed(1) : '—';
      const amount=v.total==null?(v.pending?'本轮 '+(v.estimated?'≈':'')+v.pending.toLocaleString('en-US'):'—'):
        (v.estimated||v.partial?'≈':'')+v.total.toLocaleString('en-US');
      const text=amount+' tok · '+speed+' tok/s';
      if(meterThread!==v.threadId){
        meter.hide();meterThread=v.threadId;meterText='';
        meter.tooltip='工作台用量 · 点击查看趋势';
      }
      const point=v.history?.at(-1);
      const pointRate=point?.rate!=null?point.rate.toFixed(1):point?.estimate!=null?'≈'+point.estimate.toFixed(1):'—';
      const tip='工作台用量 · '+v.basis+' · 已回报 '+(v.confirmed??'—')+' tok'+
        ' · 趋势末点 '+(point?.total??'—')+' tok / '+pointRate+' tok/s。通道均指通道窗口均速。≈ 为暂估，回执到达后校正。';
      if(meter.tooltip!==tip)meter.tooltip=tip;
      if(text!==meterText){const show=!meterText;meterText=text;meter.text=text;if(show)meter.show()}
    }
    panel.postMessage({type:'hud-usage',value:v});
    localServer.pushUsage(v);
  };
  let latestGraph:any;
  const meterWatch=meter && context.watchHudUsage((value:any)=>{
    meterHealth=value?'reading':'no-reading';
    meterBind=value?AsyncLocalStorage.snapshot():undefined;
    if(!value || latestGraph?.focusedId!==value.threadId)latestGraph=undefined;
    try {publishMeter(trend.source(value,latestGraph?.liveGraph))}
    catch { meterHealth='projection-error';logger.warn('[hud-suite] usage projection failed') }
  });
  // statusBarManager binds text to currentHookThread(). Restore that context on timer deltas.
  let lastBadge='', bound='', bind:ReturnType<typeof AsyncLocalStorage.snapshot>|undefined;
  let badgeIds:string[]=[];
  const updateBadge=(d:any)=>{
    if(!bind || !bound || d.focusedId!==bound)return;
    const id='alma:'+bound, nodes=d.liveGraph?.nodes||[];
    const host=nodes.find((n:any)=>n.id===id);
    if(!host){badgeIds=[];badge.hide();lastBadge='';return}
    const rows=nodes.filter((n:any)=>n.directParent===id && n.status==='running');
    const clean=(n:any)=>String(n.modelName||n.shortModel||'未知模型').split(':').pop()!.replace(/[\r\n\t]/g,' ').trim().slice(0,40);
    const compact=(n:any)=>clean(n).replace(/^gpt-6\.3[- ]astra$/i,'Astra').replace(/^claude[- ]sonnet[- ]?/i,'Sonnet ').replace(/^gemini[- ]neon$/i,'Neon').replace(/^gemini[- ]carbon$/i,'Carbon');
    const pending=nodes.filter((n:any)=>n.directParent===id&&n.status==='waiting');
    const title=compact(host), status=pending.length?'待看 '+pending.length:host.statusLabel;
    const names=rows.map((n:any)=>(n.leadNo?'#'+n.leadNo+' ':'')+(n.leadNo?compact(n):n.shortModel||clean(n)).replace(/[\r\n\t]/g,' '));
    // The installed MyGo fan requires a second line. An explicit empty state is
    // presentation only and is never inserted into graph data or counts.
    for(const n of pending)names.push('△ '+compact(n)+' · '+(n.statusLabel||'待核对'));
    if(!names.length){
      const waiting=nodes.some((n:any)=>n.directParent===id&&n.status==='waiting');
      names.push(!d.relationsOK?'状态待核':waiting?'有待处理':nodes.some((n:any)=>n.directParent===id)?'无运行项':'无子代理');
    }
    badgeIds=[...rows,...pending].map((n:any)=>n.id);
    const quiet=d.onAC!==true || aggregator.getConfig().motion==='off';
    const tip=[title+' · '+status+(quiet?' · 静态':''),...names].join('\n');
    if(lastBadge===id+tip)return;
    lastBadge=id+tip;
    bind(()=>{
      badge.tooltip=tip;
      badge.text=Array.from(title).slice(0,10).join('')+' · '+(rows.length?rows.length+' 路工作'+(pending.length?' · △'+pending.length:''):status);
      badge.show();
    });
  };
  const toolbarBtn = ui.createToolbarButton({
    id: 'toggle-hud',
    icon: PANEL_ICON,
    tooltip: '打开 / 收起 Alma × HUD 工作台（原版 HUD 会话 · 思维流 · 时间树 · 用量统计）',
    priority: 40,
    onClick: () => panel.toggle(),
  });

  // A manually opened task can accept local annotations only when the
  // aggregator independently links it to the explicitly activated thread.
  let panelTasks: Array<{id:string;sources:string[]}> = [];
  function linkedTask(scope:string,threadId:string) {
    if (!validateTaskId(scope)) return false;
    const matches = panelTasks.filter(t => t.id === scope);
    return matches.length === 1 && Array.isArray(matches[0].sources) &&
      matches[0].sources.includes('alma:'+threadId);
  }
  const matchesTarget = (scope:string,threadId:string) => {
    if (!threadId || threadId !== currentThreadId()) return false;
    const bound = currentScope();
    if (bound) return scope === bound;
    return scope === 'live' || linkedTask(scope,threadId);
  };
  const pushState = (scope = 'live') => {
    const snapshot = aggregator.getState(scope);
    panelTasks = snapshot.tasks || [];
    const data = { ...snapshot, liveUsage, currentThreadId:currentThreadId(), currentScope:currentScope(), dispatchGoalRuns:dispatchGoalRuns() };
    panel.postMessage({ type: 'state', data, consoleUrl });
  };

  let pendingDelta:any=null;
  let deltaTimer: ReturnType<typeof setTimeout>|null=null;
  const onDelta=(delta:any)=>{
    if (Array.isArray(delta.tasks)) panelTasks = delta.tasks;
    if (goalTarget && !matchesTarget(goalTarget.scope,goalTarget.threadId)) releaseIntake();
    updateBadge(delta);
    latestGraph={focusedId:delta.focusedId,liveGraph:delta.liveGraph};
    const project=()=>publishMeter(trend.workbench(delta.liveGraph,delta.focusedId));
    if(meterBind)meterBind(project);
    else if(!meter && activated && activated===delta.focusedId)project();
    // The last 60 rows are a snapshot, while arrivals and off-screen edits
    // are incremental. Keep the most recent body for every ID in this frame.
    const arrivals = new Set<string>();
    const changes = new Map<string,any>();
    for (const part of [pendingDelta,delta]) {
      for (const e of part?.newExchanges || []) { arrivals.add(e.id); changes.set(e.id,e); }
      for (const e of part?.exchangeChanges || []) changes.set(e.id,e);
      for (const e of part?.exchanges || []) if (changes.has(e.id)) changes.set(e.id,e);
    }
    const ordered = [...changes.values()].sort((a,b)=>b.sentAtMs-a.sentAtMs);
    pendingDelta={...delta,newExchanges:ordered.filter(e=>arrivals.has(e.id)),
      exchangeChanges:ordered.filter(e=>!arrivals.has(e.id)),chatUpdated:delta.chatUpdated||pendingDelta?.chatUpdated,
      changedTaskIds:[...new Set([...(pendingDelta?.changedTaskIds||[]),...(delta.changedTaskIds||[])])]};
    if(!deltaTimer)deltaTimer=setTimeout(()=>{
      deltaTimer=null;
      panel.postMessage({type:'delta',delta:{...pendingDelta,currentThreadId:currentThreadId(),currentScope:currentScope(),dispatchGoalRuns:dispatchGoalRuns()},consoleUrl});
      pendingDelta=null;
    },32);
    deltaTimer.unref();
  };
  aggregator.on('delta', onDelta);
  aggregator.on('reader-jump',jump=>panel.postMessage({type:'reader-jump',jump}));

  // Only forward a fresh, attributable human message to the mounted panel.
  // This path never writes the text to shared state, logs, HTTP, or the SSE stream.
  let goalTarget: {scope:string;threadId:string} | undefined;
  // didCommitUser is opt-in on patched hosts. Stock willSend has no stable
  // message ID or replay/source guarantee, so never reconstruct this event.
  let intakeQueue = Promise.resolve();
  let intakeClosed = false;
  let intakeSub: {dispose():void} | undefined;
  function releaseIntake() {
    goalTarget = undefined;
    try { intakeSub?.dispose(); } catch { /* Old callbacks are invalidated below. */ }
    intakeSub = undefined;
  }
  function bindIntake(scope:string,threadId:string) {
    releaseIntake();
    if (intakeClosed || !matchesTarget(scope,threadId)) return;
    const target = {scope,threadId};
    goalTarget = target;
    try {
      intakeSub = events.on('chat.message.didCommitUser', (input:any) => {
        if (goalTarget === target) ingestNewMessage(input);
      }, {threadId});
    } catch { releaseIntake(); }
  }
  function ingestNewMessage(input:any) {
    const target = goalTarget;
    const { threadId, messageId, text } = input || {};
    if (!target || intakeClosed || !threadId || threadId !== target.threadId ||
        typeof messageId !== 'string' || !/^[\w:.-]{1,256}$/.test(messageId) ||
        input.source !== 'native-composer' || input.replay !== false ||
        input.automated || input.isAutomated || input.isSystem || input.isIncognito ||
        input.isReplay || (input.role && input.role !== 'user') ||
        typeof text !== 'string' || !text.trim() || text.length>16000 || text!==redactText(text) ||
        /<\/?(?:reminder|system|context|system-reminder)\b|^\s*(?:\[(?:Context|Message sent-at):|System:|Assistant:|Tool:|>)/im.test(text)) return;
    const matches = () => !intakeClosed && target === goalTarget && matchesTarget(target.scope,threadId);
    if (!matches()) return;
    const key = 'hudCommit.' + createHash('sha256').update(JSON.stringify([threadId,messageId])).digest('hex');
    intakeQueue = intakeQueue.then(async () => {
      if (!matches() || await storage.local.get(key,false)) return;
      if (!matches()) return;
      await storage.local.set(key,true);
      if (matches()) panel.postMessage({ type:'goal-message', scope:target.scope, threadId, messageId, text });
    }).catch(()=>{ /* Keep manual entry available. Do not replay failed messages. */ });
  }

  const panelMsgSub = panel.onMessage(async (msg: any) => {
    if (!msg || typeof msg !== 'object') return;
    try {
      if(msg.type==='tree-history'){
        try{panel.postMessage({type:msg.type,data:await aggregator.treeHistory(msg.cursor)})}
        catch{panel.postMessage({type:msg.type,error:true})}
        return;
      }
      if (msg.type === 'goal-subscription') {
        bindIntake(msg.scope,msg.threadId);
        return;
      }
      if(msg.type==='legion'){
        try{panel.postMessage({type:'legion-result',id:msg.id,data:await legion(msg.action,msg.body)})}
        catch(e:any){panel.postMessage({type:'legion-result',id:msg.id,error:String(e.message||e).slice(0,400)})}
        return;
      }
      if (msg.type === 'ready') {
        const savedPrefs = await storage.local.get('prefs', null);
        if (savedPrefs?.motion === 'off') {
          aggregator.updateConfig({motion:'off'});
          
        }
        if (savedPrefs) panel.postMessage({ type: 'prefs', prefs: savedPrefs, consoleUrl });
        pushState('live');
      } else if (msg.type === 'refresh') {
        await aggregator.syncNow('manual-panel', true);
        pushState('live');
      } else if (msg.type === 'setScope') {
        const scope = String(msg.scope || 'live');
        aggregator.setScope(scope);
        if (scope === 'live') {
          const data = aggregator.getState('live');
          panel.postMessage({ type: 'scopeData', scope: 'live', graph: data.graph, consoleUrl });
        } else if (validateTaskId(scope)) {
          const { graph } = await aggregator.buildTaskGraph(scope,true);
          panel.postMessage({ type: 'scopeData', scope, graph, consoleUrl });
        }
      } else if (msg.type === 'getStats') {
        const r = ['today', '7d', '30d', '90d', '1y'].includes(msg.range) ? msg.range : '30d';
        const stats = await aggregator.buildStatistics(r, String(msg.agent || 'all'), Boolean(msg.excludeCache));
        panel.postMessage({ type: 'statsData', stats, consoleUrl });
      } else if (msg.type === 'getDesktopStatus') {
        const status = await desktopRelay.getStatus();
        panel.postMessage({ type: 'desktopStatus', status, consoleUrl });
      } else if (msg.type === 'getRouting') {
        const routing = await routingFor(msg.taskType || 'general', msg.allowPayPerUse === true || msg.allowPay === true);
        panel.postMessage({ type: 'routingData', requestId:msg.requestId, routing, consoleUrl });
      } else if (msg.type === 'getSharedContext') {
        const sharedContext = await orchestrator.getSharedContext(msg.taskId || null);
        panel.postMessage({ type: 'sharedContextData', sharedContext, consoleUrl });
      } else if (msg.type === 'dispatchTask') {
        const params = dispatchParams(msg);
        const result = await dispatch(params);
        panel.postMessage({ type: 'dispatchResult', requestId:msg.requestId, dryRun:params.dryRun, result, consoleUrl });
        aggregator.poke('dispatch');
      } else if (msg.type === 'getSession' && validateSessionId(String(msg.id || ''))) {
        const detail = await hudChat.getSessionDetail(String(msg.id));
        panel.postMessage({ type: 'sessionDetail', id: msg.id, detail });
      } else if (msg.type === 'getTask' && validateTaskId(String(msg.id || ''))) {
        const { graph, detail } = await aggregator.buildTaskGraph(String(msg.id));
        panel.postMessage({ type: 'taskDetail', id: msg.id, detail, graph });
      } else if (msg.type === 'readPacket') {
        const res = safeReadTextPacket(String(msg.path || ''));
        panel.postMessage(res.ok===true ? { type: 'packet', ok: true, packet: res } : { type: 'packet', ok: false, error: res.error });
      } else if (msg.type === 'updatePref' && msg.patch && typeof msg.patch === 'object') {
        const prev = (await storage.local.get('prefs', {})) || {};
        const merged = { ...prev, ...msg.patch };
        await storage.local.set('prefs', merged);
        aggregator.updateConfig(msg.patch);
        if (msg.patch.motion) {
          
          void settings.update('hudSuite.motion',msg.patch.motion);
        }
      } else if (msg.type === 'openWide' && consoleUrl) {
        await ui.openExternal(consoleUrl);
      } else if (msg.type === 'copyText') {
        const text = String(msg.text || consoleUrl || '');
        if (context.clipboard?.writeText) await context.clipboard.writeText(text);
        ui.showNotification('链接已复制', { type: 'success' });
      }
    } catch (err: any) {
      if (msg.type === 'getRouting' || msg.type === 'dispatchTask') {
        panel.postMessage({ type: msg.type === 'getRouting' ? 'routingData' : 'dispatchResult',
          requestId: msg.requestId, dryRun: msg.dryRun !== false, transportError: true,
          error: '宿主未返回可核实结果，请先核对原单' });
        return;
      }
      logger.warn(`[hud-suite] panel handler error: ${err?.message || err}`);
    }
  });

  const disposables: any[] = [];
  disposables.push(
    commands.register('showMeter',{title:'查看会话趋势',handler:()=>{
      panel.show();panel.postMessage({type:'show-meter',value:liveUsage});return {ok:true};
    }}),
    commands.register('showWorking',{title:'查看正在工作的模型',handler:()=>{
      panel.show();panel.postMessage({type:'switchTab',tab:'flow',consoleUrl});return {ok:true};
    }}),
    commands.register('togglePanel', {
      title: '打开 / 收起 HUD 协同工作台',
      handler: async () => { panel.toggle(); return { ok: true }; },
    }),
    commands.register('openWideConsole', {
      title: '在独立大窗打开实时控制台',
      handler: async () => {
        if (!consoleUrl) return { ok: false, error: '本地控制台尚未就绪' };
        await ui.openExternal(consoleUrl);
        return { ok: true, url: consoleUrl };
      },
    }),
    commands.register('refreshNow', {
      title: '立即同步 Agent HUD 与会话记录',
      handler: async () => {
        await aggregator.syncNow('command', true);
        pushState('live');
        return { ok: true, connection: aggregator.getConnectionInfo() };
      },
    }),
    commands.register('showQuotas', {
      title: '查看用量统计与实时额度大屏',
      handler: async () => {
        panel.show();
        panel.postMessage({ type: 'switchTab', tab: 'stats', consoleUrl });
        return { ok: true };
      },
    }),
  );

  // Zero-dependency AI tools (JSON Schema)
  disposables.push(
    tools.register('hud_quotas', {
      description: '读取 5 组实时模型额度、余额、配速状态与累计 Token 概览（已脱敏）。',
      parameters: { type: 'object', properties: {} },
      execute: async () => {
        const activeThread = await context.chat?.getActiveThread?.().catch(() => null);
        const s = aggregator.getState('live');
        return { activeThreadId: activeThread?.id || null, quotas: s.quotas, totals: s.totals, connection: s.connection };
      },
    }),
    tools.register('hud_live_flow', {
      description: '读取实时或指定协作任务的 DAG 思维流节点拓扑、连线、Token 与速率（scope="live" 或 task:<18位hex>）。',
      parameters: { type: 'object', properties: { scope: { type: 'string', description: 'live 或 task:<18位hex>' } } },
      execute: async (params: { scope?: string }) => {
        const activeThread = await context.chat?.getActiveThread?.().catch(() => null);
        const sc = String(params?.scope || 'live');
        if (sc !== 'live' && validateTaskId(sc)) {
          const { graph } = await aggregator.buildTaskGraph(sc);
          return { activeThreadId: activeThread?.id || null, graph };
        }
        return { activeThreadId: activeThread?.id || null, graph: aggregator.buildLiveGraph() };
      },
    }),
    tools.register('hud_search_sessions', {
      description: '按关键词与来源搜索本机全厂商（Codex / Antigravity / Alma / DeepSeek / Gemini / Claude / Cursor）HUD 会话记录。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          source: { type: 'string', description: '可选：codex / antigravity / alma / deepseek / gemini / claude / cursor' },
          limit: { type: 'number', description: '返回条数，默认 15' },
        },
      },
      execute: async (params: { query?: string; source?: string; limit?: number }) => {
        const q = String(params?.query || '').trim().toLowerCase();
        const src = String(params?.source || '').trim().toLowerCase();
        const lim = Math.max(1, Math.min(50, Number(params?.limit || 15)));
        const rows = aggregator.getState('live').sessions.filter((r: any) => {
          if (src && r.source !== src) return false;
          if (q && !`${r.title} ${r.model} ${r.project} ${r.id}`.toLowerCase().includes(q)) return false;
          return true;
        });
        return { totalMatched: rows.length, sessions: rows.slice(0, lim) };
      },
    }),
    tools.register('hud_task_group', {
      description: '列出协作任务群或读取指定 task:<18位hex> 的群聊回执摘要。',
      parameters: { type: 'object', properties: { taskId: { type: 'string', description: '留空返回任务列表；填入 task:<18位hex> 返回详情' } } },
      execute: async (params: { taskId?: string }) => {
        const tid = String(params?.taskId || '').trim();
        if (!tid) return { tasks: aggregator.getState('live').tasks.slice(0, 30) };
        if (!validateTaskId(tid)) return { error: '任务编号格式不正确' };
        const { detail } = await aggregator.buildTaskGraph(tid);
        return { task: detail?.task, messageCount: detail?.messages?.length || 0, messages: (detail?.messages || []).slice(-12) };
      },
    }),
    tools.register('hud_desktop_status', {
      description: '只读检测桌面版 Claude (Sonnet 5.6) 与 Gemini (Neon) 是否在后台运行、Alma Computer Use 权限是否就绪及任务在途单号。',
      parameters: { type: 'object', properties: { taskId: { type: 'string', description: '可选：task:<18位hex>' } } },
      execute: async (params: { taskId?: string }) => desktopRelay.getStatus(params?.taskId),
    }),
    tools.register('hud_desktop_relay', {
      description: '桌面原单核验。登记后由获准的内置 Computer Use 按 bridge/relay_review.py 分步核对。send 不自动发送，inspect_window、poll_reply 和 complete 仅复核原单。须提供原任务、席位、版本、题文、派单号和定位码。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['preflight', 'prepare', 'inspect_window', 'send', 'poll_reply', 'complete', 'archive'] },
          seat: { type: 'string', enum: ['sonnet', 'neon'] },
          taskId: { type: 'string' },
          revision: { type: 'string' },
          prompt: { type: 'string' },
          token: { type: 'string' },
          source: { type: 'string' },
          answer: { type: 'string' },
          fieldRef: { type: 'string' },
          sendBtnRef: { type: 'string' },
          allowForegroundFallback: { type: 'boolean' },
        },
        required: ['action', 'seat'],
      },
      execute: async (params: any) => {
        const res = await desktopRelay.execute(params);
        if (res.ok && (params.action === 'complete' || params.action === 'archive')) {
          aggregator.poke(`desktop:${params.action}`);
        }
        return res;
      },
    }),
    tools.register('hud_model_router', {
      description: '检测本机后台可用模型 CLI 与实时额度/速率，返回自动选模评分与推荐通道（默认避开极紧与未授权按量通道）。',
      parameters: {
        type: 'object',
        properties: {
          taskType: { type: 'string', enum: ['general', 'design', 'code', 'review', 'fast'] },
          allowPayPerUse: { type: 'boolean' },
        },
      },
      execute: async (params: any) => routingFor(params?.taskType || 'general', params?.allowPayPerUse === true),
    }),
    tools.register('hud_auto_dispatch', {
      description: '由插件后台接管派单，按实时额度自动选择最合适的可用模型执行单路或 1→N 并行扇出任务，并实时更新思维流。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          prompt: { type: 'string' },
          taskType: { type: 'string', enum: ['general', 'design', 'code', 'review', 'fast'] },
          backend: { type: 'string', enum: ['auto', 'antigravity', 'codex', 'gemini', 'claude', 'deepseek'] },
          waveMode: { type: 'string', enum: ['single', 'fanout'] },
          dryRun: { type: 'boolean', description: '默认仅预检。执行须显式 false、相同计划和宿主确认。' },
          planId: { type:'string' }, requestId: { type:'string' }, idempotencyKey: { type:'string' },
          scope: { type:'string' }, threadId: { type:'string' }, taskId: { type:'string' },
          goalItemId: { type:'string' }, goalVersion: { anyOf:[{type:'integer',minimum:0},{type:'string'}] },
          parentNodeId: { type:'string' }, allowPayPerUse: { type:'boolean' },
          assignments: { type:'array', minItems:1, maxItems:2, items:{type:'object', required:['slot'], properties:{
            slot:{type:'string'}, role:{type:'string'}, brief:{type:'string'}, taskType:{type:'string'},
            backend:{type:'string'}, modelId:{type:'string'},
          }} },
        },
        required: ['prompt'],
      },
      execute: async (params: any) => {
        const body = dispatchParams(params);
        const res = await dispatch(body,true);
        aggregator.poke('tool:dispatch');
        return res;
      },
    }),
    tools.register('hud_shared_context', {
      description: '读取与 Alma 原生记忆及活跃会话去重合并后的任务共享上下文（剔除旧 HUDChat 静态重复字段）。',
      parameters: {
        type: 'object',
        properties: {
          taskId: { type: 'string', description: '可选：task:<18位hex>' },
        },
      },
      execute: async (params: any) => orchestrator.getSharedContext(params?.taskId || null),
    }),
  );

  for(let i=0;i<20;i++){
    disposables.push(commands.register('studioMember'+i,{title:'定位工作成员 '+(i+1),handler:()=>{
      if(!bound||bound!==currentThreadId()||!badgeIds[i])return {ok:false};
      panel.show();panel.postMessage({type:'switchTab',tab:'flow',memberId:badgeIds[i],consoleUrl});return {ok:true};
    }}));
  }
  for (const name of ['chat.message.willSend', 'chat.message.didReceive', 'chat.subagent.didComplete', 'thread.activated', 'tool.willExecute','tool.didExecute']) {
    try { disposables.push(events.on(name, (input:any) => {
      if (name === 'thread.activated') {
        const id = input?.context?.threadId || input?.threadId;
        activated = !input?.isIncognito && !input?.context?.isIncognito &&
          typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id) ? id : '';
        if (activated !== bound) { badgeIds=[];badge.hide(); lastBadge = ''; }
        bound = activated;
        if(!meter){trend.select(bound);publishMeter(null)}
        bind = AsyncLocalStorage.snapshot();
        if (goalTarget && goalTarget.threadId !== activated) releaseIntake();
      }
      aggregator.observe(name,input);
    })); } catch {}
  }
  if (settings.onDidChange) {
    try { disposables.push(settings.onDidChange(() => aggregator.updateConfig(readConfig(settings)))); } catch {}
  }

  aggregator.start();
  void Promise.resolve(context.chat?.getActiveThread?.()).then((t:any)=>{
    if(activated === undefined && t?.id && !t.isIncognito)aggregator.observe('thread.activated',{threadId:t.id,model:t.model});
  }).catch(()=>{});
  logger.info(`[hud-suite] v3.4.0-rc.2 activated (console=${consoleUrl ? 'ready' : 'off'})`);

  return {
    dispose() {
      if (deltaTimer) { clearTimeout(deltaTimer); deltaTimer = null; }
      intakeClosed = true;
      releaseIntake();
      almaHost.dispose();
      aggregator.off('delta', onDelta);
      aggregator.dispose();
      localServer.dispose();
      hudChat.dispose();
      agentHud.dispose();
      panelMsgSub?.dispose?.();
      for (const d of disposables) { try { d?.dispose?.(); } catch {} }
      meterWatch?.dispose?.();meter?.dispose?.();
      badge.dispose();
      try { toolbarBtn.dispose(); } catch {}
      try { panel.dispose(); } catch {}
      logger.info('[hud-suite] disposed cleanly');
    },
  };
}
