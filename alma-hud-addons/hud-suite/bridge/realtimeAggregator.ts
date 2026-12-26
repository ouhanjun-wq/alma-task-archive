import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { isDeepStrictEqual } from 'node:util';
import { AgentHudClient } from './agentHudClient';
import { HudChatClient, type ExchangeEdge, type ExchangeEvent, type AlmaThreadMeta } from './hudChatClient';
import {
  HOME,
  isExcludedCoordinator,
  loadCustomAppearances,
  maskAccount,
  redactText,
  resolveModelIdentity,
  validateTaskId,
  type ModelAppearance,
} from './sanitize';
import type { ModelOrchestrator, RoutingSnapshot } from './orchestrator';

export interface HudSuiteConfig {
  palette: 'linen' | 'mist' | 'tide' | 'silver';
  theme: 'auto' | 'light' | 'dark';
  motion: 'auto' | 'on' | 'off';
  pollMs: number;
  maskEmails: boolean;
}

export interface QuotaCard {
  id: string;
  name: string;
  sub: string;
  avatarKey: string;
  monoIcon: boolean;
  lightColor: string;
  darkColor: string;
  usedPercent: number | null;
  secondaryPercent?: number | null;
  displayValue: string;
  remainingText: string;
  status: 'normal' | 'warning' | 'critical' | 'unknown';
  statusText: string;
  resetText: string;
  paceText: string;
  speedText: string;
  calls: number | null;
  tokensOut: number | null;
}

export interface FlowNode {
  id: string;
  order: number;
  stage: string;
  parentIds: string[];
  leadNo?: number;
  directParent?:string;
  time: string;
  timeRange: string;
  tsMs: number;
  durationLabel: string;
  modelName: string;
  shortModel: string;
  modelKey: string;
  host: string;
  avatarKey: string;
  monoIcon: boolean;
  lightColor: string;
  darkColor: string;
  status: 'dispatched' | 'running' | 'done' | 'blocked' | 'waiting';
  statusLabel: string;
  roleTag: string;
  actionTitle: string;
  summary: string;
  details: string[];
  artifact: string;
  tokens: {
    total: number;
    input: number;
    output: number;
    reasoning: number;
    cacheRead: number;
  } | null;
  speed: {
    value: number | null;
    unit: string;
    basis: string;
    live: boolean;
    sampledAt?: number;
  };
  sessionId?: string;
  taskId?: string;
  eventId?: string;
  layer?: number;
  waveIndex?: number;
  topologyRole?: 'root' | 'fanout' | 'parallel' | 'converge' | 'relay' | 'final';
  fanOutCount?: number;
  fanInCount?: number;
  completedAtMs?: number;
  x: number;
  y: number;
}

export interface FlowStage {
  id: string;
  label: string;
  shortLabel: string;
  topologyBadge?: string;
  time: string;
  x: number;
  w: number;
}

export interface VFlowBlock {
  type: 'single' | 'branch';
  id?: string;
  ids?: string[];
  cols?: number;
}

export interface VFlowStagePlan {
  stageId: string;
  blocks: VFlowBlock[];
}

export interface TaskUsageSummary {
  totalTokens: number;
  peakSpeed: number;
  sessionCount: number;
  runningCount: number;
  doneCount: number;
  attentionCount: number;
  byModel: { key: string; label: string; tokens: number; share: number; lightColor: string; darkColor: string }[];
}

export interface ModelCardItem {
  id: string;
  vendorFilter: string;
  name: string;
  shortName: string;
  avatarKey: string;
  monoIcon: boolean;
  lightColor: string;
  darkColor: string;
  liveTokens: number;
  speedTokPerSec: number | null;
  speedLabel: string;
  speedBasis: string;
  isLiveSpeed: boolean;
  usedPercent: number | null;
  displayQuota: string;
  remainingText: string;
  status: 'normal' | 'warning' | 'critical' | 'unknown';
  routeTag: string;
  routeReason: string;
  autoEligible: boolean;
  activeSessionsCount: number;
  latestSessionId: string;
}

export interface GraphPayload {
  scope: string;
  title: string;
  subtitle: string;
  topologyMode?: 'linear' | 'fanout-fanin' | 'multi-wave';
  stages: FlowStage[];
  vflowPlan: VFlowStagePlan[];
  nodes: FlowNode[];
  edges: { id: string; from: string; to: string; kind: 'parent' | 'exchange' | 'reply' | 'supersedes' }[];
  totalTokens: number;
  runningCount: number;
  blockedCount: number;
  peakSpeed: number;
  worldWidth: number;
  worldHeight: number;
  taskUsageSummary?: TaskUsageSummary;
}

export interface InterAgentParticipant {
  client:string;
  agentKey: string;
  modelName: string;
  shortModel: string;
  host: string;
  avatarKey: string;
  monoIcon: boolean;
  lightColor: string;
  darkColor: string;
  sessionId: string;
}

export interface InterAgentMessage {
  id: string;
  from: InterAgentParticipant;
  to: InterAgentParticipant;
  sentAtMs: number;
  endedAtMs: number | null;
  timeLabel: string;
  state: string;
  stateLabel: string;
  events: ExchangeEvent[];
  summary: string;
  fullText: string;
  replyTo: string | null;
  repliedBy: string | null;
  taskId: string | null;
  sourceKind:'agent-hud';
  parentThread?:string;
  chain:string|null;
  count:number|null;
  asked:boolean;
  answered:boolean|null;
  replyVerified:boolean;
  messagingMatched:boolean;
  pickUp:boolean|null;
  waitsForUser:boolean|null;
  nativeReason:string|null;
  eventState:string|null;
  eventReason:string|null;
}

export interface StatsDashboardPayload {
  range: 'today' | '7d' | '30d' | '90d' | '1y';
  agentFilter: string;
  excludeCacheRead: boolean;
  generatedAt: string;
  daysSpan: number;
  kpis: {
    totalTokens: number;
    avgTokensPerDay: number;
    tokensSpark: number[];
    apiCostUSD: number;
    avgCostPerDay: number;
    costSpark: number[];
    planMonthlyUSD: number;
    planReturnMultiple: number | null;
    planSavedUSD: number;
    planSpark: number[];
    sessionCount: number;
    avgSessionsPerDay: number;
    sessionSpark: number[];
    cacheHitRate: number;
    cacheReadTokens: number;
    cacheSpark: number[];
  };
  heatmap: {
    days: { date: string; tokens: number; level: number; costUSD: number; topModels: string[] }[];
    hours: { hour: string; tokens: number; level: number }[];
    activeDays: number;
    totalDays: number;
    avgActiveDayTokens: number;
    peakDay: { date: string; tokens: number } | null;
    currentStreak: number;
    longestStreak: number;
  };
  buckets: {
    label: string;
    timestamp: string;
    total: number;
    costUSD: number;
    byModel: Record<string, number>;
    tokens: { input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number };
  }[];
  peakBucketTokens: number;
  topModels: { id: string; name: string; provider: string; tokens: number; costUSD: number; color: string }[];
  providers: {
    id: string;
    name: string;
    avatarKey: string;
    monoIcon: boolean;
    lightColor: string;
    darkColor: string;
    tokens: number;
    share: number;
    costUSD: number;
    sessions: number;
    cacheReadShare: number;
    quota: QuotaCard | null;
    speedTokPerSec: number | null;
    speedLabel: string;
    autoRouteState: string;
  }[];
  recentCards: {
    id: string;
    kind: 'session' | 'task';
    title: string;
    model: string;
    provider: string;
    avatarKey: string;
    monoIcon: boolean;
    lightColor: string;
    darkColor: string;
    tokens: number;
    speedText: string;
    status: 'done' | 'running' | 'waiting';
    timeLabel: string;
    peersCount: number;
  }[];
  availableAgents: {
    id: string;
    name: string;
    avatarKey: string;
    monoIcon: boolean;
  }[];
  liveTelemetry: LiveTelemetry;
  coverageNotice: string | null;
}

export interface LiveTelemetry {
  totalActiveTokens: number;
  peakTokPerSec: number;
  runningCount: number;
  doneCount: number;
  attentionCount: number;
  activeModels: string[];
  updatedAt: number;
}

interface SpeedSample {
  ts: number;
  output: number;
  total: number;
  lastSpeed: number | null;
  lastSpeedAt: number;
}

interface TaskListRow {
  id: string;
  title: string;
  started?: number;
  ts?: number;
  updated?: number;
  last?: number;
  count?: number;
  msgs?: unknown[];
  members?: string[];
  sources?: string[];
  total?: number | string | null;
  usage?: Record<string, number> | null;
  autoGrouped?: boolean;
  workspace?: string | null;
  sessionBreakdown?: Record<string, unknown>[];
  hasBoard?: boolean;
  board?: unknown;
  group?: boolean;
}

const STATE_LABEL_MAP: Record<string, string> = {
  uncertain:'送达未确认', unknown:'状态未知', cancelled:'已取消', held:'待用户决定', answered:'已处理',
  started: '已启动',
  queued: '已入队',
  steered: '已插话',
  kept: '已留存',
  delivered: '已送达',
  replied: '已回复',
  refused: '已拒绝',
  failed: '受阻',
  sent: '已发送',
  draft: '已回稿',
  blocked: '受阻',
  waiting: '待确认',
  completed: '已完成',
};

const PROVIDER_META: Record<string, { name: string; avatarKey: string; monoIcon: boolean; light: string; dark: string }> = {
  codex: { name: 'Codex', avatarKey: 'chatgpt.png', monoIcon: true, light: '#087967', dark: '#54D6B2' },
  antigravity: { name: 'Antigravity', avatarKey: 'antigravity.png', monoIcon: false, light: '#305DC8', dark: '#80A4FF' },
  deepseek: { name: 'DeepSeek', avatarKey: 'dsh-flash.png', monoIcon: false, light: '#2259CE', dark: '#6E9CFF' },
  alma: { name: 'Alma', avatarKey: 'alma.png', monoIcon: false, light: '#776047', dark: '#DABD96' },
  gemini: { name: 'Gemini', avatarKey: 'gemini.png', monoIcon: false, light: '#3057BF', dark: '#98B5FF' },
  claude: { name: 'Claude', avatarKey: 'claude.png', monoIcon: false, light: '#AB5140', dark: '#F39C80' },
  cursor: { name: 'Cursor', avatarKey: 'cursor.png', monoIcon: true, light: '#AF512F', dark: '#FFA67D' },
};

// 矿物色系（青玉 / 陶土 / 黛蓝 / 赭石 / 松石 / 绛棕 / 橄榄 / 藕灰），与纸墨底色统一，避免高饱和粉紫。
const MODEL_SERIES_COLORS = ['#2F7D6B', '#B0705A', '#4C6E9E', '#B08948', '#3F8C8C', '#8A5F52', '#6E7F4F', '#A67C86'];

