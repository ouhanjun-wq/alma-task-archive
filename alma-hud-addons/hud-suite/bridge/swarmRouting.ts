import type { BackendCandidate, BackendId, RouteTaskType, RoutingSnapshot } from './orchestrator';

export interface Assignment {
  slot: string;
  role?: string;
  brief?: string;
  taskType?: RouteTaskType;
  backend?: BackendId | 'auto';
  modelId?: string;
}
export interface DispatchParams {
  prompt: string;
  title?: string;
  taskType?: RouteTaskType;
  backend?: BackendId | 'auto';
  waveMode?: 'single' | 'fanout';
  dryRun?: boolean;
  parentNodeId?: string;
  allowPayPerUse?: boolean;
  requestId?: string;
  idempotencyKey?: string;
  scope?: string;
  taskId?: string;
  threadId?: string;
  goalItemId?: string;
  goalVersion?: number | string;
  planId?: string;
  assignments?: Assignment[];
}

export interface VerifiedModel {
  backend: 'codex' | 'deepseek' | 'antigravity';
  modelId: string;
  available: boolean;
  authorized: boolean;
  billing: 'included' | 'metered';
  validUntilMs: number;
  usedPercent?: number;
  quotaSource?: string;
  quotaPool?: string;
  quotaCheckedAtMs?: number;
  fiveHourRemaining?: number;
  weeklyRemaining?: number;
  fiveHourResetMs?: number;
  weeklyResetMs?: number;
  speedTokPerSec?: number;
  speedSamples?: number;
}
export interface Lane {
  slotKey: string;
  slot: string;
  role: string;
  backend: BackendId;
  modelId: string;
  modelName: string;
  reason: string;
  taskType: RouteTaskType;
  payPerUse: boolean;
  idempotencyKey: string;
  workBrief: string;
}
export interface DispatchPlan {
  taskKey: string;
  planId: string;
  requestId: string;
  idempotencyKey: string;
  scope: string;
  taskId?: string;
  threadId?: string;
  goalItemId?: string;
  goalVersion: string | number;
  title: string;
  prompt: string;
  taskType: RouteTaskType;
  waveMode: 'single' | 'fanout';
  parentNodeId?: string;
  allowPayPerUse: boolean;
  lanes: Lane[];
}
export interface IsolatedJob {
  taskKey: string;
  slotKey: string;
  goalVersion: number | string;
  backend: BackendId;
  modelId: string;
  slot: string;
  idempotencyKey: string;
  prompt: string;
  prefix: string;
  body: string;
  isolated: true;
  allowDelegation: false;
  allowTopUp: false;
  allowBillingChange: false;
  billing: 'included' | 'metered';
}
export type JobReply =
  | { kind: 'result'; modelId: string; idempotencyKey: string; publicText: string }
  | { kind: 'receipt'; receiptId: string }
  | { kind: 'failed' | 'unknown' };

// Only a trusted host can implement this capability. No RPC field supplies it.
// approve atomically consumes a user action for the exact plan. execute must
// pin the model and account, isolate context, and honour the per-slot key.
export interface SwarmAdapter {
  inventory(): readonly VerifiedModel[];
  approve(plan: DispatchPlan): boolean;
  execute(job: IsolatedJob, onReceipt: (receiptId: string) => void): Promise<JobReply>;
}

export const visuals = {
  codex: { avatarKey: 'chatgpt.png', monoIcon: true, lightColor: '#087967', darkColor: '#69DABE' },
  deepseek: { avatarKey: 'dsh-flash.png', monoIcon: false, lightColor: '#2259CE', darkColor: '#90B6FF' },
  antigravity: { avatarKey: 'antigravity.png', monoIcon: false, lightColor: '#305DC8', darkColor: '#93B2FF' },
  alma: { avatarKey: 'alma.png', monoIcon: false, lightColor: '#776047', darkColor: '#DABD96' },
};
const quotaIds = { codex: 'codex', deepseek: 'deepseek', antigravity: 'antigravity-gemini',
  claude: 'claude', gemini: 'gemini' };
const names = { codex: 'Codex', deepseek: 'Alma · DeepSeek Flash', antigravity: 'Antigravity',
  claude: 'Claude 桌面', gemini: 'Gemini 桌面' };

