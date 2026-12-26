import { EventEmitter } from 'node:events';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { HOME, redactDeep, redactText, validateTaskId } from './sanitize';
import type { DesktopRelayBridge } from './desktopRelay';

import { normalize, planFor, prefix } from './swarmPlan';
import { forSelector, routingFor, visuals, type DispatchParams, type DispatchPlan, type JobReply, type Lane,
  type SwarmAdapter, type VerifiedModel } from './swarmRouting';
export type { DispatchParams, DispatchPlan, IsolatedJob, JobReply, Lane, SwarmAdapter, VerifiedModel } from './swarmRouting';

export type BackendId = 'antigravity' | 'codex' | 'gemini' | 'claude' | 'deepseek';
export type RouteTaskType = 'general' | 'design' | 'code' | 'review' | 'fast';

export interface BackendCandidate {
  id: BackendId;
  name: string;
  modelId?: string;
  cliPath: string;
  cliAvailable: boolean;
  quotaId: string;
  quotaPercent: number | null;
  remainingPercent: number | null;
  status: 'normal' | 'warning' | 'critical' | 'unknown';
  speedTokPerSec: number | null;
  payPerUse: boolean;
  autoEligible: boolean;
  score: number;
  routeLabel: string;
  reason: string;
}

export interface RoutingSnapshot {
  updatedAt: number;
  recommended: BackendId | null;
  recommendedName: string;
  recommendedReason: string;
  recommendedSpeed: number | null;
  recommendedRemaining: number | null;
  candidates: BackendCandidate[];
  modelCandidates?: BackendCandidate[];
}

export interface OrchestratedRunNode {
  id: string;
  runId: string;
  parentIds: string[];
  role: 'root' | 'fanout' | 'parallel' | 'converge' | 'relay' | 'final';
  modelName: string;
  shortModel: string;
  host: string;
  avatarKey: string;
  monoIcon: boolean;
  lightColor: string;
  darkColor: string;
  title: string;
  summary: string;
  outputPreview: string;
  status: 'dispatched' | 'running' | 'done' | 'blocked';
  statusLabel: string;
  startedAtMs: number;
  completedAtMs?: number;
  durationMs?: number;
  tokensEst: number;
  speedTokPerSec: number | null;
  backendId: BackendId;
  slot?: string;
  slotKey?: string;
  modelId?: string;
  workBrief?: string;
  receiptId?: string;
  outcome?: 'pending' | 'receipt' | 'result' | 'failed' | 'unknown' | 'late';
  settledAtMs?: number;
  publicText?: string;
}

export interface OrchestratedRun {
  id: string;
  title: string;
  prompt: string;
  taskType: RouteTaskType;
  waveMode: 'single' | 'fanout';
  chosenBackend: BackendId;
  routeReason: string;
  createdAtMs: number;
  updatedAtMs: number;
  status: 'running' | 'done' | 'blocked';
  nodes: OrchestratedRunNode[];
  planId?: string;
  lanes?: Lane[];
  requestId?: string;
  idempotencyKey?: string;
  scope?: string;
  taskId?: string;
  taskKey?: string;
  threadId?: string;
  goalItemId?: string;
  goalVersion?: number | string;
  versionKey?: string;
  fingerprint?: string;
  superseded?: boolean;
}

export interface SharedContextPayload {
  deduplicated: true;
  source: 'alma-native+task-artifacts';
  generatedAt: number;
  taskId: string | null;
  droppedLegacyFields: string[];
  memoryHighlights: { section: string; text: string }[];
  activeThreads: { id: string; title: string; model: string; isGenerating: boolean; updatedAt: string }[];
  taskArtifacts: { name: string; path: string; sizeBytes: number; mtimeMs: number }[];
  recentRuns: { id: string; title: string; status: string; backend: string; updatedAtMs: number }[];
  note: string;
}

const RUNS_FILE = path.join(HOME, '.config', 'alma', 'plugin-runtime', 'hud-suite-runs.json');
const ALMA_MEMORY_MD = path.join(HOME, '.config', 'alma', 'MEMORY.md');
const ALMA_DB = path.join(HOME, 'Library', 'Application Support', 'alma', 'chat_threads.db');
const PYTHON_BIN = '/usr/bin/python3';

