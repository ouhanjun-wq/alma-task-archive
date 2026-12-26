import { createInterface } from 'node:readline';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { HOME, validateSessionId, validateTaskId, redactDeep, redactText } from './sanitize';

const PYTHON_BIN = '/usr/bin/python3';
const HUDCHAT_ADAPTER = path.join(HOME, '.config', 'alma', 'plugins', 'hud-suite', 'bridge', 'hudchat_full.py');
const CONV_DB = path.join(HOME, 'Library', 'Application Support', 'AgentHUDPrivate', 'conversations.sqlite');
const ALMA_DB = path.join(HOME, 'Library', 'Application Support', 'alma', 'chat_threads.db');
const LAST_READINGS = path.join(HOME, 'Library', 'Application Support', 'app.agenthud.mac', 'last-account-readings.json');
const SAFE_OPEN_EXTS = new Set(['.pdf', '.jpg', '.jpeg', '.png', '.heic', '.mov', '.mp4', '.webp', '.txt', '.md', '.rtf']);

const CACHE_LIMIT = 64;
const DB_RECHECK_MS = 30_000;

interface CacheEntry<T> {
  at: number;
  data: T;
  stamp: string | undefined;
}

function sqliteStamp(db: string): string {
  // WAL writes can change data while the main file stays untouched. SHM also
  // changes on reads, so it is intentionally outside the data signature.
  return ['', '-wal', '-journal'].map((suffix) => {
    try {
      const st = fs.statSync(db + suffix, { bigint: true });
      return [st.dev, st.ino, st.size, st.mtimeNs, st.ctimeNs].join(':');
    } catch (err: any) {
      if (err?.code === 'ENOENT') return 'missing';
      throw err;
    }
  }).join('|');
}

export interface ExchangeEvent {
  atMs: number;
  state: string;
  reason: string | null;
}

export interface ExchangeEdge {
  taskId?:string|null;
  parentThread?:string;
  fromHost?:string;
  toHost?:string;
  chain:string|null;
  count:number|null;
  asked:boolean;
  answered:boolean|null;
  pickUp:boolean|null;
  waitsForUser:boolean|null;
  nativeReason:string|null;
  eventState:string|null;
  eventReason:string|null;
  replyVerified:boolean;
  messagingMatched:boolean;
  id: string;
  fromSource: string;
  fromSession: string;
  fromTitle: string;
  toSource: string;
  toSession: string;
  toTitle: string;
  replyTo: string | null;
  repliedBy: string | null;
  sentAtMs: number;
  endedAtMs: number | null;
  state: string;
  events: ExchangeEvent[];
  wordsPreview: string;
  fullWords: string;
}

interface ExchangeRead {
  rows: ExchangeEdge[];
  recentIds: string[];
  arrivalIds: string[];
  changedIds: string[];
  rowId: string | null;
  eventRowId: string | null;
}

export interface AlmaSubagentStep {
  id: string;
  threadId: string;
  threadTitle: string;
  model: string;
  toolNames: string[];
  textPreview: string;
  durationMs: number;
  createdAtMs: number;
}

export interface AlmaThreadMeta {
  id: string;
  title: string;
  model: string;
  isGenerating: boolean;
  updatedAt: string;
  updatedAtMs: number;
}

export class HudChatClient {
  private cache = new Map<string, CacheEntry<any>>();
  private inflight = new Map<string, { promise: Promise<any>; invalidated: boolean }>();
  private exchangeCursor: { dbId: string; rowId: string | null; eventRowId: string | null } | undefined;
  private errors = new Map<string, string>();
  private activeProcs = new Set<ReturnType<typeof spawn>>();
  private disposed = false;
  private lastOkAt: number | null = null;