// Scores encode task preferences only. A quota reading never grants access.
const catalog = [
  { backend: 'deepseek', pattern: /^deepseek:deepseek-flash$/, name: 'Alma · DeepSeek Flash',
    score: { general: 110, fast: 110, design: 40, code: 50, review: 65 } },
  { backend: 'codex', pattern: /^(?:codex:)?gpt-6\.3$/, name: 'Astra · GPT-6.3',
    score: { general: 70, fast: 50, design: 75, code: 100, review: 95 } },
  { backend: 'codex', pattern: /^(?:codex:)?gpt-6\.2$/, name: 'Sol · GPT-6.2',
    score: { general: 65, fast: 55, design: 70, code: 90, review: 85 } },
  { backend: 'codex', pattern: /^(?:codex:)?gpt-6\.1$/, name: 'Terra · GPT-6.1',
    score: { general: 0, fast: 90, design: 0, code: 0, review: 0 } },
  { backend:'antigravity',pattern:/^antigravity-acp:gemini-4-neon$/,name:'Gemini 4 Neon',
    score:{general:80,fast:80,design:100,code:70,review:75} },
  { backend:'antigravity',pattern:/^antigravity-acp:gemini-4-carbon$/,name:'Gemini 4 Carbon',
    score:{general:75,fast:60,design:90,code:80,review:90} },
  { backend:'antigravity',pattern:/^antigravity-acp:gemini-pro-orchestrator-neon$/,name:'Gemini Pro Orchestrator Neon',
    score:{general:80,fast:80,design:100,code:70,review:75} },
  { backend:'antigravity',pattern:/^antigravity-acp:gemini-pro-orchestrator$/,name:'Gemini Pro Orchestrator',
    score:{general:75,fast:60,design:90,code:80,review:90} },
  { backend: 'antigravity', pattern: /^(?:antigravity:)?gemini-neon$/, name: 'Gemini Neon',
    score: { general: 80, fast: 80, design: 100, code: 70, review: 75 } },
  { backend: 'antigravity', pattern: /^(?:antigravity:)?gemini-carbon$/, name: 'Gemini Carbon',
    score: { general: 75, fast: 60, design: 90, code: 80, review: 90 } },
] as const;
const usage = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;
const taskNames = { general: '通用', fast: '轻量', review: '复核', code: '编程', design: '设计' };

