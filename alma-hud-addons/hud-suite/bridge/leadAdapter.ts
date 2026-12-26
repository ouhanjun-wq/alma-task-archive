import {isAgy} from './agyGate';
import { createHash, randomUUID } from 'node:crypto';
import type { DispatchResult } from './orchestrator';
import type { DispatchParams, DispatchPlan, IsolatedJob, JobReply, Lane, SwarmAdapter, VerifiedModel } from './swarmRouting';

// These values are capabilities of the host process, never fields from a webview.
// permissionScope must rotate on any change of provider/account/tools/material ACL.
export interface LeadScope {
  principal: string;
  threadId: string;
  projectId: string;
  scope: string;
  taskId?: string;
  goalItemId: string;
  goalVersion: string | number;
  permissionScope: string;
  materialScope: string;
  allowMetered: boolean;
  agyBinding?: string;
  agyWindows?: string;
}
export interface LeadReview {
  operation: 'lead.dispatch';
  nonce: string;
  expiresAt: number;
  identity: LeadScope;
  plan: DispatchPlan;
  actions: { slot: string; action: 'spawn' | 'send'; child?: string; text: string; context: string }[];
}
export interface LeadHost {
  current(): LeadScope | undefined;
  // Only local Alma model bindings, no alias, auto-fallback or change of billing.
  inventory(): readonly VerifiedModel[];
  ui?: { showConfirmDialog(message: string, opts: { title: string; confirmLabel: string; cancelLabel: string; type: 'warning' }): Promise<boolean> };
  confirm?(review: LeadReview): Promise<boolean>;
  // The host can keep this map across router instances. It contains references, not briefs or replies.
  ledger?: Map<string, LeadRecord>;
  contextWindow?(childId: string): { occupied: number; capacity: number; measuredAt: number } | undefined;
  port?: number;
  fetch?: (url: string, options: RequestInit) => Promise<Response>;
  pollMs?: number;
  attempts?: number;
}
export interface LeadRecord {
  boundary: string;
  state: 'pending' | 'unknown' | 'result' | 'receipt' | 'failed';
  job: string;
  child?: string;
  count: number;
  question?: string;
  answer?: string;
  replyHash?: string;
  receiptId?: string;
  modelId: string;
}
export interface LeadDispatchResult extends DispatchResult {
  leadActions?: Omit<LeadReview['actions'][number], 'text'>[];
  expiresAt?: number;
}
interface Router {
  getPlan(id: string): DispatchPlan | undefined;
  dispatchTask(p: DispatchParams): Promise<DispatchResult>;
}
type Step = { key: string; boundary: string; lane: Lane; before?: LeadRecord; action: LeadReview['actions'][number] };
type Ticket = { plan: DispatchPlan; identity: LeadScope; steps: Step[]; expires: number; request: string; router: Router };
type Permit = { ticket: Ticket; step: Step };
const id = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s);
const valid = (s: unknown) => typeof s === 'string' && s.length > 0 && s.length <= 200 && !/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(s);
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value, (_, v) =>
  v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a],[b]) => a < b ? -1 : a > b ? 1 : 0)) : v)).digest('hex');
const copy = <T>(v:T):T => JSON.parse(JSON.stringify(v));
const equal = (a: unknown,b: unknown) => hash([a]) === hash([b]);
const reject = (error: string) => ({ok:false,error});
class Refusal extends Error {}
function check(ok: unknown, message = '无法核实 Lead 归属、隔离或型号'): asserts ok {
  if (!ok) throw new Refusal(message);
}
const idle = (s: string) => s === 'done' || s === 'idle';
const textOf = (row:any) => row?.message?.parts?.filter((t:any)=>t.type==='text' && typeof t.text==='string').map((t:any)=>t.text).join('') ?? '';
const requestKey = ({dryRun, planId, ...params}:DispatchParams) => hash(params);
const isModel = (m:VerifiedModel) => (
  (m.backend==='deepseek' && m.modelId==='deepseek:deepseek-flash' && m.billing==='metered') ||
  (m.backend==='codex' && /^codex:gpt-6\.[123]$/.test(m.modelId)) ||
  (m.backend==='antigravity' && isAgy(m.modelId) && m.billing==='included' && Number.isFinite(m.usedPercent) && m.usedPercent!<90)
) && (m.billing==='metered'||m.billing==='included');

