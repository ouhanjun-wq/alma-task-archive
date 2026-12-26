import {agyModels,isAgy,readAgyGate,type AgySource,type AgyCheck,type AgyPolicy} from './agyGate';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { DispatchParams, DispatchResult } from './orchestrator';
import { createHash } from 'node:crypto';
import type { LeadHost, LeadRecord, LeadReview, LeadScope } from './leadAdapter';
import type { VerifiedModel } from './swarmRouting';

const poolProvider = 'plugin:openai-codex-auth:openai-codex';
const flashId='deepseek:deepseek-flash';
const wireModel=(route:string)=>(route===flashId||isAgy(route))?route:poolProvider+':'+route.slice('codex:'.length);
const storageKey = 'lead.associations.v1';
const hash = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const opaque = (v:unknown):v is string => typeof v==='string' && /^[a-f0-9]{64}$/.test(v);
const identifier = (v:unknown):v is string => typeof v==='string' && /^[A-Za-z0-9_-]{1,128}$/.test(v);
const model = (v:unknown):v is string => typeof v==='string' && /^gpt-6\.[123]$/.test(v);
const localModel = (name:string) => 'codex:'+name;
const unavailable = (reason:string) => ({ok:false as const,unavailable:reason});
type Status = {ok:true} | ReturnType<typeof unavailable>;
export interface AlmaLeadHost extends LeadHost {
  refresh(): Promise<Status>;
  withWorkbook(p:DispatchParams, run:()=>Promise<DispatchResult>):Promise<DispatchResult>;
  dispose(): void;
}
interface Snapshot {
  threadId:string; projectId:string; goalItemId:string; goalVersion:string; selection:string;
  selected:string|null; pool:string|null; accountCount:number; providerId:string; port:number; models:string[];
  agy?: AgySource;
  flash?: {model:string;currency:string;amount:number;at:number;binding:string};
}
interface Local {
  get(key:string):Promise<unknown>;
  set(key:string,value:unknown):Promise<void>;
  flush?():Promise<void>;
}
interface Context {
  id:string; storagePath:string;
  chat?: { getActiveThread():Promise<{id:string;model?:string;title?:string}|undefined> };
  ui?: { showQuickPick<T>(items:{label:string;description?:string;detail?:string;value:T}[],
            options:{title:string;canSelectMany:boolean}):Promise<T|undefined> };
  storage?: {local?:Local};
  events?: {on(name:'thread.activated',callback:(e:{threadId:string})=>void):{dispose():void}};
  // Installed only on the global hud-suite context by the scoped host patch.
  // A billing guard must come from the host, never from a window or from quota.
  hudAgyPolicy?(binding:string):Promise<AgyPolicy|undefined>;
  hudContextGauge?(id:string):{occupied:number;capacity:number;measuredAt:number}|undefined;
  hudLeadSnapshot?(): Promise<Snapshot|{unavailable:string}|undefined>;
}
function guard(ok:unknown): asserts ok {
  if (!ok) throw Error('宿主核对未通过');
}

function checked(row:any): LeadRecord {
  guard(row && opaque(row.job) && opaque(row.boundary) && Number.isSafeInteger(row.count) && row.count>=0 &&
    ['pending','unknown','receipt','result','failed'].includes(row.state) && (row.modelId===flashId || isAgy(row.modelId) || /^codex:gpt-6\.[123]$/.test(row.modelId)));
  for(const k of ['child','question','answer']) guard(row[k]===undefined || identifier(row[k]));
  if(row.state==='result') guard(row.child && row.answer && row.question && opaque(row.replyHash));
  if(row.receiptId!==undefined) guard(row.child && row.question && row.receiptId==='alma:'+row.child+':'+row.question);
  if(row.replyHash!==undefined) guard(opaque(row.replyHash));
  return {job:row.job,boundary:row.boundary,state:row.state,count:row.count,modelId:row.modelId,
    child:row.child,question:row.question,answer:row.answer,receiptId:row.receiptId,replyHash:row.replyHash};
}