export function routingFor(task: RouteTaskType, paid: boolean, inventory: readonly VerifiedModel[],
  quotas: any[], now: number): RoutingSnapshot {
  const candidates: BackendCandidate[] = [];
  for (const id of Object.keys(names) as BackendId[]) {
    const quotaId = quotaIds[id];
    const quota = quotas.find(q => q?.id === quotaId);
    const entries = inventory.filter(m => m?.backend === id);
    for (const m of entries.length ? entries : [undefined]) {
      const spec = catalog.find(c => c.backend === id && typeof m?.modelId === 'string' && c.pattern.test(m.modelId));
      const meter = id === 'deepseek' || m?.billing === 'metered';
      const used = usage(m?.usedPercent);
      const agy = id==='antigravity' && m?.modelId?.startsWith('antigravity-acp:');
      const validAgy = agy && !!m && m.quotaSource==='alma-agy-usage' && m.quotaPool==='Gemini Models' &&
        Number.isFinite(m.quotaCheckedAtMs) && m.quotaCheckedAtMs!<=now && now-m.quotaCheckedAtMs!<60000 &&
        usage(m.fiveHourRemaining)!==null && usage(m.weeklyRemaining)!==null &&
        (m.fiveHourResetMs!>now || (m.fiveHourResetMs===0 && m.fiveHourRemaining===100)) &&
        (m.weeklyResetMs!>now || (m.weeklyResetMs===0 && m.weeklyRemaining===100)) &&
        used===100-Math.min(m.fiveHourRemaining!,m.weeklyRemaining!);
      const pool = id === 'deepseek' || agy ? null : usage(quota?.usedPercent);
      const quotaPercent = pool === null ? used : Math.max(pool, used ?? 0);
      const remainingPercent = quotaPercent === null ? null : Math.round((100 - quotaPercent) * 10) / 10;
      const desktop = id === 'claude' || id === 'gemini';
      const critical = (quotaPercent ?? 0) >= 90 || (!agy && id !== 'deepseek' && quota?.status === 'critical');
      let reason = '';
      if (desktop) reason = '待安全接力，桌面不参与后台自动执行';
      else if (!m || !spec) reason = '缺少已核实的具体型号或隔离执行接口';
      else if (entries.filter(e => e.modelId === m.modelId).length !== 1) reason = '同型号存在多份记录，需核实渠道';
      else if (m.available !== true || !Number.isFinite(m.validUntilMs) || m.validUntilMs <= now)
        reason = '型号不可用或预检已过期';
      else if (agy && !validAgy) reason='AG 同源双窗口无效，请重新预检';
      else if (!spec.score[task]) reason = 'Terra 仅限明确的轻量任务';
      else if (m.authorized !== true) reason = '缺少该型号执行授权';
      else if (m.billing !== 'metered' && m.billing !== 'included') reason = '计费方式未核实';
      else if (id === 'deepseek' && m.billing !== 'metered') reason = 'Flash 按量渠道未核实';
      else if (meter && (!paid || id !== 'deepseek')) reason = '未开放该按量通道';
      else if (id === 'antigravity' && used === null) reason = '缺少该 AG 型号已核实的额度';
      else if (m.usedPercent !== undefined && used === null) reason = '额度数据无效';
      else if (critical) reason = '额度保护，暂停派单';
      const autoEligible = !reason;
      const speedTokPerSec = m && Number.isSafeInteger(m.speedSamples) && m.speedSamples! > 0 &&
        Number.isFinite(m.speedTokPerSec) && m.speedTokPerSec! > 0 ? m.speedTokPerSec! : null;
      const speedBonus = speedTokPerSec === null ? 0 : 10 * (speedTokPerSec / (speedTokPerSec + 60));
      const quotaBonus = remainingPercent === null ? 0 : remainingPercent / 10;
      const score = autoEligible ? spec!.score[task] + speedBonus + quotaBonus : 0;
      if (autoEligible) {
        reason = taskNames[task] + '任务 · ' + (meter ? '已授权 Alma Flash 按量渠道' : '已核实型号及授权')
          + (remainingPercent === null ? '' : ' · 可用 ' + remainingPercent + '%')
          + (speedTokPerSec === null ? '' : ' · 实测 ' + speedTokPerSec + ' tok/s');
      }
      candidates.push({
        id, name: spec?.name ?? names[id], modelId: spec ? m?.modelId : undefined,
        cliPath: '', cliAvailable: false, quotaId, quotaPercent, remainingPercent,
        status: critical ? 'critical' : quotaPercent === null ? 'unknown' : quotaPercent >= 70 ? 'warning' : 'normal',
        speedTokPerSec, payPerUse: meter, autoEligible, score,
        routeLabel: desktop ? '待安全接力' : autoEligible ? '可用' : '不可用', reason,
      });
    }
  }
  candidates.sort((a,b) => b.score - a.score || (a.modelId ?? '').localeCompare(b.modelId ?? ''));
  const best = candidates.find(c => c.autoEligible);
  if (best) best.routeLabel = '推荐';
  return { updatedAt: now, candidates, recommended: best?.id ?? null, recommendedName: best?.name ?? '暂无可用模型',
    recommendedReason: best?.reason ?? '未找到已授权且可核实的隔离通道',
    recommendedSpeed: best?.speedTokPerSec ?? null, recommendedRemaining: best?.remainingPercent ?? null };
}

// Older selectors key every option by BackendId. Show the chosen variant
// exactly once, while leaving all per-model evidence available for inspection.
export function forSelector(snapshot: RoutingSnapshot, selected: BackendCandidate[] = []): RoutingSnapshot {
  const seen = new Set<BackendId>();
  const candidates = [...selected, ...snapshot.candidates].filter(c => {
    if (seen.has(c.id)) return false;
    seen.add(c.id);
    return true;
  });
  return {...snapshot, candidates, modelCandidates:snapshot.candidates};
}