function fmtClock(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '--:--:--';
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function fmtShortClock(ms: number): string {
  if (!ms || !Number.isFinite(ms)) return '--:--';
  const d = new Date(ms);
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  return sameDay ? hm : `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${hm}`;
}

function fmtShortReset(iso: string | null | undefined): string {
  if (!iso) return '未公布重置时间';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return '未公布重置时间';
  const diffMin = Math.round((t - Date.now()) / 60000);
  if (diffMin <= 0) return '即将重置';
  if (diffMin < 60) return `${diffMin} 分钟后重置`;
  if (diffMin < 60 * 24) {
    const h = Math.floor(diffMin / 60);
    const m = diffMin % 60;
    return `${h}h${m > 0 ? m + 'm' : ''} 后重置`;
  }
  const d = new Date(t);
  return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')} 重置`;
}

const AG_QUOTA_MAX_AGE_MS = 5 * 60_000;

function readAntigravityWindow(quotas: any[], window: '5h' | '7d', now: number) {
  const id = window === '5h' ? 'gemini-5h' : 'gemini-weekly';
  const rows = quotas.filter(q => {
    const key = String(q?.id ?? '').toLowerCase();
    const namespaced = key === 'antigravity-' + id || key === 'antigravity:' + id;
    const provider = String(q?.vendor || q?.provider || '').toLowerCase();
    const antigravity = provider === 'antigravity' || provider === 'antigravity-gemini';
    return (!provider || antigravity || (namespaced && provider === 'gemini')) &&
      (namespaced || key === id || (antigravity && String(q?.shortLabel ?? '').toLowerCase() === 'gemini ' + window));
  });
  const percent = (value: unknown) =>
    typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? value : null;
  const timestamp = (value: unknown) =>
    typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  const readings = [];
  for (const row of rows) {
    // A newly fetched snapshot may contain an old provider reading. Require the
    // observation time on the reading itself, and never extend a past reset.
    const observed = timestamp(row.observedAtMs ?? row.observedAt);
    const reset = typeof row.resetAt === 'string' ? Date.parse(row.resetAt) : NaN;
    if (!(observed > 0 && observed <= now && now - observed <= AG_QUOTA_MAX_AGE_MS && reset > now)) continue;
    const used = percent(row.usedPercent);
    const remaining = percent(row.remainingPercent);
    if ((row.usedPercent != null && used === null) || (row.remainingPercent != null && remaining === null)) return null;
    const inferred = remaining === null ? null : Number((100 - remaining).toFixed(10));
    if (used !== null && inferred !== null && Math.abs(used - inferred) > 0.05) return null;
    const value = inferred ?? used;
    if (value !== null) readings.push({ row, observed, reset, used: value });
  }
  if (!readings.length) return null;
  const first = readings[0];
  if (readings.some(r => r.used !== first.used || r.reset !== first.reset || r.row.account !== first.row.account)) return null;
  return readings.reduce((latest, r) => r.observed > latest.observed ? r : latest);
}

function localDateKey(ms: number): string {
  const d = new Date(ms + 8 * 3600_000);
  return d.toISOString().slice(0, 10);
}

/**
 * Clean DAG layering layout:
 * - Breaks cycles via DFS order.
 * - Computes longest-path depth `layer` for every node.
 * - Orders nodes inside each layer by parent barycenter + timestamp to minimize crossings.
 * - Outputs both spacious Canvas coordinates and structured Vertical Flow (`vflowPlan`) groups.
 */
function layoutDAG(
  nodes: FlowNode[],
  edges: { id: string; from: string; to: string; kind: 'parent' | 'exchange' | 'reply' | 'supersedes' }[],
  stageLabelFn: (layerIdx: number, list: FlowNode[], meta: { maxFanOut: number; maxFanIn: number; isLast: boolean }) => { label: string; shortLabel: string; topologyBadge?: string },
): { stages: FlowStage[]; vflowPlan: VFlowStagePlan[]; worldWidth: number; worldHeight: number } {
  if (!nodes.length) {
    return { stages: [], vflowPlan: [], worldWidth: 960, worldHeight: 520 };
  }

  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const sortedByTs = [...nodes].sort((a, b) => (a.tsMs || 0) - (b.tsMs || 0));
  const tsRank = new Map(sortedByTs.map((n, i) => [n.id, i]));

  const parentsOf = new Map<string, string[]>();
  const childrenOf = new Map<string, string[]>();
  for (const n of nodes) {
    parentsOf.set(n.id, []);
    childrenOf.set(n.id, []);
  }
  const cleanEdges = edges.filter((e) => e.from !== e.to && nodeMap.has(e.from) && nodeMap.has(e.to));
  for (const e of cleanEdges) {
    const rFrom = tsRank.get(e.from) ?? 0;
    const rTo = tsRank.get(e.to) ?? 0;
    if (rFrom < rTo || (rFrom === rTo && e.from < e.to)) {
      if (!parentsOf.get(e.to)!.includes(e.from)) parentsOf.get(e.to)!.push(e.from);
      if (!childrenOf.get(e.from)!.includes(e.to)) childrenOf.get(e.from)!.push(e.to);
    }
  }

  // Assign dynamic topology roles from true in/out degree
  for (const n of nodes) {
    const fanIn = (parentsOf.get(n.id) || []).length;
    const fanOut = (childrenOf.get(n.id) || []).length;
    n.fanInCount = fanIn;
    n.fanOutCount = fanOut;
    if (fanIn === 0 && fanOut >= 2) n.topologyRole = 'fanout';
    else if (fanIn === 0) n.topologyRole = 'root';
    else if (fanOut >= 2) n.topologyRole = 'fanout';
    else if (fanIn >= 2) n.topologyRole = 'converge';
    else if (fanOut === 0) n.topologyRole = 'final';
    else n.topologyRole = 'relay';
  }

  const layerMemo = new Map<string, number>();
  const visiting = new Set<string>();
  const computeLayer = (id: string): number => {
    if (layerMemo.has(id)) return layerMemo.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ps = parentsOf.get(id) || [];
    const depth = ps.length ? Math.max(...ps.map((p) => computeLayer(p) + 1)) : 0;
    visiting.delete(id);
    layerMemo.set(id, depth);
    return depth;
  };
  for (const n of sortedByTs) computeLayer(n.id);

  const maxLayer = Math.max(0, ...layerMemo.values());
  const buckets: FlowNode[][] = Array.from({ length: maxLayer + 1 }, () => []);
  for (const n of nodes) {
    const l = layerMemo.get(n.id) || 0;
    n.layer = l;
    n.waveIndex = l;
    buckets[l].push(n);
  }

  // Keep true parallel waves together (up to 4 cards per wave); only split when > 4
  const finalLayers: FlowNode[][] = [];
  const MAX_PER_COL = 4;
  for (const b of buckets) {
    if (!b.length) continue;
    b.sort((a, c) => (a.tsMs || 0) - (c.tsMs || 0));
    if (b.length >= 2) {
      for (const item of b) {
        if (item.topologyRole === 'relay' || item.topologyRole === 'final') {
          item.topologyRole = 'parallel';
        }
      }
    }
    if (b.length <= MAX_PER_COL) {
      finalLayers.push(b);
    } else {
      for (let i = 0; i < b.length; i += MAX_PER_COL) {
        finalLayers.push(b.slice(i, i + MAX_PER_COL));
      }
    }
  }

  const rowIndex = new Map<string, number>();
  const COL_W = 286;
  const COL_GAP = 92;
  const ROW_H = 172;
  const TOP_PAD = 92;

  finalLayers.forEach((list) => {
    list.sort((a, b) => {
      const pa = parentsOf.get(a.id) || [];
      const pb = parentsOf.get(b.id) || [];
      const ba = pa.length ? pa.reduce((s, p) => s + (rowIndex.get(p) ?? 0), 0) / pa.length : 0;
      const bb = pb.length ? pb.reduce((s, p) => s + (rowIndex.get(p) ?? 0), 0) / pb.length : 0;
      if (Math.abs(ba - bb) > 0.01) return ba - bb;
      return (a.tsMs || 0) - (b.tsMs || 0);
    });
    list.forEach((n, rIdx) => rowIndex.set(n.id, rIdx));
  });

  const maxRows = Math.max(1, ...finalLayers.map((l) => l.length));
  const worldHeight = Math.max(540, TOP_PAD + maxRows * ROW_H + 64);
  const stages: FlowStage[] = [];
  const vflowPlan: VFlowStagePlan[] = [];
  let order = 1;

  finalLayers.forEach((list, lIdx) => {
    const sid = `s${lIdx + 1}`;
    const stageX = 36 + lIdx * (COL_W + COL_GAP);
    const stageW = COL_W + 28;
    const times = list.map((x) => x.tsMs || 0).filter((t) => t > 0);
    const timeStr = times.length
      ? `${fmtClock(Math.min(...times)).slice(0, 5)}–${fmtClock(Math.max(...times)).slice(0, 5)}`
      : '实时';
    const maxFanOut = Math.max(0, ...list.map((n) => n.fanOutCount || 0));
    const maxFanIn = Math.max(0, ...list.map((n) => n.fanInCount || 0));
    const lbl = stageLabelFn(lIdx, list, { maxFanOut, maxFanIn, isLast: lIdx === finalLayers.length - 1 });
    stages.push({
      id: sid,
      label: lbl.label,
      shortLabel: lbl.shortLabel,
      topologyBadge: lbl.topologyBadge,
      time: timeStr,
      x: stageX,
      w: stageW,
    });

    const layerTotalH = list.length * ROW_H - 28;
    const startY = Math.max(TOP_PAD, Math.round((worldHeight - layerTotalH) / 2));

    list.forEach((n, rIdx) => {
      n.stage = sid;
      n.waveIndex = lIdx + 1;
      n.order = order++;
      n.x = stageX + 14;
      n.y = startY + rIdx * ROW_H;
    });

    const blocks: VFlowBlock[] = [];
    if (list.length === 1) {
      blocks.push({ type: 'single', id: list[0].id });
    } else if (list.length === 2 || list.length === 4) {
      blocks.push({ type: 'branch', ids: list.map((x) => x.id), cols: 2 });
    } else if (list.length === 3) {
      blocks.push({ type: 'branch', ids: list.map((x) => x.id), cols: 3 });
    } else {
      for (let i = 0; i < list.length; i += 2) {
        const chunk = list.slice(i, i + 2);
        if (chunk.length === 1) blocks.push({ type: 'single', id: chunk[0].id });
        else blocks.push({ type: 'branch', ids: chunk.map((x) => x.id), cols: 2 });
      }
    }
    vflowPlan.push({ stageId: sid, blocks });
  });

  const worldWidth = Math.max(960, 36 + finalLayers.length * (COL_W + COL_GAP) + 32);
  return { stages, vflowPlan, worldWidth, worldHeight };
}

export class RealtimeAggregator extends EventEmitter {
  private watchers: fs.FSWatcher[] = [];
  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private speedMap = new Map<string, SpeedSample>();
  private lastSnapshot: any = null;
  private lastSessionList: any = null;
  private lastTaskList: any = null;
  private lastExchanges: ExchangeEdge[] = [];
  private lastAlmaThreads: AlmaThreadMeta[] = [];
  private appearances: Record<string, ModelAppearance> = {};
  private revision = 0;
  private prevLiveNodes = new Map<string, FlowNode>();
  private readonly since=Date.now();
  private recentIds = new Set<string>();
  private lastComparableDelta: { exchanges: InterAgentMessage[] } | null = null;
  private exchangeArrivals: ExchangeEdge[] = [];
  private exchangeChanges: ExchangeEdge[] = [];
  private prevTasks = new Map<string, unknown>();
  private pendingTaskIds = new Set<string>();
  private orchestrator: ModelOrchestrator | null = null;
  private lastUpdateAt = 0;
  private onAC:boolean|undefined=undefined;
  private powerAt=0;
  private readPower(){
    if(process.platform!=='darwin'||Date.now()-this.powerAt<60000)return;
    this.powerAt=Date.now();
    execFile('/usr/bin/pmset',['-g','batt'],{timeout:1200},(err,stdout)=>{
      if(this.disposed || err || !/AC Power|Battery Power/.test(stdout))return;
      const ac=stdout.includes('AC Power');
      if(this.onAC!==ac){this.onAC=ac;this.schedulePublish();}
    });
  }
  private focused = '';
  private seenSteps = new Map<string, string>();
  private hookVersion = 0;
  private hookVersions = new Map<string, { version: number; at: number }>();
  private actions = new Map<string,any>();
  private steps: any[] = [];
  private children: any[] = [];
  private leads:any[]=[];
  private leadOK=false;
  private agentsOK=false;
  private pastSteps:any[]=[];
  private archivedIds=new Set<string>();
  private trimSteps(){
    const added=this.steps.filter(x=>!this.archivedIds.has(x.id));
    this.archivedIds=new Set(this.steps.slice(0,96).map(x=>x.id));
    if(added.length)void this.hudChat.archiveSteps(added.reverse()).catch(()=>this.logger.warn('[hud-suite] progress archive write failed'));
    if(this.steps.length>96)this.pastSteps.unshift(...this.steps.splice(96));
    if(this.pastSteps.length>2000)this.pastSteps.length=2000;
  }

  private async readLeads(){
    try{
      const port=Number(process.env.ALMA_PORT)||23001;
      const r=await fetch('http://127.0.0.1:'+port+'/api/lead/all',{redirect:'error',signal:AbortSignal.timeout(1100)});
      if(!r.ok)throw Error();
      const data:any=await r.json();
      const rows:any[]=data.leads.flatMap((l:any)=>!l.open?.threadId?[]:l.childItems
        .filter((c:any)=>c.kind==='alma' && c.open?.threadId && c.open.threadId!==l.open.threadId)
        .map((c:any)=>({thread:l.open.threadId,id:c.open.threadId,n:c.n,agent:c.agent,state:c.state,
          title:redactText(c.title||'',true).slice(0,100)})));
      const meta=await this.hudChat.leadMetadata(rows);
      const byChild=new Map(meta.map(m=>[m.id,m]));
      for(const link of rows){
        const match=byChild.get(link.id);
        if(match?.thread===link.thread)Object.assign(link,match);
      }
      this.leadOK=rows.every(x=>x.model!==undefined || x.state==='missing');
      return rows.filter(x=>x.model!==undefined);
    }catch{this.leadOK=false;return []}
  }
  private lastChildRead = -Infinity;
  private fastWork: Promise<void> | null = null;
  private fastAgain = false;
  private dirtyIndex = new Set<'tasks' | 'sessions'>(['tasks', 'sessions']);
  private indexAt = -Infinity;
  private indexSweepAt = -Infinity;
  private indexWork: Promise<void> | null = null;
  private signalChat = false;
  private fastTimer: ReturnType<typeof setTimeout> | null = null;
  private syncWork: Promise<void> | null = null;
  private exchangeWork: Promise<void> | null = null;
  private exchangeAgain = false;
  private readonly pendingSync = new Set<string>();
  private forcePending = false;
  private lastSnapshotRead = -Infinity;
  private readonly pokeSources = new Set<string>();

  private currentThread() {
    return this.lastAlmaThreads.find(t=>t.id===this.focused);
  }

  observe(name:string, input:any) {
    const id = input?.context?.threadId || input?.threadId;
    if (this.disposed) return;
    if (!id || input?.isIncognito || input?.context?.isIncognito) {
      if (name==='thread.activated' && this.focused) {
        this.focused='';
        this.signalChat=true;
        this.schedulePublish();
      }
      return;
    }
    if (name === 'thread.activated') this.focused = id;
    const now = Date.now();
    const version = ++this.hookVersion;
    this.hookVersions.delete(id);
    this.hookVersions.set(id, { version, at: now });
    if (this.hookVersions.size > 64) this.hookVersions.delete(this.hookVersions.keys().next().value!);
    const old = this.lastAlmaThreads.find(t=>t.id===id);
    const model = input.model && !name.includes('subagent') ? redactText(input.model,true) : old?.model || '';
    const finish = name === 'chat.message.didReceive';
    const switchOnly = name === 'thread.activated';
    const active = switchOnly ? Boolean(old?.isGenerating) : !finish && (name!=='chat.subagent.didComplete' || !!old?.isGenerating);
    if (!switchOnly) {
      const raw=String(input.tool||'');
      const tool=/^[a-zA-Z0-9_.-]{1,96}$/.test(raw)?raw.split('--').pop()!.slice(0,48):raw?'工具':'';
      const done = name === 'tool.didExecute';
      const verb = /search|grep|find/i.test(tool) ? '检索资料' : /read|view|open/i.test(tool) ? '查看文件' :
        /patch|write|edit/i.test(tool) ? '更新文件' : /task|spawn|delegate/i.test(tool) ? '派发子任务' :
        /shell|bash|exec/i.test(tool) ? '执行命令' : '调用工具';
      const title = finish ? '已收到模型回复' : name === 'chat.subagent.didComplete' ?
        (input.success ? '子代理已回传' : '子代理执行中断') : tool ? (done?'工具已返回':'正在'+verb)+' · '+tool : '正在处理新消息';
      this.actions.set(id,{title,at:now,active});
      if (this.actions.size>64) this.actions.delete(this.actions.keys().next().value!);
      this.steps.unshift({id:'evt:'+now+':'+version,threadId:id,model: String(input.model || model),title,at:now,
        failed:input.success===false,total:input.response?.usage?.totalTokens??null,
        duration:typeof input.duration==='number'?input.duration:null});
      this.trimSteps();
    }
    this.lastAlmaThreads=[{id,model,title:old?.title || 'Alma 对话',isGenerating:active,
      updatedAt:new Date(now).toISOString(),updatedAtMs:now},...this.lastAlmaThreads.filter(t=>t.id!==id)];
    if (input.taskId && name==='chat.subagent.didComplete') this.children=this.children.filter(c=>c.id!==input.taskId);
    this.signalChat=true;
    this.schedulePublish();
    if (finish || name === 'chat.message.willSend' || name === 'chat.subagent.didComplete') this.markIndexDirty();
    this.poke('alma:hook');
  }

  private async fastRead(requested = false, force = false): Promise<void> {
    if (this.disposed) return;
    if (this.fastWork) {
      if (force) {
        await this.fastWork;
        return this.fastRead(true, true);
      }
      this.fastAgain ||= requested;
      return this.fastWork;
    }
    this.fastWork = this.readAlma(force).finally(() => {
      this.fastWork = null;
      if (this.fastAgain && !this.disposed) {
        this.fastAgain = false;
        void this.fastRead(true);
      }
    });
    return this.fastWork;
  }

  private async readAlma(force: boolean) {
    this.readPower();
    const started = Date.now();
    const version = this.hookVersion;
    try {
      const busy = this.children.length || this.lastAlmaThreads.some(t=>t.isGenerating) ||
        this.leads.some(link=>link.state==='working'||link.state==='starting');
      const check = force || started - this.lastChildRead >= (busy || this.signalChat ? (this.onAC?2000:4000) : 12000);
      const previousOK = this.leadOK;
      if (check) {
        const links = await this.readLeads();
        if (this.disposed) return;
        if (previousOK !== this.leadOK || !isDeepStrictEqual(links,this.leads)) this.signalChat = true;
        this.leads = links;
      }
      const rows = await this.hudChat.getActiveAlmaTurns(32, force,[this.focused].filter(Boolean));
      if (this.disposed) return;
      const hooks = this.lastAlmaThreads.filter(t => {
        const hook = this.hookVersions.get(t.id);
        return hook && (hook.version > version || started - hook.at < 1500);
      });
      const hookRows = new Map(hooks.map(t => [t.id, t]));
      const ids = new Set(rows.map(t => t.id));
      const previousStep = this.steps[0];
      const turns = rows.map(t => {
        const action = this.actions.get(t.id);
        const evt = (t as any).event;
        if (evt && this.seenSteps.get(t.id) !== evt.key) {
          this.seenSteps.delete(t.id);
          this.seenSteps.set(t.id, evt.key);
          if (this.seenSteps.size > 64) this.seenSteps.delete(this.seenSteps.keys().next().value!);
          this.steps.unshift({id:'acp:'+t.id+':'+evt.key,threadId:t.id,model:t.model,title:evt.label,at:started});
          this.steps.sort((a, b) => b.at - a.at);
          this.trimSteps();
          if (!hookRows.has(t.id) && (!action || started - action.at > 850)) {
            this.actions.set(t.id,{title:evt.label,at:started,active:true});
            if (this.actions.size > 64) this.actions.delete(this.actions.keys().next().value!);
          }
        }
        const hook = hookRows.get(t.id);
        if (hook && (this.hookVersions.get(t.id)!.version > version || t.updatedAtMs <= hook.updatedAtMs)) {
          return { ...t, isGenerating: hook.isGenerating, updatedAt: hook.updatedAt, updatedAtMs: hook.updatedAtMs };
        }
        return t;
      });
      const nextTurns = [...hooks.filter(t => !ids.has(t.id)), ...turns].slice(0, 33);
      if (!isDeepStrictEqual(this.lastAlmaThreads, nextTurns)) {
        const previous = new Map(this.lastAlmaThreads.map(t => [t.id, t]));
        if (nextTurns.length !== previous.size || nextTurns.some(t => {
          const before = previous.get(t.id);
          return !before || t.title !== before.title || t.model !== before.model || t.isGenerating !== before.isGenerating;
        })) this.markIndexDirty();
        this.lastAlmaThreads = nextTurns;
        this.signalChat = true;
      }
      if (this.signalChat || previousStep !== this.steps[0]) this.schedulePublish();

      if (check){
        this.lastChildRead=started;
        try {
          const port=Number(process.env.ALMA_PORT)||23001;
          const res=await fetch('http://127.0.0.1:'+port+'/api/subagents',{signal:AbortSignal.timeout(900),redirect:'error'});
          if(!res.ok)throw Error();
          const list=(await res.json() as any).subagents;
          const recovered=!this.agentsOK;this.agentsOK=true;
          const next=list.filter((c:any)=>c.state==='running' && nextTurns.some(t=>t.id===c.parentThreadId))
            .map((c:any)=>({id:c.id,thread:c.parentThreadId,name:redactText(String(c.agentName||c.subagentType||'子代理'),true).slice(0,30),
              title:redactText(String(c.description||'执行子任务'),true).slice(0,150),startedAt:c.startedAt}));
          if(!this.disposed && (recovered||JSON.stringify(this.children)!==JSON.stringify(next))){this.children=next;this.schedulePublish();}
        }catch{ if((this.agentsOK||this.children.length) && !this.disposed){this.agentsOK=false;this.children=[];this.schedulePublish();} }
      }
    } catch {
      // Expose the database error through HudChatClient health, retaining the last successful rows.
      this.schedulePublish();
    }
  }

  private markIndexDirty(sessions = true) {
    this.dirtyIndex.add('tasks');
    if (sessions) this.dirtyIndex.add('sessions');
  }

  private async refreshIndex(force = false): Promise<void> {
    if (this.disposed) return;
    if (this.indexWork) {
      if (!force) return this.indexWork;
      await this.indexWork;
      return this.refreshIndex(true);
    }
    const now = Date.now();
    if (force || now - this.indexSweepAt >= 60_000) {
      this.markIndexDirty();
      this.indexSweepAt = now;
    }
    if (!this.dirtyIndex.size || (!force && now - this.indexAt < 1400)) return;
    this.indexAt = now;
    const keys = [...this.dirtyIndex];
    this.dirtyIndex.clear();
    this.indexWork = Promise.allSettled(keys.map(async (key) => {
      try {
        const data = key === 'tasks' ? await this.hudChat.getTaskList(force) : await this.hudChat.getSessionList(force);
        if (this.disposed) return;
        if (key === 'tasks') this.lastTaskList = data;
        else this.lastSessionList = data;
      } catch {
        if (!this.disposed) this.dirtyIndex.add(key);
      }
    })).then(() => this.schedulePublish()).finally(() => { this.indexWork = null; });
    return this.indexWork;
  }

  private disposed = false;
  private watchCount = 0;
  private activeScope = 'live';
  private config: HudSuiteConfig;

  constructor(
    private readonly agentHud: AgentHudClient,
    private readonly hudChat: HudChatClient,
    initialConfig: HudSuiteConfig,
    private readonly logger: { info: (m: string) => void; warn: (m: string) => void },
  ) {
    super();
    this.config = { ...initialConfig };
    this.appearances = loadCustomAppearances();
  }

  attachOrchestrator(orch: ModelOrchestrator) {
    this.orchestrator = orch;
    orch.attachQuotaProvider(() => this.buildQuotas());
    orch.on('update', () => {
      this.schedulePublish();
    });
  }

  getRouting(quotas?:QuotaCard[]): RoutingSnapshot | null {
    return this.orchestrator ? this.orchestrator.getRouting('general', false,quotas) : null;
  }

  start() {
    this.setupWatchers();
    void this.fastRead();
    this.resetPollTimer();
    void this.syncNow('startup');
  }

  updateConfig(next: Partial<HudSuiteConfig>) {
    const pollChanged = next.pollMs !== undefined && next.pollMs !== this.config.pollMs;
    this.config = { ...this.config, ...next };
    if (pollChanged) this.resetPollTimer();
    this.emit('state', this.getState(this.activeScope));
  }

  setScope(scope: string) {
    this.activeScope = scope && (scope === 'live' || validateTaskId(scope)) ? scope : 'live';
  }

  getConfig(): HudSuiteConfig {
    return { ...this.config };
  }

  private hookAt=0;
  private fsAt=0;
  private fsTimer?:ReturnType<typeof setTimeout>;
  private active(){
    return this.lastAlmaThreads.some(t=>t.isGenerating) || this.children.length>0 ||
      this.lastSnapshot?.sessions?.some?.((s:any)=>s.state==='running'||s.state==='waitingForApproval');
  }
  deferWidget(){return !this.onAC && !this.active() && Date.now()-this.hookAt>300000}
  private resetPollTimer(){
    if(this.pollTimer)clearTimeout(this.pollTimer);
    if(this.disposed)return;
    const ms=this.active()?Math.max(2000,Math.min(4000,this.config.pollMs||4000)):(this.onAC?8000:16000);
    this.pollTimer=setTimeout(()=>{
      void this.syncLiveTick();
      this.resetPollTimer();
    },ms);
    this.pollTimer.unref();
  }

  private setupWatchers() {
    const databaseFile = (base: string, name: string) =>
      name === base || name === base + '-wal' || name === base + '-journal';
    const targets: { dir: string; recursive: boolean; match?: (name: string) => boolean }[] = [
      { dir: path.join(HOME, 'AI-Collab', '群聊'), recursive: true },
      { dir:path.join(HOME,'Library','Application Support','AgentHUDPrivate','messaging'),recursive:false,match:n=>n==='messages.json' },
      { dir: path.join(HOME, 'Library', 'Application Support', 'AgentHUDPrivate'), recursive: false, match: n => databaseFile('conversations.sqlite', n) },
      { dir: path.join(HOME, 'Library', 'Application Support', 'app.agenthud.mac'), recursive: false,
        match: n => databaseFile('ingestion.sqlite', n) || n === 'last-account-readings.json' },
      { dir: path.join(HOME, 'Library', 'Application Support', 'alma'), recursive: false, match: n => databaseFile('chat_threads.db', n) },
      { dir: path.join(HOME, 'AI-Collab', '模型外观'), recursive: false },
    ];
    for (const target of targets) {
      try {
        if (!fs.existsSync(target.dir)) continue;
        const source = path.basename(target.dir);
        const watcher = fs.watch(target.dir, { recursive: target.recursive, persistent: false }, (_event, filename) => {
          const name = filename ? String(filename) : '';
          if (this.disposed || (name && target.match && !target.match(name))) return;
          if (source === '模型外观') this.appearances = loadCustomAppearances();
          if (source === '群聊') {
            const task = 'task:' + name.split(path.sep)[0];
            if (validateTaskId(task) && this.pendingTaskIds.size < 4096) this.pendingTaskIds.add(task);
            this.hudChat.invalidate(validateTaskId(task) ? 'read:task:' + task : 'read:task:');
            this.hudChat.invalidate('db:exchanges:');
            this.hudChat.invalidate("read:task:list");
            this.signalChat = true;
          }
          if (source === 'messaging') { this.hudChat.invalidate('db:exchanges:'); this.poke('fs:AgentHUDPrivate'); return; }
          if (source === 'AgentHUDPrivate') this.hudChat.invalidate('db:exchanges:');

          this.poke(`fs:${source}`);
        });
        watcher.on('error', () => { this.watchCount = Math.max(0, this.watchCount - 1); });
        this.watchers.push(watcher);
        this.watchCount++;
      } catch {}
    }
  }

  poke(source = 'signal') {
    if (this.disposed) return;
    if(source==='alma:hook'){
      this.hookAt=Date.now();
      this.hudChat.invalidate('db:alma:');
      this.resetPollTimer();
    }
    if(source==='fs:alma'){
      const wait=Math.max(this.fsAt,this.hookAt)+(this.onAC?1500:3000)-Date.now();
      if(wait>0){
        if(!this.fsTimer){
          this.fsTimer=setTimeout(()=>{this.fsTimer=undefined;this.poke('fs:alma')},wait);
          this.fsTimer.unref();
        }
        return;
      }
      clearTimeout(this.fsTimer);this.fsTimer=undefined;
      this.fsAt=Date.now();this.hudChat.invalidate('db:alma:');
    }
    if (source === 'fs:群聊' || source === 'hudchat:taskNote' || source === 'hudchat:regroup') this.markIndexDirty(false);
    else if (source !== 'fs:alma' && source !== 'alma:hook') this.markIndexDirty();
    this.pokeSources.add(source);
    if (!this.fastTimer) {
      this.fastTimer = setTimeout(() => {
        this.fastTimer = null;
        const sources = [...this.pokeSources];
        this.pokeSources.clear();
        if (sources.some(s => s === 'fs:alma' || s === 'alma:hook')) void this.fastRead(true);
        if (sources.includes('fs:AgentHUDPrivate') || sources.includes('fs:群聊')) void this.readExchangeChanges(true);
        void this.refreshIndex();
        this.schedulePublish();
        if (sources.some(s => s !== 'alma:hook' && s !== 'fs:alma' && s !== 'fs:群聊' && s !== 'fs:AgentHUDPrivate')) {
          if (!this.debounceTimer) this.debounceTimer = setTimeout(() => {
            this.debounceTimer = null;
            void this.syncNow('signal');
          }, 670);
          this.debounceTimer.unref();
        }
      }, 180);
      this.fastTimer.unref();
    }
  }

  private async syncLiveTick() {
    if (this.disposed) return;
    void this.fastRead();
    void this.refreshIndex();
    void this.readExchangeChanges();
    if (!this.syncWork) await this.syncNow('poll');
  }

  private async readExchangeChanges(requested = false, force = false): Promise<void> {
    if (this.disposed) return;
    if (this.exchangeWork) {
      if (force) {
        await this.exchangeWork;
        return this.readExchangeChanges(true, true);
      }
      this.exchangeAgain ||= requested;
      return this.exchangeWork;
    }
    this.exchangeWork = this.hudChat.getLiveExchanges(this.since, force).then(batch => {
      if (this.disposed || (!batch.arrivals.length && !batch.changes.length && (
        batch.recent === this.lastExchanges || isDeepStrictEqual(batch.recent, this.lastExchanges)
      ))) return;
      this.hudChat.invalidate("read:task:");
      this.lastExchanges = batch.recent;
      this.exchangeArrivals.push(...batch.arrivals);
      this.exchangeChanges.push(...batch.changes);
      this.schedulePublish();
    }).catch(() => this.schedulePublish()).finally(() => {
      this.exchangeWork = null;
      if (this.exchangeAgain && !this.disposed) {
        this.exchangeAgain = false;
        void this.readExchangeChanges(true);
      }
    });
    return this.exchangeWork;
  }

  async syncNow(reason = 'manual', forceHeavy = false): Promise<void> {
    if (this.disposed) return;
    this.pendingSync.add(reason);
    this.forcePending ||= forceHeavy;
    if (!this.syncWork) {
      this.syncWork = Promise.resolve().then(async () => {
        try {
          while (!this.disposed && this.pendingSync.size) {
            const reasons = [...this.pendingSync];
            const force = this.forcePending;
            this.pendingSync.clear();
            this.forcePending = false;
            try {
              await this.readLive(reasons.some(r => r !== 'poll'), force, reasons.includes('startup'));
            } catch (err: any) {
              this.logger.warn(`[hud-suite] syncNow failed (${reasons.join(', ')}): ${err?.message || err}`);
            }
          }
        } finally {
          this.syncWork = null;
        }
      });
    }
    return this.syncWork;
  }

  private async readLive(signalled: boolean, force: boolean, startup: boolean) {
    if (force) {
      this.hudChat.invalidate();
      this.appearances = loadCustomAppearances();
    }
    const sessions = Array.isArray(this.lastSnapshot?.sessions) ? this.lastSnapshot.sessions : [];
    const active = this.lastAlmaThreads.some(t => t.isGenerating) || this.children.length > 0 ||
      sessions.some((s: any) => s?.state === 'running' || s?.state === 'waitingForApproval');
    const now = Date.now();
    const health = this.agentHud.getHealth();
    const readSnapshot = signalled || active || !this.lastSnapshot || !health.ok || health.running === false ||
      now - this.lastSnapshotRead >= (this.onAC === true ? 8000 : 12_000);
    const work: Promise<unknown>[] = [];
    if (signalled || force) work.push(this.readExchangeChanges(true, force));
    if (readSnapshot) {
      this.lastSnapshotRead = now;
      work.push(this.agentHud.getSnapshot().then(snapshot => {
        if (this.disposed) return;
        this.updateSpeeds(snapshot);
        this.lastSnapshot = snapshot;
        this.schedulePublish();
      }));
    }
    if (force || startup) work.push(this.refreshIndex(force));
    if (force) work.push(this.fastRead(true, true));
    await Promise.allSettled(work);
  }

  private updateSpeeds(snapshot: any) {
    const now = Date.now();
    const sessions: any[] = Array.isArray(snapshot?.sessions) ? snapshot.sessions : [];
    for (const s of sessions) {
      if (!s?.id) continue;
      const out = Number(s.usage?.output || 0);
      const tot = Number(s.tokens || 0);
      const prev = this.speedMap.get(s.id);
      if (prev) {
        const dt = (now - prev.ts) / 1000;
        const dOut = out - prev.output;
        if(dt<1.5 && dOut>=0)continue;
        if (dt >= 1.5 && dOut > 0) {
          const rawSpeed = Math.round((dOut / dt) * 10) / 10;
          // Filter out batch-flush / transcript catch-up spikes (> 600 tok/s)
          const cleanSpeed = rawSpeed <= 600 ? rawSpeed : null;
          this.speedMap.set(s.id, { ts: now, output: out, total: tot, lastSpeed: cleanSpeed, lastSpeedAt: cleanSpeed !== null ? now : prev.lastSpeedAt });
        } else {
          this.speedMap.set(s.id, { ts: dOut === 0 ? prev.ts : now, output: out, total: tot, lastSpeed: prev.lastSpeed, lastSpeedAt: prev.lastSpeedAt });
        }
      } else {
        this.speedMap.set(s.id, { ts: now, output: out, total: tot, lastSpeed: null, lastSpeedAt: 0 });
      }
    }
    if (this.speedMap.size > 400) {
      const oldest = [...this.speedMap.entries()].sort((a, b) => a[1].ts - b[1].ts).slice(0, 100);
      for (const [k] of oldest) this.speedMap.delete(k);
    }
  }

  private sessionById=new Map<string,any>();
  private indexParticipants(){
    this.sessionById.clear();
    for(const rows of [this.lastSnapshot?.sessions,this.lastSessionList?.rows])
      if(Array.isArray(rows))for(const row of rows)if(!this.sessionById.has(row.id))this.sessionById.set(row.id,row);
  }
  private resolveParticipant(source: string, sessionId: string, fallbackTitle: string): InterAgentParticipant {
    const hit=this.sessionById.get(sessionId);
    const rawModel = hit?.modelName || hit?.model || source;
    const ident = resolveModelIdentity(rawModel, source, this.appearances);
    const agentKey =
      ident.host === 'codex' ? 'codex' :
      ident.host === 'deepseek' ? 'deepseek' :
      ident.host === 'claude' ? 'claude' :
      ident.host === 'alma' ? 'alma' :
      ident.host === 'gemini' ? 'gemini' :
      ident.host === 'cursor' ? 'cursor' : 'antigravity';
    return {
      agentKey,client:source,
      modelName: ident.displayName || fallbackTitle || source,
      shortModel: source==='codex' && /^gpt-/i.test(rawModel) ? rawModel.replace(/^gpt-/i,'GPT-').replace(/-(terra|astra|sol)$/i,(_:string,name:string)=>' '+name[0].toUpperCase()+name.slice(1)) : ident.shortName || source,
      host: ident.host,
      avatarKey: ident.avatarKey,
      monoIcon: ident.monoIcon,
      lightColor: ident.lightColor,
      darkColor: ident.darkColor,
      sessionId,
    };
  }

  async treeHistory(cursor?:{at:number,id:string,step?:number|null,done?:boolean}){
    if(cursor && (!Number.isSafeInteger(cursor.at)||typeof cursor.id!=='string'||cursor.id.length>256))throw Error('Invalid cursor');
    if(cursor?.step!=null && (!Number.isSafeInteger(cursor.step)||cursor.step<0))throw Error('Invalid cursor');
    const batch=cursor?.done?[]:await this.hudChat.getRecentExchanges(81,false,cursor);
    const progress=cursor?.step===null?{items:[],next:null}:await this.hudChat.stepPage(cursor?.step);
    const page=batch.slice(0,80), end=page[page.length-1];
    // Keep the 200-row overview and live delta light. Historical lookup uses
    // the complete read-only index, without sending paths or message bodies.
    const sessions=cursor?[]:(this.lastSessionList?.rows||[])
      .filter((r:any)=>r.id&&!isExcludedCoordinator(r.model,r.source))
      .map((r:any)=>({id:r.id,title:r.title,source:r.source,model:r.model,ts:r.ts,total:r.total,usage:r.usage,
        taskId:r.autoTaskId,parentId:r.parentId}));
    return {sessions,exchanges:this.buildInterAgentMessages(page,true),activity:progress.items,
      next:batch.length>80||progress.next?{at:end?.sentAtMs||0,id:end?.id||'',step:progress.next,done:batch.length<=80}:null};
  }

  private formatExchange(ex: ExchangeEdge): InterAgentMessage {
    const from = this.resolveParticipant(ex.fromSource, ex.fromSession, ex.fromTitle);
    const to = this.resolveParticipant(ex.toSource, ex.toSession, ex.toTitle);

    if(ex.fromHost)from.shortModel=ex.fromHost+' · '+from.shortModel;
    if(ex.toHost)to.shortModel=ex.toHost+' · '+to.shortModel;
    const rawWords = redactText(ex.fullWords || ex.wordsPreview || '', this.config.maskEmails).trim();
    const words = rawWords;
    const firstLine=words.split('\n').map(x=>x.trim()).find(line=>line&&!line.startsWith('[群聊 task:'))||words.slice(0,96);
    const taskId=ex.taskId||null;
    const st=ex.state;
    const phase=STATE_LABEL_MAP[st]||st;
    const stateLabel=ex.waitsForUser?'待用户决定':
      ['uncertain','refused','cancelled','failed'].includes(st)?phase:
      ex.replyVerified?'已回复':ex.answered===true?phase+' · 已处理':phase;
    return {
      id: ex.id,
      from,
      to,
      sentAtMs: ex.sentAtMs || 0,
      endedAtMs: ex.endedAtMs || null,
      timeLabel: fmtShortClock(ex.sentAtMs || 0),
      state: st,
      stateLabel,chain:ex.chain,count:ex.count,asked:ex.asked,answered:ex.answered,
      replyVerified:ex.replyVerified,messagingMatched:ex.messagingMatched,
      pickUp:ex.pickUp,waitsForUser:ex.waitsForUser,nativeReason:ex.nativeReason,
      eventState:ex.eventState,eventReason:ex.eventReason,
      events: (ex.events || []).map((ev) => ({
        atMs: ev.atMs,
        state: ev.state,
        reason: ev.reason ? redactText(ev.reason, this.config.maskEmails) : null,
      })),
      summary: firstLine.slice(0, 96),
      fullText: words || '（空消息回执）',
      replyTo: ex.replyTo || null,
      repliedBy: ex.repliedBy || null,
      taskId,
      sourceKind: 'agent-hud',parentThread:ex.parentThread,
    };
  }

  private collectInterAgentMessages(): InterAgentMessage[] {
    this.indexParticipants();
    const items = this.lastExchanges.map(ex => this.formatExchange(ex));
    items.sort((a, b) => (b.sentAtMs || 0) - (a.sentAtMs || 0));
    return items;
  }

  buildInterAgentMessages(source=this.lastExchanges,history=false): InterAgentMessage[] {
    if(history)this.indexParticipants();
    return history ? source.map(ex=>this.formatExchange(ex)) : this.collectInterAgentMessages().slice(0,60);
  }

  private frame?:ReturnType<typeof setTimeout>;
  private schedulePublish(){
    if(this.frame||this.disposed)return;
    this.frame=setTimeout(()=>{this.frame=undefined;this.publishFrame()},24);
    this.frame.unref();
  }
  private publishFrame() {
    if (this.disposed) return;
    const quotas = this.buildQuotas();
    const liveGraph = this.buildLiveGraph(quotas);
    const messages = this.collectInterAgentMessages();
    const exchanges = messages.slice(0, 60);
    const newExchanges: InterAgentMessage[] = [];
    for (const ex of [...messages, ...this.exchangeArrivals.map(ex => this.formatExchange(ex))]) {
      if (ex.sentAtMs < this.since || this.recentIds.has(ex.id)) continue;
      this.recentIds.add(ex.id);
      newExchanges.push(ex);
    }
    this.exchangeArrivals = [];
    if (this.recentIds.size > 4096) {
      for (const ex of messages) {
        if (this.recentIds.delete(ex.id)) this.recentIds.add(ex.id);
      }
      while (this.recentIds.size > 4096) this.recentIds.delete(this.recentIds.values().next().value!);
    }
    newExchanges.sort((a, b) => b.sentAtMs - a.sentAtMs);
    const streamedIds = new Set([...exchanges, ...newExchanges].map(ex => ex.id));
    const exchangeChanges = this.exchangeChanges.filter(ex => !streamedIds.has(ex.id))
      .map(ex => this.formatExchange(ex))
      .sort((a, b) => b.sentAtMs - a.sentAtMs);
    this.exchangeChanges = [];

    const nextNodes = new Map(liveGraph.nodes.map(node => [node.id, node]));
    const addedNodeIds: string[] = [];
    const changedNodeIds: string[] = [];
    for (const [id, node] of nextNodes) {
      if (!this.prevLiveNodes.has(id)) {
        if (this.lastComparableDelta) addedNodeIds.push(id);
      } else if (!isDeepStrictEqual(this.prevLiveNodes.get(id), node)) {
        changedNodeIds.push(id);
      }
    }
    for (const old of this.prevLiveNodes.keys()) if (!nextNodes.has(old)) changedNodeIds.push(old);
    this.prevLiveNodes = nextNodes;

    const tasksList = Array.isArray(this.lastTaskList?.tasks) ? this.lastTaskList.tasks : [];
    const changedTaskIds = [...this.pendingTaskIds];
    this.pendingTaskIds.clear();
    const nextTasks = new Map<string, unknown>();
    for (const task of tasksList) {
      if (!task?.id) continue;
      nextTasks.set(task.id, task);
      if (this.lastComparableDelta && !isDeepStrictEqual(this.prevTasks.get(task.id), task)) changedTaskIds.push(task.id);
    }
    for (const old of this.prevTasks.keys()) if (!nextTasks.has(old)) changedTaskIds.push(old);
    this.prevTasks = nextTasks;

    const liveTelemetry = this.buildLiveTelemetry(liveGraph, quotas);
    const routing = this.getRouting(quotas);
    const tasks = this.formatTasksSummary();
    const connection = this.getConnectionInfo();
    const content = {
      onAC: this.onAC,
      activity: [...this.steps],
      focusedId: this.currentThread()?.id,
      agents: this.children,
      relationsOK: this.agentsOK && this.leadOK,
      exchanges,
      quotas,
      modelCards: this.buildModelCards(liveGraph, quotas, routing),
      activeTaskId: this.resolveActiveTaskId(tasks),
      liveGraph,
      liveTelemetry,
      routing,
      tasks,
      connection,
      sessionsCount: this.lastSessionList?.rows?.length ?? 0,
      tasksCount: tasksList.length,
      activeApprovals: Array.isArray(this.lastSnapshot?.approvals) ? this.lastSnapshot.approvals.length : 0,
      runningCount: liveGraph.runningCount,
    };
    // Sample timestamps remain in state and sent frames. Successive successful
    // probes, by themselves, are not a change to anything in the live view.
    const comparable = {
      ...content,
      liveTelemetry: { ...liveTelemetry, updatedAt: 0 },
      routing: routing && { ...routing, updatedAt: 0 },
      connection: {
        ...connection, revision: 0, updatedAt: 0,
        mcp: { ...connection.mcp, lastOkAt: null },
        hudChat: { ...connection.hudChat, lastOkAt: null },
      },
    };
    const exchangesChanged = !isDeepStrictEqual(this.lastComparableDelta?.exchanges, exchanges);
    const chatUpdated = this.signalChat || exchangesChanged || changedNodeIds.length > 0 ||
      changedTaskIds.length > 0 || newExchanges.length > 0 || exchangeChanges.length > 0 || addedNodeIds.length > 0;
    this.signalChat = false;
    if (!chatUpdated && isDeepStrictEqual(this.lastComparableDelta, comparable)) return;
    this.lastComparableDelta = comparable;
    this.revision++;
    this.lastUpdateAt = Date.now();
    this.emit('delta', {
      ...content,
      type: 'delta',
      revision: this.revision,
      updatedAt: this.lastUpdateAt,
      addedNodeIds,
      changedNodeIds,
      changedTaskIds: [...new Set(changedTaskIds)],
      chatUpdated,
      newExchanges,
      ...(exchangeChanges.length ? { exchangeChanges } : {}),
      connection: { ...connection, revision: this.revision, updatedAt: this.lastUpdateAt },
    });
  }

  getConnectionInfo() {
    const mcp = this.agentHud.getHealth();
    const py = this.hudChat.getHealth();
    const state = mcp.ok && mcp.running !== false ? 'live' : this.lastSnapshot ? 'stale' : (py.ok ? 'cached' : 'offline');
    return {
      state,
      label: state === 'live' ? '实时同步' : state === 'stale' ? '本地缓存' : state === 'cached' ? '部分同步' : '未连接',
      revision: this.revision,
      updatedAt: this.lastUpdateAt,
      watchCount: this.watchCount,
      mcp,
      hudChat: py,
    };
  }

  buildQuotas(): QuotaCard[] {
    const snap = this.lastSnapshot;
    const fallback = !snap ? this.hudChat.readFallbackReadings() : null;
    const mask = this.config.maskEmails;

    const allQuotas: any[] = [];
    if (Array.isArray(snap?.quotas)) {
      allQuotas.push(...snap.quotas);
    } else if (Array.isArray(fallback?.providers)) {
      for (const p of fallback.providers) {
        if (Array.isArray(p.quotas)) allQuotas.push(...p.quotas);
      }
    }
    const billingList: any[] = Array.isArray(snap?.billing) ? snap.billing : [];

    const findQuota = (pred: (q: any) => boolean) => allQuotas.find(pred);
    const rateText = (q: any) => {
      const rr = q?.metrics?.replyRate;
      const tps = rr?.tokensPerSecond;
      if (typeof tps === 'number' && Number.isFinite(tps) && tps > 0) {
        return { text: `${tps.toFixed(1)} tok/s · 窗口均速`, calls: rr?.calls ?? null, tokensOut: rr?.tokensOut ?? null };
      }
      return { text: '暂无实时速率', calls: rr?.calls ?? null, tokensOut: rr?.tokensOut ?? null };
    };
    const paceText = (q: any) => {
      const b = q?.metrics?.budget;
      if (!b?.status) return '';
      const delta = typeof b.paceDelta === 'number' ? Math.round(Math.abs(b.paceDelta)) : null;
      if (b.status === 'ahead') return delta !== null ? `消耗偏快 +${delta}%` : '消耗偏快';
      if (b.status === 'behind') return delta !== null ? `配速充裕 -${delta}%` : '配速充裕';
      return '配速平稳';
    };
    const normStatus = (u: number | null, s?: string): QuotaCard['status'] => {
      if (s === 'critical' || (u !== null && u >= 90)) return 'critical';
      if (s === 'warning' || (u !== null && u >= 70)) return 'warning';
      if (u === null) return 'unknown';
      return 'normal';
    };

    const codexQ = findQuota((q) => String(q.vendor || q.provider || q.id || '').toLowerCase().includes('codex'));
    const now = Date.now();
    const agQuotas = Array.isArray(snap?.quotas) ? snap.quotas : [];
    const ag5h = readAntigravityWindow(agQuotas, '5h', now);
    const ag7d = readAntigravityWindow(agQuotas, '7d', now);
    const gem5h = ag5h?.row;
    const gem7d = ag7d?.row;
    const p3_7d = findQuota((q) => String(q.id || '').includes('3p-weekly') || String(q.shortLabel || '').toLowerCase().includes('3rd-party 7d'));
    const claudeQ = findQuota((q) => String(q.vendor || q.provider || '').toLowerCase().includes('claude'));
    // Use a uniquely identified DeepSeek channel only. A billing amount
    // and an unrelated provider's speed are not reply-rate observations.
    const dsRates=allQuotas.filter(q=>
      /^(?:deepseek|deepseek-api)(?:$|[:_-])/.test(String(q?.vendor||q?.provider||q?.id||'').toLowerCase()) &&
      Number.isFinite(q?.metrics?.replyRate?.tokensPerSecond) && q.metrics.replyRate.tokensPerSecond>0);
    const dsR=rateText(dsRates.length===1 ? dsRates[0] : undefined);
    const dsBalances = new Set<number>(billingList
      .filter(b => /\bdeepseek\b/i.test(String(b?.vendor || b?.id || '')) && b.currency === 'CNY' &&
        Number.isFinite(b.amount) && b.amount >= 0)
      .map(b => b.amount));
    const dsBalance = dsBalances.size === 1 ? dsBalances.values().next().value ?? null : null;

    const codexUsed = typeof codexQ?.usedPercent === 'number' ? Math.round(codexQ.usedPercent * 10) / 10 : null;
    const codexR = rateText(codexQ);
    const g5Used = ag5h?.used ?? null;
    const g7Used = ag7d?.used ?? null;
    const gR = rateText(gem5h || gem7d);
    const p3Used = typeof p3_7d?.usedPercent === 'number' ? Math.round(p3_7d.usedPercent * 10) / 10 : null;
    const p3R = rateText(p3_7d);
    const cUsed = typeof claudeQ?.usedPercent === 'number' ? Math.round(claudeQ.usedPercent * 10) / 10 : null;
    const cR = rateText(claudeQ);
    return [
      {
        id: 'codex',
        name: 'Codex',
        sub: `周限窗口 · ${maskAccount(codexQ?.account, mask)}`,
        avatarKey: 'chatgpt.png',
        monoIcon: true,
        lightColor: '#087967',
        darkColor: '#69DABE',
        usedPercent: codexUsed,
        displayValue: codexUsed !== null ? `${codexUsed}%` : '待同步',
        remainingText: codexUsed !== null ? `剩余 ${Math.max(0, Math.round((100 - codexUsed) * 10) / 10)}%` : '暂未读取',
        status: normStatus(codexUsed, codexQ?.status),
        statusText: codexUsed !== null && codexUsed >= 90 ? '极紧 · 谨慎调用' : codexUsed !== null && codexUsed >= 70 ? '偏紧' : '正常可用',
        resetText: fmtShortReset(codexQ?.resetAt),
        paceText: paceText(codexQ),
        speedText: codexR.text,
        calls: codexR.calls,
        tokensOut: codexR.tokensOut,
      },
      {
        id: 'antigravity-gemini',
        name: 'Antigravity · Gemini',
        sub: '5h / 7d 双窗口额度',
        avatarKey: 'gemini.png',
        monoIcon: false,
        lightColor: '#3057BF',
        darkColor: '#98B5FF',
        usedPercent: g5Used,
        secondaryPercent: g7Used,
        displayValue: g5Used !== null ? `${g5Used}%` : '未知',
        remainingText: g5Used !== null ? (g7Used === null ? '5h 窗口 · 周限未知' : '5h 窗口')
          : g7Used === null ? '5h 与周限额度未知' : `5h 额度未知 · 周限已用 ${g7Used}%`,
        status: normStatus(g5Used),
        statusText: g5Used === null ? '5h 额度未核实' : g5Used === 100 ? '5h 额度已用尽'
          : g5Used >= 85 ? '5h 窗口偏紧' : '5h 额度已核实',
        resetText: fmtShortReset(gem5h?.resetAt),
        paceText: paceText(gem5h || gem7d),
        speedText: gR.text,
        calls: gR.calls,
        tokensOut: gR.tokensOut,
      },
      {
        id: 'antigravity-3p',
        name: 'Antigravity · 第三方池',
        sub: 'Claude / GPT 共享周限',
        avatarKey: 'antigravity.png',
        monoIcon: false,
        lightColor: '#5246C1',
        darkColor: '#B1AAFF',
        usedPercent: p3Used,
        displayValue: p3Used !== null ? `${p3Used}%` : '待同步',
        remainingText: p3Used !== null ? `剩余 ${Math.max(0, Math.round((100 - p3Used) * 10) / 10)}%` : '暂未读取',
        status: normStatus(p3Used, p3_7d?.status),
        statusText: p3Used !== null && p3Used >= 100 ? '已用尽 · 等待重置' : p3Used !== null && p3Used >= 80 ? '偏紧' : '正常可用',
        resetText: fmtShortReset(p3_7d?.resetAt),
        paceText: paceText(p3_7d),
        speedText: p3R.text,
        calls: p3R.calls,
        tokensOut: p3R.tokensOut,
      },
      {
        id: 'claude',
        name: 'Claude 桌面',
        sub: '来源：仅桌面端',
        avatarKey: 'sonnet56.png',
        monoIcon: false,
        lightColor: '#AB5140',
        darkColor: '#F39C80',
        usedPercent: cUsed,
        displayValue: cUsed !== null ? `${cUsed}%` : '待核查',
        remainingText: cUsed !== null ? `剩余 ${Math.max(0, Math.round((100 - cUsed) * 10) / 10)}%` : '未读到桌面端登录态',
        status: cUsed !== null ? normStatus(cUsed, claudeQ?.status) : 'unknown',
        statusText: cUsed !== null ? '已连接' : '桌面端待读取',
        resetText: cUsed !== null ? fmtShortReset(claudeQ?.resetAt) : '保持原应用登录态',
        paceText: paceText(claudeQ),
        speedText: cR.text,
        calls: cR.calls,
        tokensOut: cR.tokensOut,
      },
      {
        id: 'deepseek',
        name: 'DeepSeek API',
        sub: '平台按量充值余额',
        avatarKey: 'dsh-flash.png',
        monoIcon: false,
        lightColor: '#2259CE',
        darkColor: '#90B6FF',
        usedPercent: null,
        displayValue: dsBalance === null ? '未知' : `¥${Number.isInteger(dsBalance) ? dsBalance.toFixed(2) : String(dsBalance)}`,
        remainingText: dsBalance === null ? '人民币余额未知' : '人民币可用余额',
        status: dsBalance === null ? 'unknown' : 'normal',
        statusText: dsBalance === 0 ? '余额为零' : dsBalance === null ? '余额未知' : '余额已读取',
        resetText: '按量计费 · 单价未知',
        paceText: '',
        speedText: dsR.text,
        calls: dsR.calls,
        tokensOut: dsR.tokensOut,
      },
    ];
  }

  private quotaSpeedForHost(host: string, quotas:QuotaCard[]): number | null {
    const map: Record<string, string> = {
      codex: 'codex',
      antigravity: 'antigravity-gemini',
      gemini: 'antigravity-gemini',
      claude: 'claude',
      deepseek: 'deepseek',
    };
    const q = quotas.find((x) => x.id === (map[host] || host));
    if (!q?.speedText) return null;
    const m = q.speedText.match(/([0-9]+(?:\.[0-9]+)?)\s*tok\/s/i);
    return m ? Number(m[1]) : null;
  }

  private speedForSession(sessionId: string, isRunning: boolean, host:string, quotas:QuotaCard[]): FlowNode['speed'] {
    const sample = this.speedMap.get(sessionId);
    if (isRunning && sample && sample.lastSpeed !== null && Date.now() - sample.lastSpeedAt < 6500) {
      return { value: sample.lastSpeed, unit: 'tok/s', basis: '实时实测', live: true, sampledAt:sample.lastSpeedAt };
    }
    const winSpeed = host ? this.quotaSpeedForHost(host,quotas) : null;
    if (winSpeed !== null) {
      return { value: winSpeed, unit: 'tok/s', basis: '窗口均速', live: false };
    }
    if (isRunning) {
      return { value: null, unit: 'tok/s', basis: '等待新增输出样本', live: false };
    }
    return { value: null, unit: 'tok/s', basis: '暂无实时速率', live: false };
  }

  private buildLiveTelemetry(graph?: GraphPayload, quotas?: QuotaCard[]): LiveTelemetry {
    const g = graph || this.buildLiveGraph(quotas);

    const activeModels = [...new Set(g.nodes.filter((n) => n.status === 'running').map((n) => n.shortModel))];
    let peak = g.peakSpeed > 0 && g.peakSpeed <= 600 ? g.peakSpeed : 0;
    return {
      totalActiveTokens: g.totalTokens || 0,
      peakTokPerSec: Math.round(peak * 10) / 10,
      runningCount: g.nodes.filter((n) => n.status === 'running').length,
      doneCount: g.nodes.filter((n) => n.status === 'done').length,
      attentionCount: g.nodes.filter((n) => n.status === 'blocked' || n.status === 'waiting').length,
      activeModels,
      updatedAt: Date.now(),
    };
  }

  private formatTasksSummary() {
    const tasksList: TaskListRow[] = Array.isArray(this.lastTaskList?.tasks) ? this.lastTaskList.tasks : [];
    return tasksList.slice(0, 120).map(t => ({
      id: t.id,
      title: t.title,
      started: t.started || t.ts || 0,
      updated: t.ts || t.updated || t.last || t.started || 0,
      count: typeof t.count === 'number' ? t.count : (Array.isArray(t.msgs) ? t.msgs.length : 0),
      members: Array.isArray(t.members) ? t.members.filter(m => !isExcludedCoordinator(m)).slice(0, 8) : [],
      sources: Array.isArray(t.sources) ? t.sources : [],
      sourcesCount: Array.isArray(t.sources) ? t.sources.length : 0,
      totalTokens: Number(t.total || 0),
      usage: t.usage || null,
      autoGrouped: Boolean(t.autoGrouped),
      workspace: t.workspace || null,
      sessionBreakdown: Array.isArray(t.sessionBreakdown) ? t.sessionBreakdown : [],
      hasBoard: Boolean(t.hasBoard || t.board || t.group),
    }));
  }

  private resolveActiveTaskId(tasks = this.formatTasksSummary()): string | null {
    const almaActive = this.currentThread();
    if (almaActive) {
      const aid = `alma:${almaActive.id}`;
      const match = tasks.find((t) => t.sources.includes(aid));
      if (match) return match.id;
    }
    return null;
  }

  private buildModelCards(graph: GraphPayload, quotas: QuotaCard[], routing: RoutingSnapshot | null): ModelCardItem[] {
    const sessions: any[] = Array.isArray(this.lastSessionList?.rows) ? this.lastSessionList.rows : [];
    const snapSessions: any[] = Array.isArray(this.lastSnapshot?.sessions) ? this.lastSnapshot.sessions : [];
    const routeById = new Map((routing?.candidates || []).map((c) => [c.id, c]));

    const specs: {
      id: string;
      vendorFilter: string;
      name: string;
      shortName: string;
      avatarKey: string;
      monoIcon: boolean;
      lightColor: string;
      darkColor: string;
      quotaId: string;
      sources: string[];
    }[] = [
      { id: 'antigravity', vendorFilter: 'Antigravity', name: 'Antigravity · Gemini', shortName: 'Gemini', avatarKey: 'antigravity.png', monoIcon: false, lightColor: '#305DC8', darkColor: '#93B2FF', quotaId: 'antigravity-gemini', sources: ['antigravity', 'gemini'] },
      { id: 'codex', vendorFilter: 'Codex', name: 'Codex · GPT', shortName: 'Codex', avatarKey: 'chatgpt.png', monoIcon: true, lightColor: '#087967', darkColor: '#69DABE', quotaId: 'codex', sources: ['codex'] },
      { id: 'claude', vendorFilter: 'Claude', name: 'Claude 桌面', shortName: 'Claude', avatarKey: 'sonnet56.png', monoIcon: false, lightColor: '#AB5140', darkColor: '#F39C80', quotaId: 'claude', sources: ['claude'] },
      { id: 'deepseek', vendorFilter: 'DeepSeek', name: 'DeepSeek API', shortName: 'DeepSeek', avatarKey: 'dsh-flash.png', monoIcon: false, lightColor: '#2259CE', darkColor: '#90B6FF', quotaId: 'deepseek', sources: ['deepseek'] },
      { id: 'alma', vendorFilter: 'Alma', name: 'Alma 宿主', shortName: 'Alma', avatarKey: 'alma.png', monoIcon: false, lightColor: '#776047', darkColor: '#DABD96', quotaId: '', sources: ['alma'] },
    ];

    return specs.map((sp) => {
      const q = sp.quotaId ? quotas.find((x) => x.id === sp.quotaId) : undefined;
      const rc = routeById.get(sp.id as any);
      const matchedRows = sessions.filter((r) => sp.sources.includes(String(r.source || '').toLowerCase()) && !isExcludedCoordinator(r.model, r.source));
      const matchedSnap = snapSessions.filter((s) => sp.sources.includes(String(s.source || '').toLowerCase()));
      const liveTokens = matchedRows.reduce((sum, r) => sum + Number(r.total || 0), 0);
      const activeSessionsCount = matchedSnap.filter((s) => s.state === 'running').length;
      const latestSessionId = matchedRows[0]?.id || matchedSnap[0]?.id || '';

      // Prefer live measured speed from active node, then window average speed
      const liveNode = graph.nodes.find((n) => sp.sources.includes(n.host) && n.speed?.live && n.speed?.value !== null);
      const winSpeed = this.quotaSpeedForHost(sp.id,quotas);
      const speedTokPerSec = liveNode?.speed?.value ?? winSpeed ?? null;
      const isLiveSpeed = Boolean(liveNode?.speed?.live);
      const speedBasis = isLiveSpeed ? '实时实测' : winSpeed !== null ? '窗口均速' : '待采样';

      return {
        id: sp.id,
        vendorFilter: sp.vendorFilter,
        name: sp.name,
        shortName: sp.shortName,
        avatarKey: sp.avatarKey,
        monoIcon: sp.monoIcon,
        lightColor: sp.lightColor,
        darkColor: sp.darkColor,
        liveTokens,
        speedTokPerSec,
        speedLabel: speedTokPerSec !== null ? `${speedTokPerSec} tok/s` : '待采样',
        speedBasis,
        isLiveSpeed,
        usedPercent: q?.usedPercent ?? null,
        displayQuota: q?.displayValue || (sp.id === 'alma' ? '在线' : '待核查'),
        remainingText: q?.remainingText || (sp.id === 'alma' ? '本地主宿主会话' : '暂未读取'),
        status: q?.status || (sp.id === 'alma' ? 'normal' : 'unknown'),
        routeTag: rc?.routeLabel || (sp.id === 'alma' ? '宿主会话' : '待核查'),
        routeReason: rc?.reason || (sp.id === 'alma' ? '主聊天与上下文中心' : ''),
        autoEligible: Boolean(rc?.autoEligible),
        activeSessionsCount,
        latestSessionId,
      };
    });
  }

  private buildTaskUsageSummary(nodes: FlowNode[]): TaskUsageSummary {
    const agg = new Map<string, { key: string; label: string; tokens: number; lightColor: string; darkColor: string }>();
    let totalTokens = 0;
    let peakSpeed = 0;
    for (const n of nodes) {
      const tk = Number(n.tokens?.total || 0);
      totalTokens += tk;
      if (n.status==='running' && n.speed?.live && n.speed.value && n.speed.value > peakSpeed) peakSpeed = n.speed.value;
      if (tk > 0) {
        const cur = agg.get(n.host) || { key: n.host, label: n.shortModel, tokens: 0, lightColor: n.lightColor, darkColor: n.darkColor };
        cur.tokens += tk;
        agg.set(n.host, cur);
      }
    }
    const denom = totalTokens || 1;
    const byModel = [...agg.values()]
      .sort((a, b) => b.tokens - a.tokens)
      .map((x) => ({ ...x, share: Math.round((x.tokens / denom) * 1000) / 10 }));
    return {
      totalTokens,
      peakSpeed: Math.round(peakSpeed * 10) / 10,
      sessionCount: nodes.length,
      runningCount: nodes.filter((n) => n.status === 'running').length,
      doneCount: nodes.filter((n) => n.status === 'done').length,
      attentionCount: nodes.filter((n) => n.status === 'blocked' || n.status === 'waiting').length,
      byModel,
    };
  }

  private detectTopologyMode(nodes: FlowNode[]): GraphPayload['topologyMode'] {
    const fanouts = nodes.filter((n) => (n.fanOutCount || 0) >= 2).length;
    const converges = nodes.filter((n) => (n.fanInCount || 0) >= 2).length;
    if (fanouts >= 2 || (fanouts >= 1 && converges >= 2)) return 'multi-wave';
    if (fanouts >= 1 || converges >= 1) return 'fanout-fanin';
    return 'linear';
  }

  buildLiveGraph(quotas=this.buildQuotas()): GraphPayload {
    const sessions: any[] = Array.isArray(this.lastSnapshot?.sessions) ? this.lastSnapshot.sessions : [];
    const byId = new Map<string, any>(sessions.filter((s) => s?.id).map((s) => [s.id, s]));

    // Build causal graph ONLY from genuinely connected sessions (parentId / exchange) + currently active threads
    const chosenIds = new Set<string>();
    const rawEdges: GraphPayload['edges'] = [];

    // 1. Always include currently running / waiting sessions and their parents
    for (const s of sessions) {
      if (!s?.id) continue;
      if (s.state === 'running' || s.state === 'waitingForApproval') {
        chosenIds.add(s.id);
        let p = s.parentId;
        let guard = 0;
        while (p && byId.has(p) && guard < 5) {
          chosenIds.add(p);
          p = byId.get(p).parentId;
          guard++;
        }
      }
    }

    // 2. Include children of currently chosen nodes (subagents fanned out from active planner)
    for (const s of sessions) {
      if (s?.parentId && chosenIds.has(s.parentId) && chosenIds.size < 16) {
        chosenIds.add(s.id);
      }
    }

    // 3. Include the most recent causal exchange chain (up to 12 edges) so user sees true inter-agent thought flow
    const recentEx = this.lastExchanges.slice(0, 12);
    for (const ex of recentEx) {
      if (chosenIds.size >= 16) break;
      if (ex.fromSession && ex.toSession && ex.fromSession !== ex.toSession) {
        const hasFrom = byId.has(ex.fromSession);
        const hasTo = byId.has(ex.toSession);
        if (hasFrom || hasTo) {
          if (hasFrom) chosenIds.add(ex.fromSession);
          if (hasTo) chosenIds.add(ex.toSession);
        }
      }
    }

    // 4. Fallback: if sparse, pick top 6 most recent connected/parent-child sessions (never dump 20 unrelated old items)
    if (chosenIds.size < 3) {
      const sorted = [...sessions]
        .filter((s) => s?.id)
        .sort((a, b) => (Date.parse(b.updatedAt || b.lastMessageAt || '') || 0) - (Date.parse(a.updatedAt || a.lastMessageAt || '') || 0));
      for (const s of sorted) {
        if (chosenIds.size >= 6) break;
        chosenIds.add(s.id);
        if (s.parentId && byId.has(s.parentId)) chosenIds.add(s.parentId);
      }
    }

    // Add Alma generating thread as root context if present
    const almaActive = this.currentThread();
    const extraNodes: any[] = [];
    if (almaActive) {
      const aid = `alma:${almaActive.id}`;
      chosenIds.delete(aid);
      const prior=byId.get(aid);
      const action=this.actions.get(almaActive.id);
      extraNodes.push({...prior,id:aid,source:'alma',client:'Alma',
        title:action && (almaActive.isGenerating || !action.active) ? action.title : almaActive.title || 'Alma 主会话',
        modelName:almaActive.model || prior?.modelName, model:almaActive.model || prior?.model || 'alma',
        state:almaActive.isGenerating?'running':'idle',updatedAt:almaActive.updatedAt,parentId:null,hostThread:true});
      for(const link of this.leads.filter(c=>c.thread===almaActive.id)){
        const id='alma:'+link.id;
        chosenIds.delete(id);
        const labels:Record<string,string>={working:'运行中',starting:'启动中',needs_you:'待处理',idle:'空闲',done:'已结束',error:'出错',stopped:'已停止',missing:'不可用'};
        extraNodes.push({...byId.get(id),id,source:'alma',client:'Alma Lead',model:link.model||link.agent,
          modelName:link.model||link.agent,title:link.title||'子线程 '+link.n,lead:link.n,
          state:link.state==='working'?'running':['starting','needs_you','error','missing'].includes(link.state)?'unverified':'idle',
          leadLabel:labels[link.state]||'状态未知',updatedAt:link.updatedAt,parentId:aid});
      }
      for(const c of this.children.filter(c=>c.thread===almaActive.id)){
        extraNodes.push({id:'subagent:'+c.id,source:'alma',client:'Alma',model:c.name,title:c.title,
          state:'running',updatedAt:c.startedAt,parentId:aid});
      }
    }

    const items = [
      ...extraNodes,
      ...[...chosenIds].map((id) => byId.get(id)).filter(Boolean),
    ];
    const index=new Map<string,any>((this.lastSessionList?.rows||[]).map((r:any)=>[r.id,r]));
    const members=new Map<string,any>();
    for(const task of this.lastTaskList?.tasks||[]){
      for(const member of task.sessionBreakdown||[])if(member.parentId)members.set(member.id,member);
    }
    for(let i=0;i<items.length;i++){
      const m=members.get(items[i].id);
      const row=index.get(items[i].id);
      // Only explicit client bindings can link an ACP root to the selected host.
      if(row?.acp && row.threadId && row.threadId===almaActive?.id && !row.parentId && !items[i].parentId && !items[i].id.startsWith('alma:'))
        items[i]={...items[i],parentId:'alma:'+row.threadId};
      if(row?.total && !items[i].tokens && items[i].id.startsWith('alma:'))
        items[i]={...items[i],tokens:row.total,usage:row.usage};
      if(m && !items[i].hostThread && !items[i].lead)items[i]={...items[i],parentId:items[i].parentId||m.parentId,agentName:m.agentName};
    }
    const idSet = new Set(items.map((x) => x.id));

    // Collect clean deduplicated causal edges
    const parentIdsMap = new Map<string, string[]>();
    for (const s of items) {
      if (s.parentId && idSet.has(s.parentId) && s.parentId !== s.id) {
        rawEdges.push({ id: `p:${s.parentId}->${s.id}`, from: s.parentId, to: s.id, kind: 'parent' });
        if (!parentIdsMap.has(s.id)) parentIdsMap.set(s.id, []);
        parentIdsMap.get(s.id)!.push(s.parentId);
      }
    }
    // Exchange edges (deduped by from->to pair to prevent visual spaghetti)
    const seenPair = new Set<string>();
    for (const ex of this.lastExchanges) {
      if (idSet.has(ex.fromSession) && idSet.has(ex.toSession) && ex.fromSession !== ex.toSession) {
        const pairKey = `${ex.fromSession}->${ex.toSession}`;
        if (seenPair.has(pairKey)) continue;
        seenPair.add(pairKey);
        rawEdges.push({ id: `ex:${ex.id}`, from: ex.fromSession, to: ex.toSession, kind: ex.replyTo ? 'reply' : 'exchange' });
        if (!parentIdsMap.has(ex.toSession)) parentIdsMap.set(ex.toSession, []);
        if (!parentIdsMap.get(ex.toSession)!.includes(ex.fromSession)) {
          parentIdsMap.get(ex.toSession)!.push(ex.fromSession);
        }
      }
    }

    const nodes: FlowNode[] = items
      .filter((s) => !isExcludedCoordinator(s.modelName || s.model, s.clientId || s.source))
      .map((s, idx) => {
      const tsMs = Math.max(Date.parse(s.updatedAt || s.lastMessageAt || '')||0,s.id.startsWith('alma:')?this.actions.get(s.id.slice(5))?.at||0:0) || this.since;
      const ident = resolveModelIdentity(s.modelName || s.model || '', s.clientId || s.source || '', this.appearances);
      const isRunning = s.state === 'running';
      const isWaiting = s.state === 'waitingForApproval';
      const isUnverified = s.state === 'unverified';
      const status: FlowNode['status'] = isRunning ? 'running' : isWaiting ? 'waiting' : isUnverified ? 'waiting' : 'done';
      const statusLabel = s.leadLabel || (isRunning ? '运行中' : isWaiting ? '待审批' : isUnverified ? '待核对' : s.hostThread?'空闲':'已完成');
      const u = s.usage;
      const hasTokens = typeof s.tokens === 'number' && s.tokens > 0;
      const tokens = hasTokens
        ? {
            total: Number(s.tokens),
            input: Number(u?.input || 0),
            output: Number(u?.output || 0),
            reasoning: Number(u?.reasoning || 0),
            cacheRead: Number(u?.cacheRead || u?.read || 0),
          }
        : null;
      const cleanTitle = /^Conversation emotion system/i.test(s.title||'') ? (isRunning?'正在处理当前任务':'对话记录') : redactText(s.title || s.id, this.config.maskEmails).slice(0, 100);
      const project = redactText(s.project || s.cwd || '', this.config.maskEmails);

      return {
        id: s.id,
        order: idx + 1,
        stage: 's1',
        parentIds: parentIdsMap.get(s.id) || [],
        time: fmtClock(tsMs),
        timeRange: isRunning ? `${fmtClock(tsMs)} → 进行中` : fmtClock(tsMs),
        tsMs,
        completedAtMs: status === 'done' ? tsMs : undefined,
        durationLabel: isRunning ? '活跃回合' : (s.client || ident.host),
        modelName: s.id.startsWith('subagent:') ? s.model : ident.displayName,
        shortModel: s.agentName || (s.id.startsWith('subagent:') ? s.model : ident.shortName),
        modelKey: ident.key,
        host: ident.host,
        avatarKey: ident.avatarKey,
        monoIcon: ident.monoIcon,
        lightColor: ident.lightColor,
        darkColor: ident.darkColor,
        status,
        statusLabel,
        leadNo:s.lead, directParent:s.parentId,
        roleTag: s.lead ? 'Lead 子线程 #'+s.lead : s.parentId ? '子代理分叉' : (s.source === 'alma' ? '宿主发起' : (s.client || '主会话')),
        actionTitle: cleanTitle,
        summary: project ? `工作区：${project}` : `来源：${s.client || ident.host}`,
        details: [
          `会话标识：${s.id}`,
          `模型：${ident.displayName}（宿主：${s.client || s.source || ident.host}）`,
          `状态：${statusLabel}${s.parentId ? ` · 上游 ${s.parentId.slice(0, 18)}…` : ''}`,
          ...(project ? [`目录：${project}`] : []),
        ],
        artifact: s.project ? path.basename(s.project) : (s.client || '实时会话'),
        tokens,
        speed: this.speedForSession(s.id, isRunning, ident.host,quotas),
        sessionId: s.id,
        x: 0,
        y: 0,
      };
    });

    // Merge live orchestrated waves (1→N fan-out & N→1 convergence) from ModelOrchestrator
    if (this.orchestrator) {
      const overlay = this.orchestrator.getLiveOverlay();
      for (const on of overlay.nodes) {
        if (nodes.some((n) => n.id === on.id)) continue;
        nodes.push({
          id: on.id,
          order: nodes.length + 1,
          stage: 's1',
          parentIds: on.parentIds,
          time: fmtClock(on.startedAtMs),
          timeRange: on.completedAtMs ? `${fmtClock(on.startedAtMs)} → ${fmtClock(on.completedAtMs)}` : `${fmtClock(on.startedAtMs)} → 执行中`,
          tsMs: on.startedAtMs,
          completedAtMs: on.completedAtMs,
          durationLabel: on.durationMs ? `${(on.durationMs / 1000).toFixed(1)}s` : (on.status === 'running' ? '执行中' : '后台编排'),
          modelName: on.modelName,
          shortModel: on.shortModel,
          modelKey: on.host,
          host: on.host,
          avatarKey: on.avatarKey,
          monoIcon: on.monoIcon,
          lightColor: on.lightColor,
          darkColor: on.darkColor,
          status: on.status,
          statusLabel: on.statusLabel,
          roleTag: on.role === 'fanout' ? '扇出派发' : on.role === 'converge' ? '汇聚定稿' : on.role === 'parallel' ? '并行执行' : '后台执行',
          actionTitle: on.title,
          summary: on.summary+(on.tokensEst>0?' · 估算 '+on.tokensEst+' tok':''),
          details: on.outputPreview ? on.outputPreview.split('\n').filter(Boolean).slice(0, 8) : [on.summary],
          artifact: on.runId,
          tokens: null,
          speed: { value: on.speedTokPerSec, unit: 'tok/s', basis: on.speedTokPerSec ? '后台实测/均速' : '等待输出样本', live: on.status === 'running' },
          topologyRole: on.role,
          x: 0,
          y: 0,
        });
      }
      for (const oe of overlay.edges) {
        rawEdges.push(oe);
      }
    }

    const validNodeIds = new Set(nodes.map((n) => n.id));
    const uniqueEdges = [...new Map(rawEdges.filter((e) => validNodeIds.has(e.from) && validNodeIds.has(e.to)).map((e) => [e.id, e])).values()];
    const { stages, vflowPlan, worldWidth, worldHeight } = layoutDAG(nodes, uniqueEdges, (idx, list, meta) => {
      const hasRun = list.some((n) => n.status === 'running');
      const allDone = list.length > 0 && list.every((n) => n.status === 'done');
      let topologyBadge = '';
      let tag = '';
      if (meta.maxFanOut >= 2) {
        tag = idx === 0 ? '发起扇出' : '分叉扩散';
        topologyBadge = `1→${meta.maxFanOut} 扇出`;
      } else if (meta.maxFanIn >= 2) {
        tag = '多路汇聚';
        topologyBadge = `${meta.maxFanIn}→1 汇聚`;
      } else if (list.length >= 2) {
        tag = `${list.length} 路并行`;
        topologyBadge = `${list.length} 路并行`;
      } else if (idx === 0) {
        tag = '任务发起';
        topologyBadge = '起点';
      } else if (meta.isLast && allDone) {
        tag = '收尾完成';
        topologyBadge = '已完成';
      } else if (hasRun) {
        tag = '活跃执行';
        topologyBadge = '进行中';
      } else {
        tag = '接力推进';
        topologyBadge = '接力';
      }
      return {
        label: `波次 ${idx + 1} · ${tag}`,
        shortLabel: `W${idx + 1} ${tag.slice(0, 2)}`,
        topologyBadge,
      };
    });

    const totalTokens = nodes.reduce((sum, n) => sum + (n.tokens?.total || 0), 0);
    const peakSpeed = nodes.filter(n=>n.status==='running' && n.speed?.live).reduce((m,n)=>Math.max(m,n.speed.value||0),0);
    const taskUsageSummary = this.buildTaskUsageSummary(nodes);
    const topologyMode = this.detectTopologyMode(nodes);

    return {
      scope: 'live',
      title: '全局实时协同思维流',
      subtitle: `${nodes.length} 个关联节点 · ${uniqueEdges.length} 条因果连线`,
      topologyMode,
      stages,
      vflowPlan,
      nodes,
      edges: uniqueEdges,
      totalTokens,
      runningCount: nodes.filter((n) => n.status === 'running').length,
      blockedCount: nodes.filter((n) => n.status === 'blocked' || n.status === 'waiting').length,
      peakSpeed,
      worldWidth,
      worldHeight,
      taskUsageSummary,
    };
  }

  async buildTaskGraph(taskId: string, fast=false): Promise<{ graph: GraphPayload; detail: any }> {
    const quotas=this.buildQuotas();
    const cached=fast && !this.dirtyIndex.has('tasks') && !this.indexWork && this.lastTaskList?.tasks?.find((t:any)=>t.id===taskId && t.autoGrouped);
    const detail = cached ? {task:cached} : await this.hudChat.getTaskDetail(taskId);
    const taskMeta = detail?.task || {};
    const title = redactText(taskMeta.title || taskId, this.config.maskEmails);

    // Case 1: Auto-grouped workspace task -> build rich 1→N→1 session topology WITH real token & speed metrics!
    const breakdown: any[] = Array.isArray(taskMeta.sessionBreakdown) ? taskMeta.sessionBreakdown : [];
    if (taskMeta.autoGrouped && breakdown.length >= 1) {
      const snapSessions: any[] = Array.isArray(this.lastSnapshot?.sessions) ? this.lastSnapshot.sessions : [];
      const snapById = new Map<string, any>(snapSessions.map((s) => [s.id, s]));
      const ordered = [...breakdown].sort((a, b) => (a.ts || 0) - (b.ts || 0));
      const nodes: FlowNode[] = [];
      const edges: GraphPayload['edges'] = [];

      const hostItem = ordered.find((x) => x.isHost || x.source === 'alma') || ordered[0];
      ordered.forEach((b, idx) => {
        const snap = snapById.get(b.id);
        const ident = resolveModelIdentity(b.rawModel || b.model || '', b.source || '', this.appearances);
        const isRunning = snap?.state === 'running' || (b.source === 'alma' && this.lastAlmaThreads.some((t) => `alma:${t.id}` === b.id && t.isGenerating));
        const isWaiting = snap?.state === 'waitingForApproval';
        const status: FlowNode['status'] = isRunning ? 'running' : isWaiting ? 'waiting' : 'done';
        const statusLabel = isRunning ? '运行中' : isWaiting ? '待审批' : '已完成';
        const u = b.usage || {};
        const tok = Number(b.total || 0);
        const tsMs = Number(b.ts || Date.now());
        nodes.push({
          id: b.id,
          order: idx + 1,
          stage: 's1',
          parentIds: [],
          time: fmtClock(tsMs),
          timeRange: isRunning ? `${fmtClock(tsMs)} → 进行中` : fmtClock(tsMs),
          tsMs,
          completedAtMs: status === 'done' ? tsMs : undefined,
          durationLabel: b.isHost ? '主宿主会话' : (ident.host || b.source),
          modelName: ident.displayName,
          shortModel: ident.shortName,
          modelKey: ident.key,
          host: ident.host,
          avatarKey: ident.avatarKey,
          monoIcon: ident.monoIcon,
          lightColor: ident.lightColor,
          darkColor: ident.darkColor,
          status,
          statusLabel,
          roleTag: b.isHost ? '宿主发起' : '串联子会话',
          actionTitle: redactText(b.title || b.id, this.config.maskEmails).slice(0, 42),
          summary: `${tok > 0 ? `${tok.toLocaleString('zh-CN')} tok` : '无增量记录'} · ${taskMeta.workspace || '同工作区串联'}`,
          details: [
            `工作区：${taskMeta.workspace || ''}`,
            `模型：${ident.displayName}（来源：${b.source}）`,
            `会话累计：${tok.toLocaleString('zh-CN')} tok（入 ${Number(u.input || 0).toLocaleString()} / 出 ${Number(u.output || 0).toLocaleString()} / 缓存 ${Number(u.read || 0).toLocaleString()}）`,
            `状态：${statusLabel}`,
          ],
          artifact: taskMeta.workspace ? path.basename(taskMeta.workspace) : '自动聚群',
          tokens: tok > 0 ? {
            total: tok,
            input: Number(u.input || 0),
            output: Number(u.output || 0),
            reasoning: Number(u.reasoning || 0),
            cacheRead: Number(u.read || 0),
          } : null,
          speed: this.speedForSession(b.id, isRunning, ident.host,quotas),
          sessionId: b.id,
          taskId,
          x: 0,
          y: 0,
        });
      });

      const links = new Set<string>();
      const connect = (from:string,to:string,kind:any)=>{
        const n=nodes.find(n=>n.id===to);
        if(!n || from===to || !nodes.some(n=>n.id===from)||links.has(from+'>'+to))return;
        links.add(from+'>'+to); n.parentIds.push(from);
        edges.push({id:'group:'+from+'>'+to,from,to,kind});
      };
      for(const b of ordered) connect(b.parentId || snapById.get(b.id)?.parentId,b.id,'parent');
      for(const e of this.lastExchanges)connect(e.fromSession,e.toSession,e.replyTo?'reply':'exchange');
      const live=this.buildLiveGraph(quotas);
      for(const n of live.nodes){
        const i=nodes.findIndex(x=>x.id===n.id);
        if(i>=0 && ((n as any).leadNo||n.status==='running'|| n.id==='alma:'+this.focused)){
          const old=nodes[i];nodes[i]={...n,parentIds:old.parentIds,tokens:n.tokens||old.tokens,taskId};
        }else if(i<0 && ((n as any).leadNo||n.id.startsWith('subagent:')) && n.parentIds.some(id=>nodes.some(x=>x.id===id))){
          nodes.push({...n,parentIds:[]});connect(n.parentIds[0],n.id,'parent');
        }
      }

      for(const n of live.nodes)if((n as any).leadNo)connect((n as any).directParent,n.id,'parent');
      const { stages, vflowPlan, worldWidth, worldHeight } = layoutDAG(nodes, edges, (idx, list, meta) => {
        const lbl = meta.maxFanOut >= 2 ? '主控扇出' : meta.maxFanIn >= 2 ? '汇总汇聚' : list.length > 1 ? `${list.length} 路并行` : idx === 0 ? '任务发起' : meta.isLast ? '最新推进' : '接力推进';
        const badge = meta.maxFanOut >= 2 ? `1→${meta.maxFanOut}` : meta.maxFanIn >= 2 ? `${meta.maxFanIn}→1` : list.length > 1 ? `${list.length} 路并行` : '接力';
        return { label: `波次 ${idx + 1} · ${lbl}`, shortLabel: `W${idx + 1} ${lbl.slice(0, 2)}`, topologyBadge: badge };
      });
      const taskUsageSummary = this.buildTaskUsageSummary(nodes);
      return {
        graph: {
          scope: taskId,
          title,
          subtitle: `自动聚群 · ${nodes.length} 个关联会话 · ${edges.length} 条因果连线`,
          topologyMode: this.detectTopologyMode(nodes),
          stages,
          vflowPlan,
          nodes,
          edges,
          totalTokens: taskUsageSummary.totalTokens,
          runningCount: taskUsageSummary.runningCount,
          blockedCount: taskUsageSummary.attentionCount,
          peakSpeed: taskUsageSummary.peakSpeed,
          worldWidth,
          worldHeight,
          taskUsageSummary,
        },
        detail,
      };
    }

    const msgs: any[] = Array.isArray(detail?.messages) ? detail.messages : [];

    const nodes: FlowNode[] = [];
    const edges: GraphPayload['edges'] = [];
    const eventToNodeId = new Map<string, string>();
    const nodeIds = new Set<string>();

    msgs.forEach((m, idx) => {
      if (!m.sharedID && isExcludedCoordinator(m.model || m.who, m.who)) return;
      const nodeId = m.event || `msg-${idx}`;
      if (m.event) eventToNodeId.set(m.event, nodeId);
      nodeIds.add(nodeId);
      const ident = resolveModelIdentity(m.model || m.who || '', m.who || '', this.appearances);
      const bodyStr = redactText(m.body || '', this.config.maskEmails);
      const isBlocked = /受阻|BLOCKED|停止线/i.test(bodyStr.slice(0, 140));
      const isWaiting = /待核对|待确认|待批/i.test(bodyStr.slice(0, 90)) || Boolean(m.registration);
      const isDispatch = Boolean(m.dispatch) || bodyStr.startsWith('【桌面派单');
      const status: FlowNode['status'] = isBlocked ? 'blocked' : isDispatch ? 'dispatched' : isWaiting ? 'waiting' : 'done';
      const statusLabel = isBlocked ? '受阻' : isDispatch ? '已派单' : isWaiting ? '待核对' : '已回稿';
      const firstLine = bodyStr.split('\n').map((x) => x.trim()).find(Boolean) || statusLabel;

      const parents: string[] = [];
      if (m.reply && eventToNodeId.has(m.reply)) parents.push(eventToNodeId.get(m.reply)!);
      else if (m.quoted && eventToNodeId.has(m.quoted)) parents.push(eventToNodeId.get(m.quoted)!);


      nodes.push({
        id: nodeId,
        order: idx + 1,
        stage: 's1',
        parentIds: parents,
        time: fmtClock(m.ts || 0),
        timeRange: fmtClock(m.ts || 0),
        tsMs: m.ts || 0,
        durationLabel: m.to ? `→ ${redactText(m.to, true)}` : statusLabel,
        modelName: ident.displayName,
        shortModel: ident.shortName,
        modelKey: ident.key,
        host: ident.host,
        avatarKey: ident.avatarKey,
        monoIcon: ident.monoIcon,
        lightColor: ident.lightColor,
        darkColor: ident.darkColor,
        status,
        statusLabel,
        roleTag: isDispatch ? '派单' : m.role === 'peer' ? '群聊回稿' : '主持记录',
        actionTitle: firstLine.slice(0, 40),
        summary: bodyStr.slice(0, 180),
        details: bodyStr.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 10),
        artifact: Array.isArray(m.files) && m.files.length ? `${m.files.length} 个交接文件` : (m.event || '群聊消息'),
        tokens: null,
        speed: { value: this.quotaSpeedForHost(ident.host,quotas), unit: 'tok/s', basis: this.quotaSpeedForHost(ident.host,quotas) ? '窗口均速' : '群聊回执无增量采样', live: false },
        taskId,
        eventId: m.event || undefined,
        completedAtMs: status === 'done' ? (m.ts || 0) : undefined,
        x: 0,
        y: 0,
      });
    });

    for (const n of nodes) {
      for (const pid of n.parentIds) {
        if (nodeIds.has(pid)) {
          edges.push({ id: `tk:${pid}->${n.id}`, from: pid, to: n.id, kind: 'reply' });
        }
      }
    }

    const { stages, vflowPlan, worldWidth, worldHeight } = layoutDAG(nodes, edges, (idx, list, meta) => {
      const hasDispatch = list.some((n) => n.status === 'dispatched');
      let lbl = idx === 0 ? '发起首稿' : hasDispatch ? '并发派单' : list.length > 1 ? '并行评审' : meta.isLast ? '汇总定稿' : '接力回应';
      let badge = meta.maxFanOut >= 2 ? `1→${meta.maxFanOut}` : meta.maxFanIn >= 2 ? `${meta.maxFanIn}→1` : list.length > 1 ? `${list.length} 路并行` : '接力';
      return { label: `波次 ${idx + 1} · ${lbl}`, shortLabel: `W${idx + 1} ${lbl.slice(0, 2)}`, topologyBadge: badge };
    });

    return {
      graph: {
        scope: taskId,
        title,
        subtitle: `${nodes.length} 条任务群记录 · ${edges.length} 条因果/引用连线`,
        stages,
        vflowPlan,
        nodes,
        edges,
        totalTokens: 0,
        runningCount: 0,
        blockedCount: nodes.filter((n) => n.status === 'blocked' || n.status === 'waiting').length,
        peakSpeed: 0,
        worldWidth,
        worldHeight,
      },
      detail,
    };
  }

  async buildStatistics(
    range: 'today' | '7d' | '30d' | '90d' | '1y' = '30d',
    agentFilter = 'all',
    excludeCacheRead = false,
  ): Promise<StatsDashboardPayload> {
    const daysMap: Record<typeof range, number> = { today: 1, '7d': 7, '30d': 30, '90d': 90, '1y': 365 };
    const daysSpan = daysMap[range] || 30;
    const now = new Date();
    const tzOffsetMs = 8 * 3600_000;
    const localNow = new Date(now.getTime() + tzOffsetMs);
    const y = localNow.getUTCFullYear();
    const m = localNow.getUTCMonth();
    const d = localNow.getUTCDate();
    const endMidnight = new Date(Date.UTC(y, m, d + 1, 0, 0, 0) - tzOffsetMs);
    const startMidnight = new Date(endMidnight.getTime() - daysSpan * 86400_000);
    const fmtISO = (dt: Date) => {
      const l = new Date(dt.getTime() + tzOffsetMs);
      return `${l.getUTCFullYear()}-${String(l.getUTCMonth() + 1).padStart(2, '0')}-${String(l.getUTCDate()).padStart(2, '0')}T00:00:00+08:00`;
    };
    const bucketMinutes: 60 | 1440 = range === 'today' ? 60 : 1440;
    const tokenKinds: ('input' | 'output' | 'reasoning' | 'cacheRead' | 'cacheWrite')[] = excludeCacheRead
      ? ['input', 'output', 'reasoning', 'cacheWrite']
      : ['input', 'output', 'reasoning', 'cacheRead', 'cacheWrite'];

    let raw: any = null;
    try {
      raw = !this.agentHud.isAvailable() ? await this.hudChat.profileUsage(fmtISO(startMidnight),fmtISO(endMidnight),bucketMinutes,excludeCacheRead) : await this.agentHud.getStatistics(fmtISO(startMidnight), fmtISO(endMidnight), 'Asia/Macau', bucketMinutes, tokenKinds);
    } catch {
      raw = null;
    }

    // Build provider list from raw or fallback
    const rawProviders: any[] = Array.isArray(raw?.providers) ? raw.providers : [];
    const availableAgents = ['codex', 'antigravity', 'deepseek', 'alma', 'gemini', 'claude', 'cursor']
      .filter((id) => rawProviders.some((p) => p.id === id) || ['codex', 'antigravity', 'deepseek', 'alma'].includes(id))
      .map((id) => ({
        id,
        name: PROVIDER_META[id]?.name || id,
        avatarKey: PROVIDER_META[id]?.avatarKey || 'hud-main.png',
        monoIcon: Boolean(PROVIDER_META[id]?.monoIcon),
      }));

    const rawBuckets: any[] = Array.isArray(raw?.buckets) ? raw.buckets : [];
    const rawModels: any[] = Array.isArray(raw?.models) ? raw.models : [];

    // Filter buckets/models if agentFilter != 'all'
    const allowedModelIds = new Set(
      agentFilter === 'all'
        ? rawModels.map((mm) => mm.id)
        : rawModels.filter((mm) => mm.provider === agentFilter).map((mm) => mm.id),
    );

    const modelColorMap = new Map<string, string>();
    const rankedModels = rawModels
      .filter((mm) => agentFilter === 'all' || mm.provider === agentFilter)
      .map((mm) => {
        const tk = Number(mm.selectedTokens || 0);
        return {
          id: String(mm.id),
          name: String(mm.name || mm.id),
          provider: String(mm.provider || ''),
          tokens: tk,
          costUSD: Number(mm.cost?.amounts?.USD || 0),
        };
      })
      .sort((a, b) => b.tokens - a.tokens);

    rankedModels.forEach((mm, idx) => {
      modelColorMap.set(mm.id, MODEL_SERIES_COLORS[idx % MODEL_SERIES_COLORS.length]);
    });

    const buckets = rawBuckets.map((b) => {
      const tks = b.tokens || {};
      const byModel: Record<string, number> = {};
      let total = 0;
      let costUSD = 0;
      if (agentFilter === 'all') {
        total = Number(b.selectedTokens || 0);
        costUSD = Number(b.costUSD || 0);
        for (const [mid, val] of Object.entries(b.models || {})) {
          byModel[mid] = Number(val || 0);
        }
      } else {
        for (const [mid, val] of Object.entries(b.models || {})) {
          if (allowedModelIds.has(mid)) {
            const v = Number(val || 0);
            byModel[mid] = v;
            total += v;
          }
        }
        for (const [mid, val] of Object.entries(b.modelCostsUSD || {})) {
          if (allowedModelIds.has(mid)) costUSD += Number(val || 0);
        }
      }
      const tsMs = Date.parse(b.timestamp || '') || 0;
      const ldt = new Date(tsMs + tzOffsetMs);
      const label = range === 'today'
        ? `${String(ldt.getUTCHours()).padStart(2, '0')}:00`
        : `${ldt.getUTCMonth() + 1}/${ldt.getUTCDate()}`;
      return {
        label,
        timestamp: String(b.timestamp || ''),
        total,
        costUSD,
        byModel,
        tokens: {
          input: Number(tks.input || 0),
          output: Number(tks.output || 0),
          reasoning: Number(tks.reasoning || 0),
          cacheRead: Number(tks.cacheRead || 0),
          cacheWrite: Number(tks.cacheWrite || 0),
        },
      };
    });

    const liveQuotas = this.buildQuotas(), quotas=liveQuotas;
    const routing = this.getRouting(quotas);
    const routingById = new Map((routing?.candidates || []).map((c) => [c.id, c]));
    const quotaByProvider: Record<string, string> = {
      codex: 'codex',
      antigravity: 'antigravity-gemini',
      gemini: 'antigravity-gemini',
      claude: 'claude',
      deepseek: 'deepseek',
    };
    const allProviderTotal = rawProviders.reduce((s, p) => s + Number(p.selectedTokens || p.tokens?.total || 0), 0) || 1;
    const providers = rawProviders
      .map((p) => {
        const pid = String(p.id || '');
        const meta = PROVIDER_META[pid] || { name: pid, avatarKey: 'hud-main.png', monoIcon: false, light: '#666', dark: '#aaa' };
        const tks = Number(p.selectedTokens || p.tokens?.total || 0);
        const qCard = liveQuotas.find((q) => q.id === quotaByProvider[pid]) || null;
        const rc = routingById.get(pid as any);
        const spd = this.quotaSpeedForHost(pid,quotas);
        return {
          id: pid,
          name: meta.name,
          avatarKey: meta.avatarKey,
          monoIcon: meta.monoIcon,
          lightColor: meta.light,
          darkColor: meta.dark,
          tokens: tks,
          share: Math.round((tks / allProviderTotal) * 1000) / 10,
          costUSD: Number(p.cost?.amounts?.USD || 0),
          sessions: Number(p.sessionCount || p.sessions || 0),
          cacheReadShare: Number(p.cacheReadShare || 0),
          quota: qCard,
          speedTokPerSec: spd,
          speedLabel: spd !== null ? `${spd} tok/s` : '暂无速率',
          autoRouteState: rc?.routeLabel || (pid === 'alma' ? '宿主会话' : '独立记录'),
        };
      })
      .sort((a, b) => b.tokens - a.tokens);

    // Keep desktop providers and the cash balance visible even with no usage in the selected window.
    for (const extraId of ['claude', 'gemini', 'deepseek']) {
      if (!providers.some((p) => p.id === extraId)) {
        const meta = PROVIDER_META[extraId];
        const qCard = liveQuotas.find((q) => q.id === quotaByProvider[extraId]) || null;
        const rc = routingById.get(extraId as any);
        const spd = this.quotaSpeedForHost(extraId,quotas);
        providers.push({
          id: extraId,
          name: meta.name,
          avatarKey: meta.avatarKey,
          monoIcon: meta.monoIcon,
          lightColor: meta.light,
          darkColor: meta.dark,
          tokens: 0,
          share: 0,
          costUSD: 0,
          sessions: 0,
          cacheReadShare: 0,
          quota: qCard,
          speedTokPerSec: spd,
          speedLabel: spd !== null ? `${spd} tok/s` : '暂无速率',
          autoRouteState: rc?.routeLabel || '待核查',
        });
      }
    }

    const activeProv = agentFilter === 'all' ? null : providers.find((p) => p.id === agentFilter);
    const totalTokens = activeProv
      ? activeProv.tokens
      : Number(raw?.totals?.selectedTokens || buckets.reduce((s, b) => s + b.total, 0));
    const totalCacheRead = Number(raw?.totals?.tokens?.cacheRead || buckets.reduce((s, b) => s + b.tokens.cacheRead, 0));
    const totalAllFive =
      Number(raw?.totals?.tokens?.input || 0) +
      Number(raw?.totals?.tokens?.output || 0) +
      Number(raw?.totals?.tokens?.reasoning || 0) +
      Number(raw?.totals?.tokens?.cacheRead || 0) +
      Number(raw?.totals?.tokens?.cacheWrite || 0);
    const apiCostUSD = activeProv
      ? activeProv.costUSD
      : Number(raw?.totals?.cost?.amounts?.USD || buckets.reduce((s, b) => s + b.costUSD, 0));
    const sessionCount = activeProv
      ? (activeProv.sessions || Math.round(Number(raw?.sessionCount || 0) * (activeProv.share / 100)))
      : Number(raw?.sessionCount || 0);

    // Estimate monthly subscription ROI from known Codex + Antigravity plans
    const planMonthlyUSD = 99.65;
    const planReturnMultiple = apiCostUSD > 0 ? Math.round((apiCostUSD / planMonthlyUSD) * 10) / 10 : null;
    const cacheHitRate = totalAllFive > 0 ? Math.round((totalCacheRead / totalAllFive) * 1000) / 10 : 0;

    // Heatmap: build daily calendar grid from buckets (exact 30d/90d/1y view) + hourly matrix from raw.heatmap
    const hmDaysRaw = buckets.map((b) => {
      const tsMs = Date.parse(b.timestamp || '') || 0;
      const dateStr = tsMs ? localDateKey(tsMs) : b.label;
      const top = Object.entries(b.byModel || {})
        .sort((a, c) => Number(c[1]) - Number(a[1]))
        .slice(0, 3)
        .map(([k]) => String(k).split(':').pop() || k);
      return {
        date: dateStr,
        tokens: Number(b.total || 0),
        level: 0,
        costUSD: Number(b.costUSD || 0),
        topModels: top,
      };
    });
    const maxDayTok = Math.max(1, ...hmDaysRaw.map((x) => x.tokens));
    const hmDays = hmDaysRaw.map((x) => ({
      ...x,
      level: x.tokens <= 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(x.tokens / maxDayTok) * 4))),
    }));
    // Pad heatmap to clean 7-row weeks for GitHub-style calendar feel (min 12 weeks)
    const minCells = 84;
    if (range !== 'today' && hmDays.length < minCells) {
      const firstDate = hmDays[0]?.date ? new Date(hmDays[0].date + 'T00:00:00+08:00') : new Date(now.getTime() - minCells * 86400_000);
      const padCount = minCells - hmDays.length;
      const pads: typeof hmDays = [];
      for (let i = padCount; i >= 1; i--) {
        const pd = new Date(firstDate.getTime() - i * 86400_000);
        pads.push({ date: localDateKey(pd.getTime()), tokens: 0, level: 0, costUSD: 0, topModels: [] });
      }
      hmDays.unshift(...pads);
    }

    const activeDaysList = hmDays.filter((x) => x.tokens > 0);
    const peakDay = hmDays.reduce<{ date: string; tokens: number } | null>(
      (best, cur) => (!best || cur.tokens > best.tokens ? { date: cur.date, tokens: cur.tokens } : best),
      null,
    );
    // Calculate streaks
    let longestStreak = 0;
    let curRun = 0;
    for (const x of hmDays) {
      if (x.tokens > 0) {
        curRun++;
        if (curRun > longestStreak) longestStreak = curRun;
      } else curRun = 0;
    }
    let currentStreak = 0;
    for (let i = hmDays.length - 1; i >= 0; i--) {
      if (hmDays[i].tokens > 0) currentStreak++;
      else if (i < hmDays.length - 1) break;
    }

    // Hourly rhythm: directly sum 2D matrix raw.heatmap.tokens[day][hour]
    const hoursArr = Array.from({ length: 24 }, (_, h) => ({ hour: `${String(h).padStart(2, '0')}:00`, tokens: 0, level: 0 }));
    const hmMatrix: any = raw?.heatmap?.tokens;
    if (Array.isArray(hmMatrix) && hmMatrix.length && Array.isArray(hmMatrix[0])) {
      for (const dayRow of hmMatrix) {
        if (!Array.isArray(dayRow)) continue;
        for (let h = 0; h < Math.min(24, dayRow.length); h++) {
          hoursArr[h].tokens += Number(dayRow[h] || 0);
        }
      }
    } else if (range === 'today') {
      buckets.forEach((b, i) => {
        const idx = Math.min(23, Math.max(0, i));
        hoursArr[idx].tokens = b.total;
      });
    }
    const maxH = Math.max(1, ...hoursArr.map((x) => x.tokens));
    hoursArr.forEach((h) => {
      h.level = h.tokens === 0 ? 0 : Math.min(4, Math.max(1, Math.ceil(Math.sqrt(h.tokens / maxH) * 4)));
    });

    const tail = buckets.slice(-Math.min(14, Math.max(4, buckets.length)));
    const sparkTok = tail.map((b) => b.total);
    const sparkCost = tail.map((b) => b.costUSD);
    const sparkSess = tail.map((b) => (b.total > 0 ? 1 : 0));
    const sparkCache = tail.map((b) => {
      const tot = b.tokens.input + b.tokens.output + b.tokens.reasoning + b.tokens.cacheRead + b.tokens.cacheWrite;
      return tot > 0 ? Math.round((b.tokens.cacheRead / tot) * 100) : 0;
    });

    // Build linked clickable session + group-chat cards for current agentFilter
    const liveGraph = this.buildLiveGraph(quotas);
    const liveStatusBySession = new Map<string, 'running' | 'waiting' | 'done'>(
      liveGraph.nodes.map((n) => [n.sessionId || n.id, n.status === 'running' ? 'running' : n.status === 'waiting' || n.status === 'blocked' ? 'waiting' : 'done']),
    );
    const allSessRows: any[] = Array.isArray(this.lastSessionList?.rows) ? this.lastSessionList.rows : [];
    const sessCards = allSessRows
      .filter((r) => r?.id && !isExcludedCoordinator(r.model, r.source))
      .filter((r) => agentFilter === 'all' || String(r.source || '').toLowerCase() === agentFilter)
      .slice(0, 8)
      .map((r) => {
        const ident = resolveModelIdentity(r.model || '', r.source || '', this.appearances);
        const st = liveStatusBySession.get(r.id) || 'done';
        const sp = this.speedForSession(r.id, st === 'running', ident.host,quotas);
        return {
          id: String(r.id),
          kind: 'session' as const,
          title: redactText(r.title || r.id, this.config.maskEmails).slice(0, 44),
          model: ident.shortName,
          provider: String(r.source || ident.host),
          avatarKey: ident.avatarKey,
          monoIcon: ident.monoIcon,
          lightColor: ident.lightColor,
          darkColor: ident.darkColor,
          tokens: Number(r.total || 0),
          speedText: sp.value !== null ? `${sp.value} tok/s` : '—',
          status: st,
          timeLabel: fmtShortClock(r.ts || 0),
          peersCount: Array.isArray(r.peers) ? r.peers.length : 0,
        };
      });

    const taskCards = this.formatTasksSummary()
      .filter((t) => {
        if (agentFilter === 'all') return true;
        return t.members.some(m => String(m || '').toLowerCase().includes(agentFilter));
      })
      .slice(0, 4)
      .map((t) => ({
        id: String(t.id),
        kind: 'task' as const,
        title: redactText(t.title || t.id, this.config.maskEmails).slice(0, 44),
        model: `${t.members.length || 1} 方群聊`,
        provider: 'group',
        avatarKey: 'HUDMain.png',
        monoIcon: false,
        lightColor: '#0E7A65',
        darkColor: '#5CE0BD',
        tokens: 0,
        speedText: `${t.count} 条发言`,
        status: 'done' as const,
        timeLabel: fmtShortClock(t.updated || t.started || 0),
        peersCount: t.members.length,
      }));

    const recentCards = [...sessCards.slice(0, 6), ...taskCards].slice(0, 10);

    return {
      range,
      agentFilter,
      excludeCacheRead,
      generatedAt: raw?.generatedAt || new Date().toISOString(),
      daysSpan,
      kpis: {
        totalTokens,
        avgTokensPerDay: Math.round(totalTokens / Math.max(1, daysSpan)),
        tokensSpark: sparkTok,
        apiCostUSD: Math.round(apiCostUSD * 100) / 100,
        avgCostPerDay: Math.round((apiCostUSD / Math.max(1, daysSpan)) * 100) / 100,
        costSpark: sparkCost,
        planMonthlyUSD,
        planReturnMultiple,
        planSavedUSD: Math.round(apiCostUSD),
        planSpark: sparkCost,
        sessionCount,
        avgSessionsPerDay: Math.round((sessionCount / Math.max(1, daysSpan)) * 10) / 10,
        sessionSpark: sparkSess,
        cacheHitRate,
        cacheReadTokens: totalCacheRead,
        cacheSpark: sparkCache,
      },
      heatmap: {
        days: hmDays.slice(-180),
        hours: hoursArr,
        activeDays: activeDaysList.length,
        totalDays: hmDays.length || daysSpan,
        avgActiveDayTokens: activeDaysList.length
          ? Math.round(activeDaysList.reduce((s, x) => s + x.tokens, 0) / activeDaysList.length)
          : 0,
        peakDay,
        currentStreak,
        longestStreak,
      },
      buckets,
      peakBucketTokens: Math.max(0, ...buckets.map((b) => b.total)),
      topModels: rankedModels.slice(0, 8).map((mm) => ({ ...mm, color: modelColorMap.get(mm.id) || '#6D9EF8' })),
      providers,
      recentCards,
      availableAgents,
      liveTelemetry: this.buildLiveTelemetry(liveGraph, liveQuotas),
      coverageNotice: raw?.coverage?.notice || null,
    };
  }

  getState(scope = 'live') {
    const quotas = this.buildQuotas();
    const graph = this.buildLiveGraph(quotas);
    const exchanges = this.buildInterAgentMessages();
    const sessionsRows = Array.isArray(this.lastSessionList?.rows) ? this.lastSessionList.rows : [];
    const liveTelemetry = this.buildLiveTelemetry(graph, quotas);
    const routing = this.getRouting(quotas);
    const tasks = this.formatTasksSummary();
    const activeTaskId = this.resolveActiveTaskId(tasks);
    const modelCards = this.buildModelCards(graph, quotas, routing);

    return {
      scope,
      revision: this.revision,
      updatedAt: this.lastUpdateAt || Date.now(),
      config: this.getConfig(),
      connection: this.getConnectionInfo(),
      quotas,
      modelCards,
      activeTaskId,
      totals: this.lastSnapshot?.totals || null,
      approvals: Array.isArray(this.lastSnapshot?.approvals) ? this.lastSnapshot.approvals : [],
      graph,
      exchanges,
      liveTelemetry,
      routing,
      sessions: sessionsRows.filter((r: any) => !isExcludedCoordinator(r.model, r.source)).slice(0, 200).map((r: any) => ({
        id: r.id,
        source: r.source,
        title: r.title,
        model: r.model,
        project: r.project,
        ts: r.ts,
        total: r.total,
        usage: r.usage,
        archived: r.archived,
        collab: r.collab,
        autoTaskId: r.autoTaskId || null,
        peersCount: Array.isArray(r.peers) ? r.peers.length : 0,
      })),
      periods: this.lastSessionList?.periods || null,
      tasks,
      onAC:this.onAC,activity:this.steps,focusedId:this.currentThread()?.id,agents:this.children,relationsOK:this.agentsOK&&this.leadOK,
      almaThreads: this.lastAlmaThreads.slice(0, 15),
    };
  }

  dispose() {
    clearTimeout(this.frame);clearTimeout(this.fsTimer);
    this.disposed = true;
    if(this.fastTimer)clearTimeout(this.fastTimer);
    if (this.debounceTimer) { clearTimeout(this.debounceTimer); this.debounceTimer = null; }
    if (this.pollTimer) { clearInterval(this.pollTimer); this.pollTimer = null; }
    for (const w of this.watchers) { try { w.close(); } catch {} }
    this.watchers = [];
    this.removeAllListeners();
  }
}
