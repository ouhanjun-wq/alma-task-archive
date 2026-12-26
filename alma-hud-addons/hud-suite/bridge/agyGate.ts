/** Alma /api/acp/agy-usage returns percentages, not agy --json fractions. */
export const agyModels=['gemini-4-neon','gemini-4-carbon','gemini-pro-orchestrator-neon','gemini-pro-orchestrator']
  .map(id=>'antigravity-acp:'+id);
export const isAgy=(name:string)=>agyModels.includes(name);
export interface AgySource {providerId:string; binding:string; models:string[]}
export interface AgyPolicy {
  binding:string;
  accountRef:string; // opaque account binding supplied by the trusted host
  signedIn:boolean;
  authorized:boolean;
  paidCredits:boolean;
  autoTopUp:boolean;
  validUntilMs:number;
}
export interface AgyWindows {
  fiveHourRemaining:number;
  weeklyRemaining:number;
  fiveHourResetMs:number;
  weeklyResetMs:number;
  usedPercent:number;
}
export interface AgyCheck extends AgyWindows {
  accountRef:string;
  binding:string;
  quotaSource:'alma-agy-usage';
  quotaPool:'Gemini Models';
  quotaCheckedAtMs:number;
  validUntilMs:number;
}
const opaque=(s:unknown)=>typeof s==='string' && /^[a-f0-9]{64}$/.test(s);

export function agyWindows(input:unknown,now:number):AgyWindows|undefined {
  if(!input||typeof input!=='object'||!('windows' in input)||!Array.isArray(input.windows)||
     Object.keys(input).some(k=>k!=='windows'))return;
  const list=input.windows.filter(x=>x?.group==='Gemini Models');
  if(list.length!==2)return;
  function row(name:string){
    const matches=list.filter(x=>x.window===name);
    if(matches.length!==1)return;
    const x=matches[0];
    if(Object.keys(x).some(k=>!['group','window','remaining','resetsAt'].includes(k))||
       !Number.isFinite(x.remaining)||x.remaining<0||x.remaining>100)return;
    // Alma omits the epoch sentinel for an untouched window only.
    const reset=x.resetsAt===undefined && x.remaining===100 ? 0 :
      typeof x.resetsAt==='string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/.test(x.resetsAt)
        ? Date.parse(x.resetsAt) : NaN;
    if(!Number.isFinite(reset)||(reset<=now && x.resetsAt!==undefined))return;
    return {remaining:x.remaining as number,reset};
  }
  const five=row('fiveHour'),week=row('weekly');
  if(!five||!week)return;
  return {fiveHourRemaining:five.remaining,weeklyRemaining:week.remaining,
    fiveHourResetMs:five.reset,weeklyResetMs:week.reset,
    usedPercent:100-Math.min(five.remaining,week.remaining)};
}

export async function readAgyGate(source:AgySource,port:number,transport:(url:string,options:RequestInit)=>Promise<Response>,
    policy?: (binding:string)=>Promise<AgyPolicy|undefined>):Promise<{check?:AgyCheck;reason?:string}> {
  if(source.providerId!=='antigravity-acp'||!opaque(source.binding)||!Array.isArray(source.models)||
     !source.models.length||!source.models.every(isAgy)||new Set(source.models).size!==source.models.length ||
     !Number.isInteger(port)||port<=0||port>65535)return {reason:'AG 入口或具体型号不匹配'};
  const started=Date.now();
  try{
    const res=await transport('http://127.0.0.1:'+port+'/api/acp/agy-usage',{
      method:'GET',cache:'no-store',credentials:'omit',redirect:'error',
      signal:AbortSignal.timeout(21000),headers:{'Cache-Control':'no-cache, no-store'}});
    if(!res.ok || res.redirected || (res.headers.has('age') && res.headers.get('age')!=='0'))return {reason:'AG 额度来源失效'};
    const w=agyWindows(await res.json(),Date.now());
    if(!w)return {reason:'AG 五小时或周窗口缺失、冲突或失效'};
    if(w.usedPercent>=90)return {reason:'AG 额度保护，五小时剩余 '+w.fiveHourRemaining+'%，本周剩余 '+w.weeklyRemaining+'%'};
    // Remaining quota is not an account/billing credential. No UI flag,
    // provider name or third-party snapshot may substitute for this proof.
    const auth=await policy?.(source.binding);
    if(!auth || auth.binding!==source.binding || !opaque(auth.accountRef) || auth.signedIn!==true ||
      auth.authorized!==true || auth.paidCredits!==false || auth.autoTopUp!==false ||
      !Number.isSafeInteger(auth.validUntilMs) || auth.validUntilMs<=Date.now())
      return {reason:'需由宿主核实当前 agy 账户、订阅权限、积分超额使用与自动充值均关闭'};
    const validUntilMs=Math.min(started+60000,auth.validUntilMs,w.fiveHourResetMs||Infinity,w.weeklyResetMs||Infinity);
    if(validUntilMs<=Date.now() || Date.now()<started)return {reason:'AG 额度证据过期'};
    return {check:{...w,quotaSource:'alma-agy-usage',quotaPool:'Gemini Models',quotaCheckedAtMs:started,
      binding:source.binding,accountRef:auth.accountRef,validUntilMs}};
  }catch{return {reason:'AG 同源额度或账户核验失败，本批不可用'};}
}