function extractMemoryHighlights(): { section: string; text: string }[] {
  try {
    if (!fs.existsSync(ALMA_MEMORY_MD)) return [];
    const raw = fs.readFileSync(ALMA_MEMORY_MD, 'utf8');
    const sections: { section: string; text: string }[] = [];
    const parts = raw.split(/\n##\s+/);
    for (let i = 1; i < parts.length; i++) {
      const lines = parts[i].split('\n');
      const title = lines[0].trim().slice(0, 48);
      if (/一眼认出|可靠性|隐私/.test(title)) continue;
      const body = redactText(lines.slice(1).join(' ').replace(/\s+/g, ' ').trim(), true);
      if (body) {
        sections.push({
          section: title,
          text: body.length > 220 ? body.slice(0, 220) + '…' : body,
        });
      }
      if (sections.length >= 4) break;
    }
    return sections;
  } catch {
    return [];
  }
}

function readRecentAlmaThreads(limit = 6): SharedContextPayload['activeThreads'] {
  if (!fs.existsSync(ALMA_DB)) return [];
  const py = `
import sqlite3, json, sys, urllib.parse
db = sys.argv[1]
lim = int(sys.argv[2])
uri = 'file:' + urllib.parse.quote(db) + '?mode=ro'
c = sqlite3.connect(uri, uri=True, timeout=0.6)
c.execute('PRAGMA query_only=ON')
rows = c.execute("SELECT id, title, coalesce(model,''), coalesce(is_generating,0), updated_at FROM chat_threads ORDER BY updated_at DESC LIMIT ?", (lim,)).fetchall()
c.close()
print(json.dumps([{'id':str(r[0]),'title':str(r[1] or '')[:90],'model':str(r[2] or ''),'isGenerating':bool(r[3]),'updatedAt':str(r[4] or '')} for r in rows], ensure_ascii=False))
`;
  try {
    const res = spawnSync(PYTHON_BIN, ['-IB', '-c', py, ALMA_DB, String(limit)], {
      encoding: 'utf8',
      timeout: 3000,
    });
    if (res.status === 0 && res.stdout) {
      return redactDeep(JSON.parse(res.stdout), true);
    }
  } catch {}
  return [];
}

function listTaskArtifacts(taskId: string | null): SharedContextPayload['taskArtifacts'] {
  if (!taskId || !validateTaskId(taskId)) return [];
  const dir = path.join(HOME, 'AI-Collab', '群聊', taskId.slice(5));
  const out: SharedContextPayload['taskArtifacts'] = [];
  if (!fs.existsSync(dir)) return out;
  const walk = (d: string, depth: number) => {
    if (depth > 2 || out.length >= 16) return;
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const ent of entries) {
      if (ent.name.startsWith('.')) continue;
      const full = path.join(d, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && /\.(md|txt|json|pdf|png|jpg)$/i.test(ent.name)) {
        try {
          const st = fs.statSync(full);
          out.push({
            name: ent.name,
            path: full,
            sizeBytes: st.size,
            mtimeMs: st.mtimeMs,
          });
        } catch {}
      }
      if (out.length >= 16) break;
    }
  };
  walk(dir, 0);
  out.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return out;
}

export interface DispatchResult {
  ok: boolean;
  dryRun: boolean;
  planId?: string;
  lanes: Lane[];
  run?: OrchestratedRun;
  routing?: RoutingSnapshot;
  error?: string;
  deduplicated?: boolean;
}

const unresolved = (run: OrchestratedRun) => run.status === 'running' ||
  run.nodes.some(n => n.outcome === 'unknown');
const versionNumber = (v: unknown) => /^v?\d+$/.test(String(v)) ? BigInt(String(v).replace(/^v/, '')) : null;
function publicRun(run: OrchestratedRun): OrchestratedRun {
  // Large originals are retrieved by node id. Keep them out of graph snapshots
  // and deduplication receipts.
  return copy({...run, nodes:run.nodes.map(({publicText, ...node}) => node)});
}
const copy = <T>(x: T): T => structuredClone(x);

export class ModelOrchestrator extends EventEmitter {
  private runs: OrchestratedRun[] = [];
  private plans = new Map<string, {plan: DispatchPlan; expires: number}>();
  private getQuotasFn?: () => any[];
  private adapter?: SwarmAdapter;
  private readonly file: string | null;
  private readonly timeoutMs: number;
  private storageBlocked = false;
  private committing = false;
  private revision = '';
  private history: {versionKey:string; taskKey:string; version:string; requestId:string; key:string}[] = [];

