(()=>{
const $=q=>document.querySelector(q), nav=$('nav'), doc=$('article'), cfg=window.__HUDCHAT_SHIM__;
if(cfg.mini)document.body.classList.add('mini');
let rows=[], mode='list',selected='',seq=0,request=0;
function el(parent,tag,text){const e=document.createElement(tag);e.textContent=text;parent.append(e);return e}
async function load(key,op='load'){
 const r=await fetch('/api/hudchat?token='+encodeURIComponent(cfg.token),{method:'POST',headers:{Authorization:'Bearer '+cfg.token,'Content-Type':'application/json'},body:JSON.stringify({key,op})});
 if(!r.ok)throw Error('读取失败');return r.json()
}
function render(){
 nav.replaceChildren();const word=$('input').value.toLowerCase();
 for(const r of rows.filter(r=>[r.title,r.model,r.id].join(' ').toLowerCase().includes(word))){
  const b=el(nav,'button',r.title||r.id);el(b,'small',r.model||r.source||'群聊');b.classList.toggle('active',r.id===selected);b.onclick=()=>show(r.id)
 }
 for(const s of doc.querySelectorAll('section'))s.hidden=!!word&&!s.textContent.toLowerCase().includes(word)
}
async function show(id){
 const n=++seq;selected=id;doc.replaceChildren();render();
 try{const d=await load(id,'syncDetail');if(n!==seq)return;
 el(doc,'h3',rows.find(x=>x.id===id)?.title||d.task?.title||'会话');
 for(const m of d.messages||[]){const s=el(doc,'section','');el(s,'small',[m.who||m.role,m.model,m.ts?new Date(m.ts).toLocaleString():''].filter(Boolean).join(' · '));el(s,'div',m.body||m.text||'')}
 if(!d.messages?.length)el(doc,'p',d.error||'暂无消息');
 if(id.startsWith('task:')){const input=el(doc,'input','');input.placeholder='仅存本机的批注';const save=el(doc,'button','保存');save.onclick=async()=>{const a=await load(JSON.stringify({task:id,text:input.value}),'taskNote');if(a.ok)show(id)}}
 render();if(parent!==window)parent.postMessage({type:'hudchat-active-task',id,isTask:id.startsWith('task:')},location.origin)
 }catch{if(n===seq)doc.textContent='读取失败，请刷新。'}
}
async function list(k,id){
 mode=k;const n=++request; ++seq;
 try{const d=await load(k,'syncList');if(n!==request)return;rows=d.rows||d.tasks||[];render();
 if(id||rows.length)await show(id||rows.find(x=>x.id===selected)?.id||rows[0].id);
 else doc.textContent=d.error||(k==='list'?'在 Alma 创建普通会话后，点刷新。':'同一工作区的会话将在这里汇总。')
 }catch{doc.textContent='连接已失效，请重新打开工作台。'}
}
$('#all').onclick=()=>list('list');$('#groups').onclick=()=>list('task:list');$('#again').onclick=()=>list(mode);$('input').oninput=render;
window.addEventListener('message',e=>{if(e.source!==parent||e.origin!==location.origin)return;const v=e.data||{};if(['hud-open-group','hud-locate','hud-reply'].includes(v.type)){const id=v.taskId||v.sessionId||v.id;if(id)list(id.startsWith('task:')?'task:list':'list',id)}});
list('list')
})();