export function contextAdvice(sample?: { occupied:number; capacity:number; measuredAt:number }, now=Date.now()) {
  if (!sample || !Number.isSafeInteger(sample.occupied) || !Number.isSafeInteger(sample.capacity) ||
    sample.capacity<=0 || sample.occupied<0 || !Number.isFinite(sample.measuredAt) ||
    sample.measuredAt>now || now-sample.measuredAt>60000) return '无实时上下文占用数据';
  const fraction=sample.occupied/sample.capacity;
  return '上下文占用 '+Math.round(fraction*100)+'%'+(fraction>=0.85?'，建议短交接并保留原件定位，继续使用原线程':'');
}

export function createLeadAdapter(host?: LeadHost) {
  const ledger=host?.ledger ?? new Map<string,LeadRecord>();
  const tickets=new Map<string,Ticket>();
  const permits=new Map<string,Permit>();
  const inFlight=new Set<string>();
  const byJob=(job:string)=>'work:'+hash(job);
  const accepted=new Map<string,{request:string;identity:LeadScope;result:DispatchResult}>();
  let approving:Ticket|undefined;
  let confirming=false;
  const port=host?.port ?? Number(process.env.ALMA_PORT || 23001);
  const http=host?.fetch ?? globalThis.fetch;
  const current=()=>host?.current();
  const inventory=():VerifiedModel[]=>{
    const scope=current();
    if(!host || !scope || (!host.confirm && !host.ui?.showConfirmDialog)) return [];
    return host.inventory().filter(m=>isModel(m) && (m.billing!=='metered'||scope.allowMetered===true)).map(m=>({...m}));
  };
  async function api(path:string, body?:object) {
    check(Number.isInteger(port) && port>0 && port<=65535,'宿主端口无效');
    const r=await http('http://127.0.0.1:'+port+'/api/'+path,{
      method:body?'POST':'GET', redirect:'error', credentials:'omit', cache:'no-store',
      signal:AbortSignal.timeout(10000), headers:{'Content-Type':'application/json'},
      ...(body?{body:JSON.stringify(body)}:{})
    });
    check(r.ok && !r.redirected,'本机 Lead 接口不可用或返回异常');
    return await r.json() as any;
  }
  async function children(parent:string) {
    const ref='alma:'+parent;
    const x=await api('lead/links?ref='+encodeURIComponent(ref));
    check(x.ref===ref && Array.isArray(x.children) &&
      (x.lead===null ? x.children.length===0 : x.lead?.ref===ref && x.lead.open?.threadId===parent));
    return x.children as any[];
  }
  function verifyLink(link:any,child:string) {
    check(id(child) && link?.ref==='alma:'+child && link.open?.threadId===child && link.agent==='alma' &&
      link.kind==='alma' && !link.computer && link.origin==='spawn' && link.isolated===true && link.archived===false);
  }
  async function inspect(parent:string, child:string, model:string) {
    check(id(child) && child!==parent);
    const matches=(await children(parent)).filter(c=>c.ref==='alma:'+child);
    check(matches.length===1);
    const link=matches[0];
    verifyLink(link,child);
    const thread=await api('threads/'+child+'?tail=2');
    check(thread.id===child && thread.model===model && thread.metadata?.leadParentId===parent &&
      thread.metadata.isolated===true && thread.isIncognito===true && typeof thread.isGenerating==='boolean' &&
      Number.isSafeInteger(thread.messagesTotal) && Array.isArray(thread.messages));
    return {link,thread};
  }
  function ensure(t:Ticket) {
    const p=t.plan, s=t.identity;
    check(Date.now()<t.expires && equal(s,current()),'预检已过期或身份、目标、材料授权已变化');
    check(id(s.threadId) && [s.principal,s.projectId,s.permissionScope,s.materialScope,s.scope,s.goalItemId].every(valid) &&
      s.threadId===p.threadId && s.scope===p.scope && s.taskId===p.taskId &&
      s.goalItemId===p.goalItemId && s.goalVersion===p.goalVersion && valid(p.requestId) && valid(p.idempotencyKey),
      '必须由可信宿主绑定实际父线程、项目和本次目标');
    const models=inventory();
    for (const {lane:l} of t.steps) {
      const ms=models.filter(m=>m.backend===l.backend && m.modelId===l.modelId);
      const m=ms[0];
      check(ms.length===1 && m.available===true && m.authorized===true && Number.isFinite(m.validUntilMs) &&
        m.validUntilMs>Date.now() && (m.usedPercent===undefined || (m.usedPercent>=0 && m.usedPercent<90)) &&
        (l.payPerUse ? m.billing==='metered' && p.allowPayPerUse===true && s.allowMetered===true : m.billing==='included'),
        '本机隔离型号、权限或计费范围未核实');
    }
  }
  function stepFor(s:LeadScope,p:DispatchPlan,l:Lane):Step {
    check(valid(l.slot) && valid(l.role) && l.workBrief?.trim() && valid(l.slotKey) && valid(l.idempotencyKey));
    const key=hash([s.principal,s.threadId,s.projectId,p.taskKey,l.slotKey]);
    if(l.backend==='antigravity')check(isAgy(l.modelId) && !!s.agyBinding && !!s.agyWindows,'AG 同源账户或双窗口未核实');
    const boundary=hash([s.permissionScope,s.materialScope,l.modelId,l.backend,l.payPerUse,...(isAgy(l.modelId)?[s.agyBinding]:[])]);
    const old=ledger.get(key);
    check(!ledger.has(byJob(l.idempotencyKey)) && !inFlight.has(key) && (!old || (old.state==='result' && old.child && old.answer && old.job!==l.idempotencyKey)),
      '槽位忙碌、交付未明或重复，请核对原单');
    check(!old || old.boundary===boundary,'模型、材料或权限范围已变，禁止沿用或自动新开');
    let context='首次独立工作单';
    if(old?.child) {
      try { context=contextAdvice(host?.contextWindow?.(old.child)); }
      catch { context=contextAdvice(); }
    }
    const heading=old?'本次增量（仅更新本槽，沿用未变项）':'目标与必要依据（仅限下列公开题面）';
    const constraints=old?[]:['不变项：不得访问其他会话、调用工具、转派、充值或切换计费。',
      '交付与验收：仅交本槽公开正文，按题面逐项核对，注明未验证项。'];
    const text=[heading,l.workBrief.trim(),...constraints,'工作单 '+hash(l.idempotencyKey).slice(0,24)].join('\n');
    return {key,boundary,lane:l,before:old&&copy(old),action:{slot:l.slot,action:old?'send':'spawn',child:old?.child,text,context}};
  }
  async function ready(t:Ticket,step:Step) {
    const {before:b,key,lane}=step;
    const parent=t.identity.threadId;
    if(b?.child) {
      const {link,thread}=await inspect(parent,b.child,lane.modelId);
      const last=thread.messages.at(-1);
      check(idle(link.state) && !link.ask && thread.isGenerating===false && thread.messagesTotal===b.count &&
        last?.id===b.answer && last.threadId===b.child && last.parentId===b.question && last.message?.role==='assistant' &&
        last.metadata?.turnEndReason==='stop' && b.replyHash===hash(textOf(last)),
        '原线程不空闲、已变化或无法核对末条回稿');
    } else {
      const list=await children(parent);
      check(!list.some(c=>c.title==='HUD '+key.slice(0,20)),'存在同槽原单，请先核对原件');
    }
    ensure(t);
    check(equal(ledger.get(key),b),'槽位已变化，请重新预检');
  }
  async function confirm(t:Ticket) {
    const review:LeadReview=copy({operation:'lead.dispatch',nonce:randomUUID(),expiresAt:t.expires,
      identity:t.identity,plan:t.plan,actions:t.steps.map(x=>x.action)});
    if (host?.confirm) return (await host.confirm(review))===true;
    if (!host?.ui?.showConfirmDialog) return false;
    // Alma logs the dialog message. Never put briefs, account names or thread identifiers there.
    const summary=t.steps.map(({lane:l,action:a})=>[a.action==='send'?'原线程增量':'新建隔离线程',
      l.slot,l.modelId,l.payPerUse?'按量计费':'已含用量',a.text.length+' 字符',a.context].join(' · '));
    const msg=['仅确认本次预检计划 '+t.plan.planId.slice(0,16),
      '父线程指纹 '+hash(t.identity.threadId).slice(0,10)+' · 授权范围 '+hash(t.identity).slice(0,10),
      ...summary,'有效期剩余 '+Math.max(0,Math.ceil((t.expires-Date.now())/1000))+' 秒。请核对预检分工。取消不会发送。'].join('\n');
    return (await host.ui.showConfirmDialog(msg,{title:'确认本次 Lead 派单',confirmLabel:'仅执行一次',cancelLabel:'取消',type:'warning'}))===true;
  }

  async function dispatch(router:Router, input:DispatchParams):Promise<LeadDispatchResult> {
    try {
      check(input?.dryRun===true || input?.dryRun===false,'请明确选择预检或确认');
      const p=copy(input);
      const request=requestKey(p);
      const s=current();
      check(s && host && (host.confirm || host.ui?.showConfirmDialog),'未接入可信宿主确认、父线程或型号清单');
      const identity=copy(s);
      check(p.threadId===s.threadId && p.goalItemId===s.goalItemId && p.goalVersion===s.goalVersion &&
        (p.scope??'live')===s.scope && p.taskId===s.taskId && id(s.threadId),'当前任务与可信父线程不一致');
      if(p.dryRun) {
        const result=await router.dispatchTask(p);
        if(!result.ok) return result;
        check(result.planId && result.dryRun,'预检编号缺失');
        if(result.deduplicated) {
          const prior=accepted.get(result.planId);
          check(prior && equal(identity,prior.identity) && prior.request===request,'已有同键原单，需核实原身份和范围');
          return result;
        }
        const plan=router.getPlan(result.planId);
        check(plan && plan.planId===result.planId && equal(plan.lanes,result.lanes),'不能核实预检计划');
        const steps=plan.lanes.map(l=>stepFor(identity,plan,l));
        check(steps.length>=1 && steps.length<=2 && new Set(steps.map(x=>x.key)).size===steps.length &&
          new Set(steps.map(x=>x.lane.idempotencyKey)).size===steps.length,'重复分工槽');
        const t:Ticket={router,plan:copy(plan),steps,identity,request,expires:Date.now()+90000};
        ensure(t);
        await Promise.all(steps.map(step=>ready(t,step)));
        tickets.set(plan.planId,t);
        while(tickets.size>64) tickets.delete(tickets.keys().next().value!);
        return {...result,leadActions:steps.map(({action:{text,...visible}})=>visible),expiresAt:t.expires};
      }
      const pid=p.planId;
      check(pid && !confirming,'未指定预检计划或有确认正在处理');
      const prev=accepted.get(pid);
      if(prev && prev.request===request && equal(prev.identity,s)) return {...copy(prev.result),deduplicated:true};
      const t=tickets.get(pid);
      check(t && t.router===router && t.request===request && equal(t.plan,router.getPlan(pid)),'计划不符或已过期，请重新预检');
      tickets.delete(pid);
      confirming=true;
      try {
        ensure(t);
        await Promise.all(t.steps.map(step=>ready(t,step)));
        let timer:ReturnType<typeof setTimeout>|undefined;
        try {
          const expiry=new Promise<false>(resolve=>{
            timer=setTimeout(()=>resolve(false),Math.max(0,t.expires-Date.now()));
          });
          check(await Promise.race([confirm(t),expiry]),'用户未确认或已超时，未发送');
        } finally {clearTimeout(timer);}
        ensure(t);
        check(equal(t.plan,router.getPlan(pid)),'确认期间计划有变');
        await Promise.all(t.steps.map(step=>ready(t,step)));
        // No await between installing and consuming the capability. The router
        // authorizes synchronously, prior to its first asynchronous operation.
        let execution:Promise<DispatchResult>;
        approving=t;
        try { execution=router.dispatchTask(p); } finally { approving=undefined; }
        const result=await execution;
        if(result.ok) {
          accepted.set(pid,{request,identity,result:copy(result)});
          while(accepted.size>32) accepted.delete(accepted.keys().next().value!);
        }
        return result;
      } finally {
        for(const step of t.steps) permits.delete(step.lane.idempotencyKey);
        confirming=false;
      }
    } catch(e) { return {...reject(e instanceof Refusal ? e.message : '宿主确认或 Lead 核对失败，未自动重试'),dryRun:input?.dryRun===true,lanes:[]}; }
  }
  function approve(plan:DispatchPlan) {
    const t=approving;
    approving=undefined;
    if(!t || !equal(t.plan,plan)) return false;
    ensure(t);
    if(t.steps.some(x=>inFlight.has(x.key) || !equal(x.before,ledger.get(x.key)) ||
      ledger.has(byJob(x.lane.idempotencyKey)) || permits.has(x.lane.idempotencyKey))) return false;
    for(const step of t.steps) permits.set(step.lane.idempotencyKey,{ticket:t,step});
    return true;
  }
  async function execute(job:IsolatedJob,onReceipt:(ref:string)=>void):Promise<JobReply> {
    const permit=permits.get(job.idempotencyKey);
    if(!permit) return {kind:'failed'};
    permits.delete(job.idempotencyKey);
    const {ticket:t,step}=permit;
    const {key,lane:l,before:b,action}=step;
    if(job.taskKey!==t.plan.taskKey || job.slotKey!==l.slotKey || job.goalVersion!==t.plan.goalVersion ||
      job.prefix+job.body!==job.prompt || job.slot!==l.slot || job.modelId!==l.modelId || job.backend!==l.backend || job.prompt!==l.workBrief ||
      job.billing!==(l.payPerUse?'metered':'included') || job.isolated!==true || job.allowDelegation!==false ||
      job.allowTopUp!==false || job.allowBillingChange!==false || inFlight.has(key)) return {kind:'failed'};
    inFlight.add(key);
    const parent=t.identity.threadId;
    const lead='alma:'+parent;
    const record:LeadRecord={boundary:step.boundary,state:'pending',job:l.idempotencyKey,modelId:l.modelId,
      child:b?.child,count:b?.count??0};
    // Keep per-version source locations even after the slot advances.
    function save() {
      ledger.set(key,copy(record));
      ledger.set(byJob(record.job),copy(record));
    }
    let posted=false;
    try {
      await ready(t,step);
      ensure(t);
      check(equal(ledger.get(key),b) && !ledger.has(byJob(record.job)),'分工已领取');
      save();
      posted=true;
      if(!record.child) {
        const r=await api('lead/spawn',{lead,agent:'alma',isolated:true,model:l.modelId,
          title:'HUD '+key.slice(0,20),brief:action.text});
        const child=r.open?.threadId;
        verifyLink(r,child);
        check(child!==parent && ![...ledger.values()].some(v=>v.child===child));
        record.child=child;
        save();
      } else {
        const r=await api('lead/send',{lead,child:'alma:'+record.child,text:action.text});
        check(r.ok===true && (r.steered===undefined || r.steered===false) && !r.warning && !r.ignored);
      }
      const child=record.child!;
      const attempts=Math.max(1,Math.min(180,host?.attempts??90));
      for(let n=0;n<attempts;n++) {
        if(n) await new Promise(resolve=>setTimeout(resolve,Math.max(1,host?.pollMs??2000)));
        const {link,thread}=await inspect(parent,child,l.modelId);
        check(['starting','working','done','idle','needs_you','error','stopped'].includes(link.state));
        const delta=thread.messagesTotal-record.count;
        if(delta===0) {check(!record.question); continue;} // Old answer may still be the visible tail.
        check(delta===1 || delta===2);
        const q=thread.messages.at(-delta);
        const text=textOf(q);
        check(q?.threadId===child && q.message?.role==='user' && id(q.id) &&
          (q.parentId??null)===(b?.answer??null) && (!record.question || q.id===record.question) &&
          (text===action.text || text.startsWith(action.text+'\n')) && q.id!==b?.question);
        if(!record.question) {
          record.question=q.id;
          record.receiptId='alma:'+child+':'+q.id;
          record.state='receipt';
          save();
          onReceipt(record.receiptId);
        }
        if(link.state==='error' || link.state==='stopped') {record.state='failed';return {kind:'failed'};}
        if(delta!==2 || thread.isGenerating || !idle(link.state) || link.ask) continue;
        const a=thread.messages.at(-1);
        check(a?.threadId===child && a.parentId===q.id && a.message?.role==='assistant' &&
          id(a.id) && a.id!==b?.answer && a.id!==q.id &&
          a.metadata?.turnEndReason==='stop' && !a.metadata?.error && !a.error &&
          (!a.metadata?.modelId || a.metadata.modelId===l.modelId) &&
          (!a.metadata?.model || a.metadata.model===l.modelId) &&
          !a.metadata?.truncated && !a.metadata?.isTruncated &&
          Array.isArray(a.message.parts) && a.message.parts.every((part:any)=>
            part.type!=='text' || (typeof part.text==='string' && part.state==='done')));
        const result=textOf(a).trim();
        check(result && result.length<=262144 && result!==action.text && result!==l.workBrief && result!==t.plan.prompt);
        record.count=thread.messagesTotal;
        record.answer=a.id;
        record.replyHash=hash(textOf(a));
        record.state='result';
        return {kind:'result',modelId:l.modelId,idempotencyKey:l.idempotencyKey,publicText:result};
      }
      if(record.receiptId) return {kind:'receipt',receiptId:record.receiptId};
      record.state='unknown';
      return {kind:'unknown'};
    } catch {
      if(posted) record.state='unknown';
      return {kind:posted?'unknown':'failed'};
    } finally {
      try { if(posted) save(); } finally { inFlight.delete(key); }
    }
  }
  return { inventory,approve,execute,dispatch,
    lookup(job:string) {
      const record=ledger.get(byJob(job));
      return record && copy(record);
    }
  } satisfies SwarmAdapter & {dispatch:typeof dispatch;lookup(job:string):LeadRecord|undefined};
}
