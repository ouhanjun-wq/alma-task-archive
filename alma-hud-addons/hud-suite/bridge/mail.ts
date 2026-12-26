import {createHash} from 'node:crypto';
import fs from 'node:fs';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';
import {HOME,redactText} from './sanitize';

export type Letter={id:string,from:string,to:string,at:number,text:string,reply?:string,task?:string,blocked?:boolean};
const MAX_CACHED_BOARDS = 128;
const MAX_CACHE_BYTES = 16 * 1024 * 1024;
const cache = new Map<string, { stamp: string; rows: Letter[]; newest: number; bytes: number }>();
let cacheBytes = 0;

function fileStamp(st: BigIntStats): string {
 return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
}

function evict(file: string) {
 const cached = cache.get(file);
 if (!cached) return;
 cacheBytes -= cached.bytes;
 cache.delete(file);
}

function remember(file: string, stamp: string, rows: Letter[]) {
 const bytes = 2 * stamp.length + rows.reduce((sum, row) =>
  sum + 128 + 2 * (row.id.length + row.from.length + row.to.length + row.text.length +
   (row.reply?.length ?? 0) + (row.task?.length ?? 0)), 0);
 if (bytes > MAX_CACHE_BYTES) return;
 const newest = rows.reduce((at, row) => Math.max(at, row.at), -Infinity);
 // Keep boards with newer letters even when enumeration starts with old ones.
 while (cache.size >= MAX_CACHED_BOARDS || cacheBytes + bytes > MAX_CACHE_BYTES) {
  let oldest: string | undefined;
  let oldestAt = Infinity;
  for (const [name, entry] of cache) {
   if (entry.newest < oldestAt) {
    oldest = name;
    oldestAt = entry.newest;
   }
  }
  if (!oldest || newest <= oldestAt) return;
  evict(oldest);
 }
 cache.set(file, { stamp, rows, newest, bytes });
 cacheBytes += bytes;
}

// Only public board entries. Private notes, raw desktop transcripts and drafts are never enumerated.
export function boardLetters(root=path.join(HOME,'AI-Collab','群聊')):Letter[]{
 root=path.resolve(root);
 const out:Letter[]=[];
 const seen=new Set<string>();
 const dirs=fs.existsSync(root)?fs.readdirSync(root,{withFileTypes:true}):[];
 for(const dir of dirs){
  if(!dir.isDirectory()||!/^([a-f0-9]{18})$/.test(dir.name))continue;
  const folder=path.join(root,dir.name), file=path.join(folder,'群聊.md'), meta=path.join(folder,'.范围.json');
  try{
   const st=fs.lstatSync(file,{bigint:true});
   if(!st.isFile()||st.size>12000000n)continue;
   const desk=path.join(folder,'桌面交接');
   const metaStat=fs.lstatSync(meta,{bigint:true,throwIfNoEntry:false});
   const readableMeta=metaStat?.isFile()&&metaStat.size<16000000n?metaStat:undefined;
   const receipts=new Map<string,string>();
   if(fs.lstatSync(desk,{throwIfNoEntry:false})?.isDirectory()){
    for(const entry of fs.readdirSync(desk,{withFileTypes:true})){
     if(!entry.isDirectory()||!/^[a-f0-9]{16}$/.test(entry.name))continue;
     const receipt=path.join(desk,entry.name,'回执.json');
     const receiptStat=fs.lstatSync(receipt,{bigint:true,throwIfNoEntry:false});
     if(receiptStat?.isFile())receipts.set(receipt,fileStamp(receiptStat));
    }
   }
   const key=JSON.stringify([fileStamp(st),readableMeta?fileStamp(readableMeta):null,[...receipts]]);
   seen.add(file);
   const last=cache.get(file);
   if(last?.stamp===key){out.push(...last.rows);continue}
   evict(file);
   const md=fs.readFileSync(file,'utf8');
   const modifiedAt=Number(st.mtimeNs)/1e6;
   const task='task:'+dir.name, rows:Letter[]=[];
   const ids=new Map<string,any>();
   if(readableMeta)
    for(const row of JSON.parse(fs.readFileSync(meta,'utf8')).contributions||[])ids.set(row.id,row);
   const desktop=new Map<string,any>();
   for(const f of receipts.keys())try{
     const d=JSON.parse(fs.readFileSync(f,'utf8'));
     if(d.task!==task||d.token!=='desktop:'+path.basename(path.dirname(f)))continue;
     for(const part of [d.question,d.answer]){
       const row=ids.get(part?.id);
       if(!row||row.name!==part.name||createHash('sha256').update(row.text).digest('hex')!==part.bodyHash)continue;
       desktop.set(row.id,{at:part.time,reply:part===d.answer?d.question.id:undefined,to:part===d.question?d.model:d.question.name});
     }
   }catch{}
   const authors=new Map<string,string>();
   const blocks=[...md.matchAll(/^## (.+?)　·　([a-f0-9]{12})　·　(\d\d-\d\d \d\d:\d\d)\s*\n((?:>[^\n]*(?:\n|$))+)/gm)];
   for(const m of blocks)authors.set(m[2],m[1]);
   for(const [,from,id,clock,quoted] of blocks){
    const row=ids.get(id), text=quoted.replace(/^> ?/gm,'').trim();
    const ref=desktop.get(id)?.reply||row?.links?.reply_to||text.split('\n')[0].match(/回应 ([a-f0-9]{12})/)?.[1];
    const dispatch=text.match(/(?:^|\n)【桌面派单 → ([^】\n]+)】/);
    const to=desktop.get(id)?.to||dispatch?.[1]||authors.get(ref);
    if(!to||from===to)continue;
    let at=desktop.get(id)?.at||row?.time||Date.parse(new Date(modifiedAt).getFullYear()+'-'+clock.replace(' ','T')+':00');
    if(at>modifiedAt+86400000)at=new Date(at).setFullYear(new Date(at).getFullYear()-1);
    if(!Number.isFinite(at))continue;
    rows.push({id:task+':'+id,from,to,at,task,reply:ref?task+':'+ref:undefined,blocked:row?.links?.kind==='blocked',
      text:redactText(text.replace(/^[^\n]*\n\n/,'').replace(/^【桌面派单 → [^】]+】\s*/,''),true)});
   }
   remember(file,key,rows);out.push(...rows);
  }catch{continue}
 }
 for(const file of cache.keys())if(path.dirname(path.dirname(file))===root&&!seen.has(file))evict(file);
 return out.sort((a,b)=>b.at-a.at).slice(0,100);
}