// Persist only opaque links and delivery states, never actions, grants or transcript text.
class Ledger extends Map<string,LeadRecord> {
  private opening?:Promise<void>;
  private writes=Promise.resolve();
  failed=false;
  constructor(private local?:Local) {super()}
  load() {
    return this.opening??=this.restore();
  }
  private async restore() {
    if(!this.local) return;
    const value=await this.local.get(storageKey);
    if(value===undefined) return;
    guard(Array.isArray(value));
    for(const entry of value) {
      guard(Array.isArray(entry) && entry.length===2);
      const [k,r]=entry;
      const name=[...agyModels,flashId,...['gpt-6.1','gpt-6.2','gpt-6.3'].map(localModel)].find(n=>hash(n)===r?.binding);
      guard(name && !this.has(k) && (opaque(k)||k==='work:'+hash(r.job)));
      super.set(k,checked({...r,modelId:name}));
    }
    for(const [k,r] of this) if(opaque(k)) guard(hash(this.get('work:'+hash(r.job)))===hash(r));
  }
  set(key:string,value:LeadRecord):this {
    guard(opaque(key)||key==='work:'+hash(value.job));
    super.set(key,checked(value));
    // The adapter writes the slot and then the version in one synchronous operation.
    if(this.local && key.startsWith('work:')) {
      const data=Array.from(this,([k,{modelId,...rest}])=>[k,{...rest,binding:hash(modelId)}]);
      this.writes=this.writes.then(async()=>{
        await this.local!.set(storageKey,data);
        await this.local!.flush?.();
      }).catch(()=>{this.failed=true});
    }
    return this;
  }
  async saved(){await this.writes;guard(!this.failed)}
}

interface Proof {ag?:AgyCheck; agReason?:string; snapshot:Snapshot; identity:LeadScope; title:string; expires:number}
function same(a:Proof,b:Proof) {return hash(a.snapshot)===hash(b.snapshot)}
function windowBinding(w?:AgyCheck) {
  if(w)return hash([w.binding,w.accountRef,w.fiveHourResetMs,w.weeklyResetMs]);
}
function ticketKey(lead:string,action:string,child:string|undefined,text:string,route:string) {
  return hash([lead,action,child,text,route]);
}

