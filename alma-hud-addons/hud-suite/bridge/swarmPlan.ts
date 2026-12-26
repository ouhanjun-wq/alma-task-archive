import { createHash } from 'node:crypto';
import { redactText } from './sanitize';
import { forSelector, routingFor, type DispatchParams, type DispatchPlan, type Lane, type VerifiedModel, type Assignment } from './swarmRouting';
import type { RouteTaskType, RoutingSnapshot } from './orchestrator';

export const prefix = '仅完成本槽分工，独立给出公开结果和依据，不转派、不对外操作。\n';
const duties: Record<RouteTaskType, string> = {
  general: '独立解决任务', fast: '提取重点并简答', code: '提出实现和测试方案',
  design: '提出设计和取舍依据', review: '独立核查约束、反例和遗漏',
};
export function digest(parts: unknown): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}
function field(v: unknown, limit = 160): string {
  if (typeof v !== 'string' || !v.trim() || v.length > limit || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(v)
    || redactText(v) !== v) throw Error('请核实派单字段、长度及公开范围');
  return v.trim();
}
const key = (v: unknown) => {
  if (v === undefined) return undefined;
  const s = field(v);
  if (/\s/.test(s)) throw Error('标识不能含空白');
  return s;
};
const typeOfTask = (t: RouteTaskType) => {
  if (typeof t !== 'string' || !Object.hasOwn(duties, t)) throw Error('任务类型无效');
  return t;
};
const target = (v: Assignment['backend']) => {
  if (v === undefined) return 'auto';
  if (!['auto','codex','antigravity','deepseek','gemini','claude'].includes(v)) throw Error('不支持该通道');
  return v;
};

export function normalize(p: DispatchParams) {
  const prompt = field(p.prompt, 32768);
  const title = p.title ? field(p.title, 256) : prompt.slice(0, 28);
  const scope = key(p.scope) ?? 'live', taskId = key(p.taskId), threadId = key(p.threadId);
  const goalItemId = key(p.goalItemId), parentNodeId = key(p.parentNodeId);
  const goalVersion = typeof p.goalVersion === 'number' ? p.goalVersion : key(p.goalVersion) ?? 1;
  if (typeof goalVersion === 'number' && (!Number.isSafeInteger(goalVersion) || goalVersion < 0))
    throw Error('目标版本无效');
  const taskType = typeOfTask(p.taskType ?? 'general');
  const waveMode = p.waveMode ?? 'single';
  if (waveMode !== 'single' && waveMode !== 'fanout') throw Error('分工模式无效');
  const multi = waveMode === 'fanout';
  const defaults: Assignment[] = multi ? [{slot:'main'}, {slot:'review', taskType:'review'}] : [{slot:'main'}];
  const input = p.assignments === undefined ? defaults : p.assignments;
  if (!Array.isArray(input) || input.length !== defaults.length) throw Error('执行槽数量与模式不符');
  const backend = target(p.backend);
  const slots = input.map((a, i) => {
    const slot = key(a?.slot);
    if (!slot) throw Error('缺少执行槽');
    const type = typeOfTask(a.taskType ?? defaults[i].taskType ?? taskType);
    if (i === 0 && backend !== 'auto' && a.backend && a.backend !== backend) throw Error('首槽后端冲突');
    return { slot, role: a.role === undefined ? duties[type] : field(a.role, 100), taskType:type,
      backend:target(a.backend ?? (i === 0 ? backend : 'auto')), modelId:key(a.modelId),
      brief:a.brief === undefined ? prompt : field(a.brief, 32768) };
  });
  if (new Set(slots.map(s => s.slot)).size !== slots.length) throw Error('执行槽不可重复');
  const taskKey = digest([scope, taskId, threadId, goalItemId ?? digest(prompt)]);
  const versionKey = digest([taskKey, String(goalVersion)]);
  const requestId = key(p.requestId) ?? versionKey;
  const idempotencyKey = key(p.idempotencyKey) ?? versionKey;
  const base = {taskKey, scope, taskId, threadId, goalItemId, goalVersion, title, prompt, taskType, waveMode,
    parentNodeId, requestId, idempotencyKey, allowPayPerUse:p.allowPayPerUse === true};
  const fingerprint = digest([versionKey, prompt, taskType, waveMode, slots, base.allowPayPerUse]);
  return {base, slots, fingerprint, versionKey};
}

export function planFor(input: ReturnType<typeof normalize>, inventory: readonly VerifiedModel[], quotas: any[], now: number) {
  const {base, slots} = input;
  const routes = slots.map(s => routingFor(s.taskType, base.allowPayPerUse, inventory, quotas, now));
  const options = slots.map((s,i) => routes[i].candidates.filter(c =>
    (s.backend === 'auto' || s.backend === c.id) && (!s.modelId || c.modelId === s.modelId)));
  for (const [i,candidates] of options.entries()) {
    if (!candidates.some(c => c.autoEligible)) return { routing:forSelector(routes[i]),
      error: slots[i].slot + ' · ' + (candidates[0]?.reason ?? '指定型号不可用') };
  }
  // Search the whole pair. A greedy first choice can starve a pinned second slot.
  let selected: RoutingSnapshot['candidates'] = [];
  let best = -1;
  for (const a of options[0].filter(c => c.autoEligible)) {
    if (slots.length === 1) { selected = [a]; break; }
    for (const b of options[1].filter(c => c.autoEligible)) {
      if (a.id === b.id || a.modelId === b.modelId) continue;
      if (a.score + b.score > best) {
        selected = [a,b];
        best = a.score + b.score;
      }
    }
  }
  if (!selected.length) return {routing:forSelector(routes[0]), error:'缺少第二个独立且可用的后端，不重复派发'};
  const lanes: Lane[] = selected.map((c,i) => {
    const s = slots[i];
    const slotKey = digest([base.taskKey, s.slot]);
    const reason = (s.backend !== 'auto' || s.modelId ? '指定通道 · ' : '') + c.name + ' · ' + c.reason;
    return { slot:s.slot, slotKey, role:s.role, backend:c.id, modelId:c.modelId!, modelName:c.name, reason,
      taskType:s.taskType, payPerUse:c.payPerUse, idempotencyKey:digest([slotKey, String(base.goalVersion)]),
      workBrief:prefix + '分工 ' + s.role + '\n题面\n' + s.brief };
  });
  const first = selected[0];
  const routing = {...routes[0], recommended:first.id, recommendedName:first.name, recommendedReason:lanes[0].reason,
    recommendedRemaining:first.remainingPercent, recommendedSpeed:first.speedTokPerSec};
  for (const c of routing.candidates) if (c.autoEligible) c.routeLabel = c === first ? '本次首槽' : '可用';
  // Changing sample rates don't invalidate a binding. A different selected
  // model, price class, instruction, target or stable key always does.
  const planId = digest([base, input.fingerprint, lanes.map(({reason, ...lane}) => lane)]);
  const plan: DispatchPlan = {...base, planId, lanes};
  if (selected[1]) selected[1].routeLabel = '本次第二槽';
  return {plan, routing:forSelector(routing, selected)};
}