  async refreshWidget(){ /* live state is refreshed by the aggregator */ }
  async profileUsage(start:string,end:string,minutes:number,exclude:boolean) {
    const script=path.join(path.dirname(HUDCHAT_ADAPTER),'vendor_hudchat','usage.py');
    return JSON.parse(await this.runPython(['-IB',script,start,end,String(minutes),exclude?'1':'0'],15000));
  }
  getHealth() {
    const lastError = [...this.errors.values()].pop() ?? null;
    return {
      ok: this.lastOkAt !== null && lastError === null,
      available: fs.existsSync(HUDCHAT_ADAPTER),
      convDbAvailable: fs.existsSync(CONV_DB),
      almaDbAvailable: fs.existsSync(ALMA_DB),
      lastOkAt: this.lastOkAt,
      lastError,
    };
  }

  private worker?: import('node:child_process').ChildProcessWithoutNullStreams;
  private sequence=0;
  private pending=new Map<number,(error?:Error,result?:unknown)=>void>();
  private connect(){
    if(this.worker)return this.worker;
    const child=spawn(PYTHON_BIN,['-IBu',path.join(path.dirname(HUDCHAT_ADAPTER),'hud_worker.py')],{stdio:['pipe','pipe','pipe']});
    this.worker=child;
    child.stderr.resume();
    const fail=()=>{
      if(this.worker!==child)return;
      this.worker=undefined;
      child.kill();
      for(const finish of [...this.pending.values()])finish(new Error('worker disconnected'));
    };
    child.on('error',fail).on('close',fail);
    child.stdin.on('error',fail);
    createInterface({input:child.stdout}).on('line',line=>{
      if(this.worker!==child)return;
      try {
        const r=JSON.parse(line);
        this.pending.get(r.id)?.(r.error?new Error(r.error.message):undefined,r.result);
      }catch{fail()}
    });
    return child;
  }
  private async rpc(method:string,args:string[],timeout=6000,input?:string,retry=true):Promise<string>{
    if(this.disposed)throw Error('disposed');
    const id=++this.sequence, child=this.connect();
    const line=JSON.stringify({jsonrpc:'2.0',id,method,params:[args,input?JSON.parse(input):null]})+'\n';
    try{
      return await new Promise<string>((resolve,reject)=>{
        const timer=setTimeout(()=>child.kill(),timeout);
        timer.unref();
        this.pending.set(id,(error,result)=>{
          clearTimeout(timer);this.pending.delete(id);
          if(error)reject(error);else resolve(JSON.stringify(result));
        });
        child.stdin.write(line,err=>{if(err)child.kill()});
      });
    }catch(err:any){
      if(retry && !this.disposed && err.message==='worker disconnected')return this.rpc(method,args,timeout,input,false);
      throw err;
    }
  }
  async archiveSteps(items:any[]){
    await this.rpc('history',[],6000,JSON.stringify(items));
  }
  async stepPage(before=0){
    return JSON.parse(await this.rpc('history',[String(before)]));
  }