  constructor(opts?: { desktopRelay?: DesktopRelayBridge; adapter?: SwarmAdapter; runsFile?: string | null; timeoutMs?: number }) {
    super();
    this.file = opts?.runsFile === undefined ? RUNS_FILE : opts.runsFile;
    // Allow the host's normal 90 x 2s reply poll to finish before timing out.
    this.timeoutMs = opts?.timeoutMs ?? 210000;
    this.adapter = opts?.adapter;
    this.loadRuns();
  }

  attachQuotaProvider(fn: () => any[]) { this.getQuotasFn = fn; }
  attachAdapter(adapter: SwarmAdapter) {
    if (adapter !== this.adapter) this.plans.clear();
    this.adapter = adapter;
  }

  private loadRuns() {
    if (!this.file || !fs.existsSync(this.file)) return;
    try {
      const raw = JSON.parse(fs.readFileSync(this.file, 'utf8'));
      const rows = Array.isArray(raw) ? raw : raw.runs;
      if (!Array.isArray(rows) || rows.length > 24) throw Error();
      if (!Array.isArray(raw)) {
        if (raw.format !== 2 || !Array.isArray(raw.history)) throw Error();
        this.revision = raw.revision;
        this.history = raw.history.slice(-512);
      }
      this.runs = rows;
      for (const r of this.runs) {
        if (r.status !== 'running') continue;
        r.status = 'blocked';
        for (const n of r.nodes) if (n.status === 'running' || n.status === 'dispatched') {
          n.outcome = 'unknown';
          n.status = 'blocked';
          n.summary = n.statusLabel = '中断，待核原单';
        }
      }
    } catch { this.storageBlocked = true; }
  }