export function createAlmaLeadHost(context:Context, listTasks?:()=>Promise<unknown>):AlmaLeadHost {
  const scopeContext=new AsyncLocalStorage<Proof>();
  const ledger=new Ledger(context.storage?.local);
  const fetchLocal=globalThis.fetch;
  const permits=new Map<string,{proof:Proof;expires:number}>();
  const consumed=new Set<string>();
  let proof:Proof|undefined, closed=false, epoch=0;
  const reset=()=>{proof=undefined; permits.clear();epoch++};
  const subscription=context.events?.on('thread.activated',e=>{
    if(!proof || e.threadId!==proof.identity.threadId) reset();
  });
  function scoped():Proof|undefined {
    if(closed || ledger.failed || !proof)return;
    const binding=scopeContext.getStore();
    if(binding && !same(binding,proof))return;
    return binding??proof;
  }
  function active() {const p=scoped(); return p && p.expires>Date.now()?p:undefined}
  async function belongs(scope:string,parent:string) {
    if(scope==='live' || scope==='thread:'+parent || scope==='alma:'+parent)return true;
    if(!/^task:[a-f0-9]{18}$/.test(scope) || !listTasks)return false;
    const items=(await listTasks() as any)?.tasks;
    if(!Array.isArray(items))return false;
    const matches=items.filter(t=>t?.id===scope);
    return matches.length===1 && Array.isArray(matches[0].sources) && matches[0].sources.includes('alma:'+parent);
  }
  async function withWorkbook(params:DispatchParams,run:()=>Promise<DispatchResult>):Promise<DispatchResult> {
    const p=active();
    const {threadId,goalItemId:item,goalVersion:v,scope='live',taskId}=params;
    const fail=():DispatchResult=>({ok:false,dryRun:params.dryRun!==false,lanes:[],error:'工作簿所属会话、子项或版本未核实'});
    if(!p || threadId!==p.snapshot.threadId || scopeContext.getStore())return fail();
    if(scope==='live' && !taskId && ((item===undefined && v===undefined) ||
       (item===p.snapshot.goalItemId && v===p.snapshot.goalVersion)))return run();
    // A browser supplies only an untrusted subtask label. Its approval is
    // scoped to the real host parent, project, revision and reviewed text.
    if(typeof item!=='string' || !/^g(?:0|[1-9]\d{0,9})(?:-(?:0|[1-9]\d{0,9})){2}$/.test(item) ||
       item.slice(1).split('-').some(x=>Number(x)>0xffffffff) ||
       typeof v!=='number' || !Number.isSafeInteger(v) || v<1 ||
       (taskId!==undefined && (taskId!==scope || !scope.startsWith('task:')))) return fail();
    try {if(!await belongs(scope,threadId) || active()!==p)return fail()} catch {return fail()}
    const identity={...p.identity,scope,goalItemId:item,goalVersion:v,
      taskId:scope.startsWith('task:')?scope:undefined,
      parentRevision:hash([p.snapshot.goalItemId,p.snapshot.goalVersion]),
      materialScope:hash([p.identity.materialScope,scope,item])};
    return scopeContext.run({...p,identity},run);
  }
  async function read(includeAG=true):Promise<Proof|ReturnType<typeof unavailable>> {
    if(closed || context.id!=='hud-suite' || !context.hudLeadSnapshot)
      return unavailable('缺少宿主订阅和父线程核验接口，未启用 Lead');
    if(!context.chat?.getActiveThread || !context.ui?.showQuickPick)
      return unavailable('当前宿主缺少聊天核验或逐次确认控件');
    const parent=await context.chat.getActiveThread();
    if(!parent || !identifier(parent.id)) return unavailable('当前没有可核实的普通父会话');
    const s=await context.hudLeadSnapshot();
    if(!s) return unavailable('当前父线程或 HUD 既有权限无法核实');
    if('unavailable' in s) return unavailable(s.unavailable);
    const gate=s.agy && includeAG ? await readAgyGate(s.agy,s.port,fetchLocal,context.hudAgyPolicy?.bind(context)) : undefined;
    const ag=gate?.check;
    if(s.agy && !ag && !s.models?.length && !s.flash && includeAG)
      return unavailable(gate?.reason??'AG 额度和授权不可核验');
    const after=await context.chat.getActiveThread();
    if(s.threadId!==parent.id || after?.id!==parent.id || hash(['selected',parent.model??null])!==s.selection ||
       after.model!==parent.model) return unavailable('会话或所选型号已变化，请重新预检');
    const f=s.flash;
    guard(context.storagePath && [s.projectId,s.goalItemId,s.goalVersion,s.selection].every(opaque) &&
      s.providerId===poolProvider && Number.isSafeInteger(s.port) && s.port>0 && s.port<=65535 &&
      Number.isSafeInteger(s.accountCount) && Array.isArray(s.models) &&
      s.models.every(model) && new Set(s.models).size===s.models.length &&
      (s.models.length ? opaque(s.pool) && s.accountCount>0 && (s.selected===null || s.models.includes(s.selected))
                       : s.pool===null && s.accountCount===0 && (f||s.agy)));
    if(f) guard(f.model===flashId && f.currency==='CNY' && opaque(f.binding) &&
      Number.isFinite(f.amount) && f.amount>0 && Number.isFinite(f.at) && f.at<=Date.now() && Date.now()-f.at<900000);
    const identity:LeadScope & {billingEvidence:string}={billingEvidence:hash([f?.binding,f?.amount,f?.at]),principal:hash(['local-profile',context.storagePath]),threadId:s.threadId,projectId:s.projectId,scope:'live',
      goalItemId:s.goalItemId,goalVersion:s.goalVersion,allowMetered:!!f,
      permissionScope:hash(['native-routes',s.providerId,s.pool,s.selection,f?.binding]),
      materialScope:hash(['isolated-text-v1',s.projectId,s.threadId,s.goalItemId])};
    if(ag)Object.assign(identity,{agyBinding:hash([ag.binding,ag.accountRef]),agyWindows:windowBinding(ag)});
    return {ag,agReason:gate?.reason,snapshot:s,identity,title:parent.title??'',expires:Date.now()+120000};
  }
  async function refresh():Promise<Status> {
    const seq=++epoch;
    try {
      await ledger.load();
      await ledger.saved();
      const p=await read();
      if(seq!==epoch || closed) return unavailable('宿主上下文已变化，需重新预检');
      if('unavailable' in p){ reset();return p; }
      // A deduplicated request can refresh while the first request is
      // awaiting its final live check. Keep the identity of an unchanged
      // proof so that refresh cannot revoke the original in-flight permit.
      if(proof && same(p,proof) && hash(p.identity)===hash(proof.identity)) {
        Object.assign(proof,p);
      } else {
        permits.clear();
        proof=p;
      }
      return {ok:true};
    } catch {
      if(seq===epoch) reset();
      return unavailable('订阅、目标或原单登记核对失败，已停止派单');
    }
  }
  function inventory():VerifiedModel[] {
    const p=active();if(!p)return [];
    const s=p.snapshot;
    const rows:VerifiedModel[]=(s.models.length && s.selected?[s.selected]:s.models).map(name=>({
      backend:'codex',modelId:localModel(name),available:true,authorized:true,billing:'included',validUntilMs:p.expires}));
    // Meter eligibility is not a grant to spend. No currency-to-quota conversion.
    if(s.flash && s.flash.at+900000>Date.now()) rows.push({backend:'deepseek',modelId:flashId,
      available:true,authorized:true,billing:'metered',validUntilMs:Math.min(p.expires,s.flash.at+900000)});
    if(p.ag && s.agy && p.ag.validUntilMs>Date.now()) {
      const {accountRef,binding,...quota}=p.ag;
      for(const modelId of s.agy.models)rows.push({backend:'antigravity',modelId,available:true,
        authorized:true,billing:'included',...quota});
    }
    return rows;
  }
  async function verify(original:Proof,needAG=false) {
    guard(await belongs(original.identity.scope,original.snapshot.threadId));
    const next=await read(needAG);
    const live=active();
    guard(live && same(live,original) && !('unavailable' in next) && same(next,original));
    if(needAG) {
      // Re-read before and after consent. A changed pool, account or reset
      // invalidates the reviewed plan. Never reassign a rejected batch.
      guard(next.ag && original.ag && windowBinding(next.ag)===windowBinding(original.ag));
      original.ag=next.ag;
    }
  }
  async function confirm(review:LeadReview) {
    const p=active();
    const {plan,actions,nonce}=review;
    if(!p || consumed.has(nonce) || review.operation!=='lead.dispatch' || review.expiresAt<=Date.now() ||
      hash(review.identity)!==hash(p.identity) || !actions.length || actions.length>2 || actions.length!==plan.lanes.length) return false;
    const s=p.snapshot;
    const needsAG=plan.lanes.some(l=>isAgy(l.modelId));
    const paid=plan.lanes.some(l=>l.modelId===flashId);
    for(const [key,permit] of permits) if(permit.expires<=Date.now()) permits.delete(key);
    if(plan.threadId!==s.threadId || plan.goalItemId!==p.identity.goalItemId || plan.goalVersion!==p.identity.goalVersion ||
       plan.scope!==p.identity.scope || plan.taskId!==p.identity.taskId || (paid && (!s.flash || !p.identity.allowMetered || plan.allowPayPerUse!==true)) ||
       new Set(plan.lanes.map(l=>l.backend)).size!==actions.length) return false;
    const keys:string[]=[], lines:string[]=['原生目标 '+s.goalItemId.slice(0,10)+' · 版本 '+s.goalVersion.slice(0,10)];
    if(plan.goalItemId!==s.goalItemId)lines.push('请核对本地工作簿子项 '+plan.goalItemId+' · v'+plan.goalVersion+' · '+plan.scope);
    for(const [i,l] of plan.lanes.entries()) {
      const a=actions[i];
      const m=inventory().find(x=>x.modelId===l.modelId && x.backend===l.backend);
      if(!m || l.payPerUse!==(m.billing==='metered') || a.slot!==l.slot ||
         !a.text.includes(l.workBrief.trim()) || (a.action==='send'?!identifier(a.child):a.action!=='spawn'||!!a.child)) return false;
      keys.push(ticketKey('alma:'+s.threadId,a.action,a.child,a.text,l.modelId));
      lines.push([a.action==='spawn'?'新建独立线程':'原线程增量',a.slot,l.modelId,
        l.payPerUse?'本次按实际用量收费':'已登录订阅池',a.context].join(' · '),a.text);
    }
    consumed.add(nonce);
    await verify(p,needsAG);
    if(needsAG && p.ag)lines.unshift('本机 agy · Gemini 五小时剩余 '+p.ag.fiveHourRemaining+
      '% · 本周剩余 '+p.ag.weeklyRemaining+'% · 仅使用订阅，禁止积分与自动充值');
    const price=paid?'Flash 按量扣费，具体费用未知。本机余额读数 ¥'+s.flash!.amount+
      '（'+new Date(s.flash!.at).toISOString()+'），不是本次报价。请确认是当前专用账户。':'仅使用已登录订阅，不切换计费。';
    // A fresh host choice, independently bound to every approved lane.
    if(review.expiresAt<=Date.now())return false;
    const value=await context.ui!.showQuickPick([
      {label:'取消，不发送',value:'cancel'},
      {label:paid?'确认余额属于本账户并同意本次 Flash 按量扣费':'仅确认本次订阅派单',
        description:price,
        detail:['父会话 '+(p.title||s.threadId)+' · 计划 '+plan.planId.slice(0,16),...lines].join('\n'),value:nonce},
    ],{title:'核对 Lead 分工和本次费用',canSelectMany:false});
    if(value!==nonce || Date.now()>=review.expiresAt) return false;
    await verify(p,needsAG);
    if(Date.now()>=review.expiresAt)return false;
    for(const key of keys) permits.set(key,{proof:p,expires:review.expiresAt});
    return true;
  }

  // The adapter sees stable catalog keys. Only the provider-qualified Alma
  // value crosses the network. Never normalize a different provider on return.
  function slotOwner(p:Proof,child:string) {
    const s=p.identity;
    const rows=[...ledger.entries()].filter(([k,r])=>opaque(k) && r.child===child &&
      r.boundary===hash([s.permissionScope,s.materialScope,r.modelId,r.modelId===flashId?'deepseek':isAgy(r.modelId)?'antigravity':'codex',r.modelId===flashId,...(isAgy(r.modelId)?[s.agyBinding]:[])]));
    guard(rows.length===1 && identifier(child) && child!==s.threadId);
    return rows[0][1];
  }
  async function request(url:string,init:RequestInit):Promise<Response> {
    const p=init.method==='GET'?scoped():active();
    guard(p && init.redirect==='error');
    const u=new URL(url), s=p.snapshot, lead='alma:'+s.threadId;
    // The transport accepts only the adapter's fixed virtual origin. It gets the
    // real public loopback port from the in-process host, never from a request.
    guard(u.origin==='http://127.0.0.1:23001' && !u.username && !u.password && !u.hash);
    const origin='http://127.0.0.1:'+s.port;
    const get=(path:string)=>fetchLocal(origin+path,{method:'GET',redirect:'error',cache:'no-store',credentials:'omit',signal:init.signal});
    if(init.method==='GET') {
      if(u.pathname==='/api/lead/links' && u.search==='?ref='+encodeURIComponent(lead))
        return get(u.pathname+u.search);
      const child=/^\/api\/threads\/([a-zA-Z0-9_-]+)$/.exec(u.pathname)?.[1];
      guard(child && u.search==='?tail=2');
      const row=slotOwner(p,child);
      const r=await get(u.pathname+u.search);
      guard(r.ok && !r.redirected);
      const thread:any=await r.json();
      const actual=wireModel(row.modelId);
      const bare=actual.slice(actual.lastIndexOf(':')+1);
      const provider=actual.slice(0,actual.lastIndexOf(':'));
      guard(thread.id===child && thread.model===actual && thread.metadata?.leadParentId===s.threadId &&
        thread.isIncognito===true && thread.metadata?.isolated===true && Array.isArray(thread.messages));
      const messages=thread.messages.map((m:any)=>{
        const meta=m.metadata??{};
        if(m.message?.role==='assistant') {
          for(const k of ['modelId','model']) if(meta[k]!=null) guard(meta[k]===actual || meta[k]===bare);
          if(meta.providerId!=null) guard(meta.providerId===provider);
        }
        return {id:m.id,threadId:m.threadId,parentId:m.parentId,message:{role:m.message?.role,
          parts:m.message?.parts?.filter((part:any)=>part.type==='text')},
          metadata:{turnEndReason:meta.turnEndReason,error:!!meta.error,truncated:meta.truncated,
            isTruncated:meta.isTruncated,modelId:row.modelId},error:!!m.error};
      });
      return Response.json({id:child,model:row.modelId,isGenerating:thread.isGenerating,isIncognito:true,
        metadata:{isolated:true,leadParentId:s.threadId},messagesTotal:thread.messagesTotal,messages});
    }
    guard(init.method==='POST' && typeof init.body==='string' && !u.search);
    const body=JSON.parse(init.body);
    const spawn=u.pathname==='/api/lead/spawn';
    guard((spawn||u.pathname==='/api/lead/send') && body.lead===lead);
    const child=spawn?undefined:/^alma:([A-Za-z0-9_-]+)$/.exec(body.child)?.[1];
    const route=spawn?body.model:slotOwner(p,child!).modelId;
    const text=spawn?body.brief:body.text;
    const key=ticketKey(lead,spawn?'spawn':'send',child,text,route);
    const permit=permits.get(key);
    permits.delete(key);
    guard(permit && same(permit.proof,p) && permit.expires>Date.now() && inventory().some(m=>m.modelId===route));
    if(spawn)guard(body.isolated===true && body.agent==='alma' && /^HUD [a-f0-9]{20}$/.test(body.title));
    await ledger.saved();
    await verify(p,isAgy(route));
    // A task-list check or a delayed storage flush may have taken time since
    // the adapter inspected the original answer. Never steer a newly busy chat.
    if(!spawn) {
      const row=slotOwner(p,child!);
      const response=await get('/api/threads/'+child+'?tail=2');
      guard(response.ok && !response.redirected);
      const t:any=await response.json();
      guard(t.id===child && t.isGenerating===false && t.isIncognito===true && t.metadata?.isolated===true &&
        t.metadata?.leadParentId===s.threadId && t.model===wireModel(route) && t.messagesTotal===row.count &&
        t.messages?.at(-1)?.message?.role==='assistant' && t.messages.at(-1).metadata?.turnEndReason==='stop');
    }
    guard(permit.expires>Date.now() && !init.signal?.aborted && active()===p &&
      (!isAgy(route)||(p.ag && p.ag.validUntilMs>Date.now())));
    const data=spawn?{lead,agent:'alma',isolated:true,model:wireModel(route),
      brief:text,title:body.title}:{lead,child:'alma:'+child,text};
    return fetchLocal(origin+u.pathname,{method:'POST',body:JSON.stringify(data),headers:{'Content-Type':'application/json'},
      signal:init.signal,redirect:'error',credentials:'omit',cache:'no-store'});
  }

  return {port:23001,ledger,refresh,inventory,confirm,withWorkbook,fetch:request,
    contextWindow(id:string){
      const p=active();if(!p || !context.hudContextGauge)return;
      const row=slotOwner(p,id);
      if(row.state!=='result'||!row.answer)return;
      return context.hudContextGauge(id);
    },
    current(){const p=active();return p && {...p.identity}},
    dispose(){closed=true;reset();subscription?.dispose()}
  };
}