  private runPython(args: string[], timeoutMs = 15000, stdinText?: string): Promise<string> {
    if (this.disposed) return Promise.reject(new Error('HudChatClient disposed'));
    return new Promise((resolve, reject) => {
      const proc = spawn(PYTHON_BIN, args, { stdio: ['pipe', 'pipe', 'pipe'] });
      this.activeProcs.add(proc);
      const chunks: Buffer[] = [];
      let errText = '';
      let settled = false;
      const done = (err: Error | null, out?: string) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.activeProcs.delete(proc);
        if (err) reject(err);
        else resolve(out || '');
      };
      const timer = setTimeout(() => {
        try { proc.kill('SIGTERM'); } catch {}
        done(new Error('python read timeout'));
      }, timeoutMs);
      timer.unref();
      proc.stdout.on('data', (c: Buffer) => chunks.push(c));
      proc.stderr.on('data', (c: Buffer) => { errText += c.toString('utf8'); });
      proc.on('error', (err) => done(err));
      proc.on('close', (code) => {
        if (code !== 0) {
          done(new Error(errText.trim() || `python exit ${code}`));
        } else {
          done(null, Buffer.concat(chunks).toString('utf8'));
        }
      });
      try {
        if (stdinText !== undefined) proc.stdin.write(stdinText);
        proc.stdin.end();
      } catch {}
    });
  }

  private async cachedCall<T>(
    key: string, ttlMs: number, loader: () => Promise<T>, force = false, sourceStamp?: () => string,
  ): Promise<T> {
    if (this.disposed) throw new Error('HudChatClient disposed');
    const existing = this.inflight.get(key);
    if (existing) {
      if (!existing.invalidated) return existing.promise as Promise<T>;
      // A write raced the old read. Let the process finish, then share a fresh
      // read among the callers waiting for this key.
      await existing.promise.catch(() => {});
      return this.cachedCall(key, ttlMs, loader, force, sourceStamp);
    }

    const readStamp = () => {
      try { return sourceStamp?.(); } catch { return undefined; }
    };
    const stamp = readStamp();
    const hit = this.cache.get(key);
    if (!force && hit && Date.now() - hit.at < ttlMs && hit.stamp === stamp && (!sourceStamp || stamp !== undefined)) {
      this.cache.delete(key);
      this.cache.set(key, hit);
      return hit.data as T;
    }

    const entry = { promise: Promise.resolve().then(loader), invalidated: false };
    entry.promise = entry.promise.then((data) => {
      if (!entry.invalidated && !this.disposed) {
        const now = Date.now();
        this.lastOkAt = now;
        this.errors.delete(key);
        this.cache.delete(key);
        if (!sourceStamp || (stamp !== undefined && stamp === readStamp())) {
          this.cache.set(key, { at: now, data, stamp });
          if (this.cache.size > CACHE_LIMIT) this.cache.delete(this.cache.keys().next().value!);
        }
      }
      return data;
    }).catch((err) => {
      if (!entry.invalidated && !this.disposed) {
        this.errors.delete(key);
        this.errors.set(key, String(err?.message || err));
        if (this.errors.size > CACHE_LIMIT) this.errors.delete(this.errors.keys().next().value!);
      }
      throw err;
    }).finally(() => {
      this.inflight.delete(key);
    });
    this.inflight.set(key, entry);
    return entry.promise;
  }

  invalidate(prefix?: string) {
    for (const k of this.cache.keys()) {
      if (!prefix || k.startsWith(prefix)) this.cache.delete(k);
    }
    for (const [key, entry] of this.inflight) {
      if (!prefix || key.startsWith(prefix)) entry.invalidated = true;
    }
  }

  async getSessionList(force = false) {
    return this.cachedCall('read:list', 12000, async () => {
      const raw = await this.runPython(['-IB', HUDCHAT_ADAPTER, 'list'], 18000);
      return redactDeep(JSON.parse(raw), true);
    }, force);
  }

  async getTaskList(force = false) {
    return this.cachedCall('read:task:list', 5000, async () => {
      const raw = await this.runPython(['-IB', HUDCHAT_ADAPTER, 'task:list'], 18000);
      return redactDeep(JSON.parse(raw), true);
    }, force);
  }

  async getSessionDetail(id: string, force = false) {
    if (!validateSessionId(id)) throw new Error('会话编号格式无效');
    return this.cachedCall(`read:session:${id}`, 8000, async () => {
      const raw = await this.runPython(['-IB', HUDCHAT_ADAPTER, id], 18000);
      return redactDeep(JSON.parse(raw), true);
    }, force);
  }

  async getTaskDetail(taskId: string, force = false) {
    if (!validateTaskId(taskId)) throw new Error('任务编号格式无效');
    return this.cachedCall(`read:task:${taskId}`, 2000, async () => {
      const raw = await this.runPython(['-IB', HUDCHAT_ADAPTER, taskId], 18000);
      return redactDeep(JSON.parse(raw), true);
    }, force);
  }

  async runHudChatOp(op: string, key: string): Promise<any> {
    if (op === 'load' || op === 'syncList' || op === 'syncDetail') {
      if (key === 'list') return this.getSessionList(op === 'syncList');
      if (key === 'task:list') return this.getTaskList(op==='syncList');
      if (validateTaskId(key)) return this.getTaskDetail(key, op === 'syncDetail');
      if (validateSessionId(key)) return this.getSessionDetail(key, op === 'syncDetail');
      return { error: '无效的记录编号' };
    }
    if (op === 'regroup') {
      if (!/^task:(?:split:[0-9a-f]{18}|(?:add|join):[0-9a-f]{18}:[0-9a-f]{18})$/.test(key)) {
        return { error: '无效的分组操作' };
      }
      const raw = await this.runPython(['-IB', HUDCHAT_ADAPTER, key], 15000);
      this.invalidate('read:task:');
      return redactDeep(JSON.parse(raw), true);
    }
    if (op === 'taskNote') {
      if (!key || key.length > 128 * 1024) return { ok: false, error: '内容超长或为空' };
      let parsed: any;
      try { parsed = JSON.parse(key); } catch { return { ok: false, error: '批注格式错误' }; }
      if (!validateTaskId(String(parsed?.task || ''))) return { ok: false, error: '任务编号无效' };
      const raw = await this.runPython(['-IB', HUDCHAT_ADAPTER, '--tasknote'], 18000, key);
      this.invalidate(`read:task:${parsed.task}`);
      this.invalidate('read:task:list');
      return JSON.parse(raw);
    }
    if (op === 'open' || op === 'reveal') {
      return this.openLocalFile(key, op === 'reveal');
    }
    return { error: `不支持的操作: ${op}` };
  }

  private openLocalFile(rawPath: string, revealOnly: boolean): Promise<{ ok: boolean; error?: string }> {
    return new Promise((resolve) => {
      if (!rawPath || typeof rawPath !== 'string' || rawPath.includes('\0')) {
        resolve({ ok: false, error: '路径无效' });
        return;
      }
      let resolved: string;
      try {
        resolved = fs.realpathSync(rawPath.startsWith('~/') ? path.join(HOME, rawPath.slice(2)) : rawPath);
      } catch {
        resolve({ ok: false, error: '文件不存在' });
        return;
      }
      if (!resolved.startsWith(HOME + path.sep)) {
        resolve({ ok: false, error: '仅允许打开用户主目录下的文件' });
        return;
      }
      const ext = path.extname(resolved).toLowerCase();
      const args = !revealOnly && SAFE_OPEN_EXTS.has(ext) ? [resolved] : ['-R', resolved];
      const proc = spawn('/usr/bin/open', args, { stdio: 'ignore' });
      proc.on('error', (err) => resolve({ ok: false, error: err.message }));
      proc.on('close', (code) => resolve(code === 0 ? { ok: true } : { ok: false, error: '打开失败' }));
    });
  }

  async getRecentExchanges(limit = 80, force = false, before?: {at:number,id:string}): Promise<ExchangeEdge[]> {
    if (!fs.existsSync(CONV_DB)) return [];
    if (before) return (await this.readExchanges(limit,undefined,undefined,undefined,before)).rows;
    return this.cachedCall(`db:exchanges:${limit}`, DB_RECHECK_MS, async () => {
      return (await this.readExchanges(limit)).rows;
    }, force, () => sqliteStamp(CONV_DB));
  }

  async getLiveExchanges(since: number, force = false) {
    if (!fs.existsSync(CONV_DB)) {
      this.exchangeCursor = undefined;
      return { recent: [], arrivals: [], changes: [] };
    }
    const key = 'db:exchanges:live';
    const result = await this.cachedCall(key, DB_RECHECK_MS, async () => {
      const st = fs.statSync(CONV_DB, { bigint: true });
      const dbId = `${st.dev}:${st.ino}:${st.birthtimeNs}`;
      const cursor = this.exchangeCursor?.dbId === dbId ? this.exchangeCursor : undefined;
      const rows = await this.readExchanges(80, since, cursor?.rowId, cursor?.eventRowId);
      this.exchangeCursor = { dbId, rowId: rows.rowId, eventRowId: rows.eventRowId };
      const byId = new Map(rows.rows.map((row) => [row.id, row]));
      const recent = rows.recentIds.map((id) => byId.get(id)!);
      return {
        recent,
        arrivals: rows.arrivalIds.map(id => byId.get(id)!),
        changes: rows.changedIds.map(id => byId.get(id)!),
      };
    }, force, () => sqliteStamp(CONV_DB));
    const cached = this.cache.get(key);
    if (cached?.data === result && (result.arrivals.length || result.changes.length)) {
      // The consumer receives the whole burst, while the cache keeps only the
      // recent display window for idle polling.
      cached.data = { recent: result.recent, arrivals: [], changes: [] };
    }
    return result;
  }

  private async readExchanges(
    limit: number, since?: number, afterRowId?: string | null, afterEventRowId?: string | null, before?: {at:number,id:string},
  ): Promise<ExchangeRead> {

    const raw = await this.rpc('exchanges', [CONV_DB, String(limit), since === undefined ? '' : String(since),
      afterRowId ?? '', afterEventRowId ?? '', before ? String(before.at) : '', before?.id ?? '',
    ], 6000);
    return redactDeep(JSON.parse(raw) as ExchangeRead, true);
  }

  // Lead exposes the assignment and state, including isolated children.
  // Match both ids before reading model and time. No transcript, title, draft
  // or tool payload from a child enters this metadata-only path.
  async leadMetadata(links:{thread:string,id:string}[]):Promise<{thread:string,id:string,model:string,updatedAt:string}[]> {
    if(!links.length || !fs.existsSync(ALMA_DB))return [];

    const pairs=links.map(x=>[x.thread,x.id]);
    const output=await this.rpc('links', [ALMA_DB],3000,JSON.stringify(pairs));
    return redactDeep(JSON.parse(output),true);
  }

  async getActiveAlmaTurns(limit = 20, force = false, include:string[]=[]): Promise<AlmaThreadMeta[]> {
    if (!fs.existsSync(ALMA_DB)) return [];
    return this.cachedCall(`db:alma:${limit}:${JSON.stringify(include)}`, DB_RECHECK_MS, async () => {

      const raw = await this.rpc('turns', [ALMA_DB, String(limit)], 5000, JSON.stringify(include));
      return redactDeep(JSON.parse(raw) as AlmaThreadMeta[], true);
    }, force, () => sqliteStamp(ALMA_DB));
  }

  async getAlmaSubagentSteps(limit = 16, force = false): Promise<AlmaSubagentStep[]> {
    if (!fs.existsSync(ALMA_DB)) return [];
    return this.cachedCall(`db:alma_steps:${limit}`, DB_RECHECK_MS, async () => {

      const raw = await this.rpc('steps', [ALMA_DB, String(limit)], 5000);
      return redactDeep(JSON.parse(raw) as AlmaSubagentStep[], true).map((x) => ({
        ...x,
        textPreview: redactText(x.textPreview, true),
      }));
    }, force, () => sqliteStamp(ALMA_DB));
  }

  readFallbackReadings(): any | null {
    try {
      if (!fs.existsSync(LAST_READINGS)) return null;
      return redactDeep(JSON.parse(fs.readFileSync(LAST_READINGS, 'utf8')), true);
    } catch {
      return null;
    }
  }

  dispose() {
    this.disposed = true;
    this.worker?.stdin.end();
    for (const proc of this.activeProcs) {
      try { proc.kill('SIGTERM'); } catch {}
    }
    this.activeProcs.clear();
    this.cache.clear();
    this.inflight.clear();
    this.errors.clear();
  }
}