  // Persist reservations before calling the adapter. Stale writers fail closed.
  private saveRuns(): boolean {
    if (this.storageBlocked) return false;
    if (this.file === null) return true;
    const file = this.file, tmp = file + '.tmp-' + crypto.randomUUID(), lock = file + '.lock';
    let locked = false;
    try {
      fs.mkdirSync(path.dirname(file), {recursive:true, mode:0o700});
      fs.mkdirSync(lock, {mode:0o700});
      locked = true;
      const current = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file,'utf8')) : [];
      if ((Array.isArray(current) ? '' : current.revision) !== this.revision) throw Error();
      const revision = crypto.randomUUID();
      fs.writeFileSync(tmp, JSON.stringify({format:2, revision, history:this.history, runs:this.runs}),
        {mode:0o600, flag:'wx'});
      fs.renameSync(tmp, file);
      this.revision = revision;
      return true;
    } catch { this.storageBlocked = true; return false; }
    finally {
      if (locked) {
        try { fs.unlinkSync(tmp); } catch {}
        try { fs.rmdirSync(lock); } catch {}
      }
    }
  }

  private snapshot() {
    let inventory: readonly VerifiedModel[] = [], quotas: any[] = [];
    try {
      const models = this.adapter?.inventory();
      if (Array.isArray(models) && models.length <= 64) inventory = models;
      const q = this.getQuotasFn?.();
      if (Array.isArray(q)) quotas = q;
    } catch { inventory = []; }
    return {inventory, quotas};
  }

  getRouting(taskType: RouteTaskType = 'general', allowPayPerUse = false): RoutingSnapshot {
    const {inventory, quotas} = this.snapshot();
    return forSelector(routingFor(['general','fast','code','design','review'].includes(taskType) ? taskType : 'general',
      allowPayPerUse === true, inventory, quotas, Date.now()));
  }

  selectBestBackend(taskType: RouteTaskType = 'general', allowPayPerUse = false) {
    const snapshot = this.getRouting(taskType, allowPayPerUse);
    return {backend:snapshot.candidates.find(c => c.autoEligible) ?? null, snapshot};
  }

  getPlan(planId: string): DispatchPlan | undefined {
    const record = this.plans.get(planId);
    if (!record || record.expires <= Date.now()) { this.plans.delete(planId); return; }
    return copy(record.plan);
  }

  async dispatchTask(params: DispatchParams): Promise<DispatchResult> {
    const dryRun = params?.dryRun === true;
    const fail = (error: string, routing?: RoutingSnapshot): DispatchResult => ({ok:false, dryRun, lanes:[], error, routing});
    let input: ReturnType<typeof normalize>;
    try { input = normalize(params); } catch { return fail('请核实公开题面、任务标识、分工槽和版本'); }
    const {base, fingerprint, versionKey} = input;
    if (!dryRun && params.dryRun !== false) return fail('仅明确点击确认后可派发');
    if (this.committing || this.storageBlocked) return fail('派单记录忙或无法核实，请核对原单');
    const old = this.runs.find(r => r.versionKey === versionKey || r.requestId === base.requestId ||
      r.idempotencyKey === base.idempotencyKey);
    if (old) {
      if (old.versionKey !== versionKey || old.fingerprint !== fingerprint || old.superseded)
        return fail('请求键冲突或旧版本已派发，请核对原单');
      return copy({ok:true, dryRun, run:publicRun(old), lanes:old.lanes ?? [], planId:old.planId, deduplicated:true});
    }
    const version = versionNumber(base.goalVersion);
    if (this.history.some(h => h.versionKey === versionKey || h.requestId === base.requestId ||
      h.key === base.idempotencyKey || (h.taskKey === base.taskKey && version !== null &&
        (versionNumber(h.version) ?? -1n) >= version))) return fail('已有派单或版本已过期，请核对原单');
    if (this.runs.filter(unresolved).length >= 24) return fail('待核原单过多，请先核实');
    const {inventory, quotas} = this.snapshot();
    const {plan, routing, error} = planFor(input, inventory, quotas, Date.now());
    if (!plan) return fail(error ?? '无可用方案', routing);
    const {planId, lanes} = plan;
    const now = Date.now();
    const run: OrchestratedRun = {
      ...base, planId, lanes, fingerprint, versionKey, chosenBackend:lanes[0].backend,
      routeReason:lanes.map(l => l.role + ' · ' + l.reason).join(' / '),
      id:dryRun ? 'dry-run' : 'run-' + crypto.randomUUID(), status:dryRun ? 'done' : 'running',
      createdAtMs:now, updatedAtMs:now, nodes:[],
    };
    if (dryRun) {
      this.plans.set(planId, {plan:copy(plan), expires:now + 120000});
      while (this.plans.size > 64) this.plans.delete(this.plans.keys().next().value!);
      return copy({ok:true, dryRun, planId, lanes, routing, run});
    }
    const adapter = this.adapter;
    const pinned = this.getPlan(params.planId ?? planId);
    if (!adapter || !pinned || pinned.planId !== planId || (!params.planId && (params.requestId || params.idempotencyKey)))
      return fail('请先预检，确认相同目标、分工与型号', routing);
    this.committing = true;
    try {
      if (adapter.approve(pinned) !== true) return fail('缺少本次派单的明确授权', routing);
      this.plans.delete(planId);
      run.nodes = this.makeNodes(run, plan);
      const prior = this.runs.filter(r => r.taskKey === base.taskKey && !r.superseded);
      const previousRuns = this.runs.slice();
      for (const r of prior) r.superseded = true;
      if (this.runs.length >= 24) this.runs.splice(this.runs.findIndex(r => !unresolved(r)), 1);
      this.runs.push(run);
      const previousHistory = this.history;
      this.history = [...this.history, {versionKey, taskKey:base.taskKey, version:String(base.goalVersion),
        requestId:base.requestId, key:base.idempotencyKey}].slice(-512);
      if (!this.saveRuns()) {
        this.runs = previousRuns;
        this.history = previousHistory;
        for (const r of prior) r.superseded = false;
        return fail('无法保留幂等记录，已拦截');
      }
    } catch { return fail('无法核实授权，已拦截'); }
    finally { this.committing = false; }

    const result = copy({ok:true, dryRun, planId, lanes, routing, run});
    this.notify(run, 'dispatched');
    // Start every slot before awaiting any response. No automatic retry path.
    lanes.forEach((lane,i) => this.startLane(adapter, run, run.nodes[i+1], lane));
    return result;
  }

  private makeNodes(run: OrchestratedRun, plan: DispatchPlan): OrchestratedRunNode[] {
    const multi = run.waveMode === 'fanout';
    const root: OrchestratedRunNode = {
      ...visuals.alma, id:'orch:' + run.id + ':root', runId:run.id,
      parentIds:plan.parentNodeId ? [plan.parentNodeId] : [], role:multi ? 'fanout' : 'root',
      modelName:'Alma 工作台 · 派单中心', shortModel:'Alma', host:'alma',
      title:run.title, summary:run.routeReason, outputPreview:'', status:'done', statusLabel:'已登记',
      startedAtMs:run.createdAtMs, completedAtMs:run.createdAtMs, durationMs:0, tokensEst:0,
      speedTokPerSec:null, backendId:run.chosenBackend,
    };
    const children = plan.lanes.map((lane): OrchestratedRunNode => ({
      ...visuals[lane.backend as keyof typeof visuals], id:'orch:' + run.id + ':' + lane.slotKey, runId:run.id,
      parentIds:[root.id], role:multi ? 'parallel' : 'relay', modelName:lane.modelName,
      shortModel:lane.modelName, host:lane.backend, backendId:lane.backend, modelId:lane.modelId,
      slot:lane.slot, slotKey:lane.slotKey, workBrief:lane.workBrief, title:run.title + ' · ' + lane.role,
      summary:lane.reason, outputPreview:'', status:'running', statusLabel:'等待回执', outcome:'pending',
      startedAtMs:run.createdAtMs, tokensEst:0, speedTokPerSec:null,
    }));
    return [root,...children];
  }

  private notify(run: OrchestratedRun, stage: string, node?: OrchestratedRunNode) {
    try { this.emit('update', {runId:run.id, stage, nodeId:node?.id, status:node?.status ?? run.status,
      storageBlocked:this.storageBlocked}); } catch { /* observers cannot resubmit a job */ }
  }

  private startLane(adapter: SwarmAdapter, run: OrchestratedRun, node: OrchestratedRunNode, lane: Lane) {
    const receipt = (id: string) => {
      if (node.status !== 'running' || node.receiptId || typeof id !== 'string' ||
          !/^[\w:.-]{1,160}$/.test(id) || redactText(id) !== id) return;
      node.receiptId = id;
      node.outcome = 'receipt';
      node.statusLabel = '已收回执，等待正文';
      run.updatedAtMs = Date.now();
      this.saveRuns();
      this.notify(run, 'receipt', node);
    };
    const timer = setTimeout(() => this.finishLane(run, node, lane, {kind:'unknown'}), this.timeoutMs);
    const settle = (reply: JobReply) => {
      clearTimeout(timer);
      this.finishLane(run, node, lane, reply);
    };
    try {
      const promise = adapter.execute({
        taskKey:run.taskKey!, slotKey:lane.slotKey, goalVersion:run.goalVersion!,
        backend:lane.backend, modelId:lane.modelId, slot:lane.slot, idempotencyKey:lane.idempotencyKey,
        prefix, body:lane.workBrief.slice(prefix.length), prompt:lane.workBrief,
        isolated:true, allowDelegation:false, allowTopUp:false, allowBillingChange:false,
        billing:lane.payPerUse ? 'metered' : 'included',
      }, receipt);
      Promise.resolve(promise).then(settle, () => settle({kind:'unknown'}));
    } catch { settle({kind:'unknown'}); }
  }

  private finishLane(run: OrchestratedRun, node: OrchestratedRunNode, lane: Lane, reply: JobReply) {
    const now = Date.now();
    const timedOut = node.outcome === 'unknown';
    const valid = reply?.kind === 'result' && reply.idempotencyKey === lane.idempotencyKey &&
      reply.modelId === lane.modelId && typeof reply.publicText === 'string' &&
      reply.publicText.length <= 262144 && reply.publicText.trim().length > 0 &&
      ![lane.workBrief, lane.workBrief.slice((prefix + '分工 ' + lane.role + '\n题面\n').length),
        run.prompt, node.receiptId].includes(reply.publicText.trim());
    if (timedOut && !valid) return;
    const late = timedOut || run.superseded;
    node.settledAtMs = now;
    node.durationMs = Math.max(0, now - node.startedAtMs);
    node.status = 'blocked';
    if (valid && reply.kind === 'result') {
      node.publicText = redactText(reply.publicText);
      node.outputPreview = node.publicText.slice(0,600);
      node.outcome = late ? 'late' : 'result';
      node.status = late ? 'blocked' : 'done';
      node.statusLabel = late ? '迟到回稿，单独留存' : '已收到正文';
      // Legacy exchange readers synthesize a reply when completedAtMs exists.
      // Only a verified current result may take that path.
      if (!late) node.completedAtMs = now;
    } else {
      if (reply?.kind === 'receipt' && typeof reply.receiptId === 'string' &&
          /^[\w:.-]{1,160}$/.test(reply.receiptId) && redactText(reply.receiptId) === reply.receiptId)
        node.receiptId ??= reply.receiptId;
      node.outcome = reply?.kind === 'failed' ? 'failed' : 'unknown';
      node.statusLabel = node.outcome === 'failed' ? '执行失败' : '执行状态未知，请核对原单';
    }
    node.summary = node.statusLabel;
    run.updatedAtMs = now;
    const children = run.nodes.filter(n => n.slotKey);
    if (children.every(n => n.status !== 'running')) {
      const done = children.filter(n => n.outcome === 'result');
      run.status = done.length === children.length && !run.superseded ? 'done' : 'blocked';
      if (children.length > 1) {
        const merge: OrchestratedRunNode = {
          ...run.nodes[0], id:'orch:' + run.id + ':converge', parentIds:children.map(n => n.id),
          role:'converge', modelName:'Alma 工作台 · 回稿核对', shortModel:'汇聚',
          title:run.title + ' · 回稿核对', summary:'有效回稿 ' + done.length + '/' + children.length,
          status:run.status, statusLabel:run.status === 'done' ? '回稿齐全，待审阅' : '待核原单',
          startedAtMs:now, completedAtMs:now,
        };
        run.nodes = [run.nodes[0], ...children, merge];
      }
    }
    this.saveRuns();
    this.notify(run, node.outcome, node);
    if (run.status !== 'running') this.notify(run, 'finished');
  }

  readOutput(id: string): string | undefined {
    for (const run of this.runs) {
      const node = run.nodes.find(n => n.id === id);
      if (node) return node.publicText;
    }
  }

  getRuns(): OrchestratedRun[] {
    return this.runs.map(publicRun).sort((a,b) => b.updatedAtMs - a.updatedAtMs);
  }

  getLiveOverlay(): { nodes: OrchestratedRunNode[]; edges: { id: string; from: string; to: string; kind: 'parent' | 'exchange' | 'reply' | 'supersedes' }[] } {
    const recent = this.getRuns().slice(0, 4);
    const nodes: OrchestratedRunNode[] = [];
    const edges: { id: string; from: string; to: string; kind: 'parent' | 'exchange' | 'reply' | 'supersedes' }[] = [];
    for (const r of recent) {
      for (const n of r.nodes) {
        nodes.push(n);
        for (const p of n.parentIds) {
          edges.push({ id: `orch:${p}->${n.id}`, from: p, to: n.id, kind: n.role === 'converge' ? 'reply' : 'parent' });
        }
      }
    }
    return { nodes, edges };
  }

  getSharedContext(taskId?: string | null): SharedContextPayload {
    const validTask = taskId && validateTaskId(taskId) ? taskId : null;
    const memoryHighlights = extractMemoryHighlights();
    const activeThreads = readRecentAlmaThreads(6);
    const taskArtifacts = listTaskArtifacts(validTask);
    const recentRuns = this.getRuns().slice(0, 5).map((r) => ({
      id: r.id,
      title: r.title,
      status: r.status,
      backend: r.chosenBackend,
      updatedAtMs: r.updatedAtMs,
    }));

    return {
      deduplicated: true,
      source: 'alma-native+task-artifacts',
      generatedAt: Date.now(),
      taskId: validTask,
      droppedLegacyFields: ['goal', 'keep', 'facts', 'open', 'next', 'decision', 'note'],
      memoryHighlights,
      activeThreads,
      taskArtifacts,
      recentRuns,
      note: '已自动合并去重：以 Alma 原生长期记忆与活跃会话上下文为准，剔除旧 HUDChat 静态重复摘要；原交接文件与派单回执仍完整保留。',
    };
  }
}
