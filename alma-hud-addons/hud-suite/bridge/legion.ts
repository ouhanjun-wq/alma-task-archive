import {readFileSync,lstatSync} from 'node:fs';
import {join} from 'node:path';
import {homedir} from 'node:os';
function withDuties(data:any){
  const file=join(homedir(),'Library/Application Support/alma/legion/hud-duties.json');
  try{
    const st=lstatSync(file);
    if(!st.isFile()||st.size>262144)return data;
    const map=JSON.parse(readFileSync(file,'utf8'));
    for(const unit of data.units){
      const duty=map[unit.id];
      if(duty?.callsign===unit.callsign&&duty.role===unit.role&&typeof duty.title==='string'&&typeof duty.detail==='string'){
        unit.duty={title:duty.title,detail:duty.detail};
      }
    }
  }catch(e:any){if(e.code!=='ENOENT')throw Error('职责表读取失败 · '+e.message)}
  return data;
}
// Same loopback origin as the subagent reader. No arbitrary paths, headers or credentials from the browser.
const busy = new Set<string>();
async function call(action:string, body?:object) {
  const port=Number(process.env.ALMA_PORT)||23001;
  const r=await fetch('http://127.0.0.1:'+port+'/api/legion/'+action,{
    method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(body?45000:8000),
    headers:{'Content-Type':'application/json'},body:body?JSON.stringify(body):undefined
  });
  const data:any=await r.json().catch(()=>({error:'Alma 未返回 JSON'}));
  if(!r.ok||data.error)throw Object.assign(new Error(String(data.error?.message||data.error||data.message||r.statusText)),{status:r.ok?502:r.status});
  return data;
}
export async function legion(action:string, input?:any){
  if(action==='roster')return withDuties(await call('roster'));
  if(['squads','active'].includes(action))return call(action);
  if(action!=='deploy')throw Object.assign(new Error('不支持的军团操作'),{status:404});
  const squad=typeof input?.squad==='string'?input.squad:'';
  const task=typeof input?.task==='string'?input.task.trim():'';
  if(!squad||!task)throw Object.assign(new Error('请选择队伍并填写任务'),{status:400});
  if(busy.has(squad))throw Object.assign(new Error('这支队伍正在提交，请勿重复派单'),{status:409});
  busy.add(squad);
  try{
    const s=(await call('squads')).squads.find((v:any)=>v.name===squad);
    if(!s)throw Object.assign(new Error('队伍不存在，请刷新名单'),{status:404});
    if(s.activeOp)throw Object.assign(new Error('该队已有进行中的行动'),{status:409});
    const data=await call('deploy',{squad:s.name,cwd:s.cwd,task});
    if(!data.op?.id)throw new Error('未收到行动编号，请先刷新核对状态');
    return {op:data.op,lead:data.lead,threadId:data.threadId};
  }finally{busy.delete(squad)}
}
