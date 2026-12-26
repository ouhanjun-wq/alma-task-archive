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

  async refreshWidget(){
    const base=path.join(path.dirname(HUDCHAT_ADAPTER),'vendor_hudchat');
    const dir=[process.env.HUD_RESOURCES_DIR,base,path.join(HOME,'Applications/HUD 会话.app/Contents/Resources')].find(p=>p&&path.isAbsolute(p)&&fs.existsSync(path.join(p,'usage.py')));
    if(dir)await this.runPython(['-IB',path.join(dir,'usage.py')],15000);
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
    return this.cachedCall('read:task:list', 1250, async () => {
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
    return this.cachedCall(`read:task:${taskId}`, 320, async () => {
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
    const py = `
import sqlite3, json, sys, urllib.parse
db, lim, since, after, after_event, at, before_id = sys.argv[1:]
lim = int(lim)
uri = 'file:' + urllib.parse.quote(db) + '?mode=ro'
c = sqlite3.connect(uri, uri=True, timeout=0.6)
c.execute('PRAGMA query_only=ON')
c.execute('PRAGMA trusted_schema=OFF')
c.execute('BEGIN')
fields = """
SELECT e.id, e.from_source, e.from_session, coalesce(e.from_title,''),
       e.to_source, e.to_session, coalesce(e.to_title,''),
       e.reply_to, e.replied_by, e.sent_at_ms, e.ended_at_ms,
       substr(coalesce(e.words,''), 1, 220),
       coalesce(e.words,''),e.fingerprint,e.asked
FROM exchange e
"""
recent = c.execute(fields + " WHERE (? IS NULL OR (coalesce(e.sent_at_ms,0),e.id)<(?,?)) ORDER BY coalesce(e.sent_at_ms,0) DESC,e.id DESC LIMIT ?", (int(at) if at else None,int(at or 0),before_id,lim)).fetchall()
recent_ids = [r[0] for r in recent]
rows = {r[0]: r for r in recent}
row_id = None
event_row_id = None
arrival_ids = []
changed_ids = []
if since:
    # Read bursts between polls independently of the bounded display window.
    try:
        row_id = c.execute("SELECT max(rowid) FROM exchange").fetchone()[0]
    except sqlite3.OperationalError as err:
        if 'rowid' not in str(err): raise
    if after and row_id is not None and row_id >= int(after):
        extra = c.execute(fields + " WHERE e.rowid > ? AND e.sent_at_ms >= ?", (int(after), int(since)))
    else:
        extra = c.execute(fields + " WHERE e.sent_at_ms >= ?", (int(since),))
    for r in extra:
        if r[0] not in rows:
            arrival_ids.append(r[0])
            rows[r[0]] = r
    event_row_id = c.execute("SELECT max(rowid) FROM exchange_event").fetchone()[0]
    if after_event and event_row_id is not None and event_row_id >= int(after_event):
        touched = c.execute("SELECT DISTINCT id FROM exchange_event WHERE rowid > ?", (int(after_event),))
    else:
        touched = c.execute("SELECT DISTINCT id FROM exchange_event WHERE at_ms >= ?", (int(since),))
    changed_ids = [r[0] for r in touched]
    missing = [eid for eid in changed_ids if eid not in rows]
    for start in range(0, len(missing), 400):
        chunk = missing[start:start+400]
        q = ','.join(['?'] * len(chunk))
        for r in c.execute(fields + f" WHERE e.id IN ({q})", chunk):
            rows[r[0]] = r
    changed_ids = [eid for eid in changed_ids if eid in rows]
ids = list(rows)
# The label belongs to the original send. Replies inherit it only along
# authenticated reverse endpoints, even outside the visible history window.
import re, pathlib
# Keep lifecycle metadata separate from the immutable exchange and event log.
# Never export requestId, fingerprint, cursor, client payloads or the raw JSON.
ledger={}
try:
    path=pathlib.Path(db).parent/'messaging/messages.json'
    if path.is_file() and not path.is_symlink() and path.stat().st_size<64000000:
        payload=json.loads(path.read_text(encoding='utf8'))
        ledger={x['id']:x for x in payload.get('messages',[]) if isinstance(x,dict) and isinstance(x.get('id'),str)}
except (OSError,ValueError,AttributeError,TypeError):
    pass
def meta(row):
    m=ledger.get(row[0])
    if not m or not row[13] or row[13]!=m.get('fingerprint') or row[9]!=m.get('sentAtMs') or row[7]!=m.get('replyTo'):return {}
    for end,client,sid in [('from',row[1],row[2]),('to',row[4],row[5])]:
        who=m.get(end)
        if not isinstance(who,dict) or (who.get('client'),who.get('sessionId'))!=(client,sid):return {}
    return m
def flag(m,k):
    return m.get(k) if type(m.get(k)) is bool else None
def token(v):
    return v if isinstance(v,str) and re.fullmatch('[a-zA-Z0-9_.:-]{1,128}',v) else None
parents={r[0]:(r[2],r[5],r[7],r[12]) for r in rows.values()}
def thread_label(mid):
    seen=set()
    for _ in range(64):
        if mid in seen or mid not in parents:return None
        seen.add(mid)
        src,dst,ref,text=parents[mid]
        if not ref:
            match=re.match(r'^\\[群聊 (task:[a-f0-9]{18})\\](?:\\s|$)',text or '')
            return match[1] if match else None
        if ref not in parents:
            row=c.execute("select from_session,to_session,reply_to,substr(words,1,100) from exchange where id=?",(ref,)).fetchone()
            if not row:return None
            parents[ref]=row
        if parents[ref][:2]!=(dst,src):return None
        mid=ref
    return None
labels={r[0]:thread_label(r[0]) for r in rows.values()}
# This private lookup only controls the workbench's local view of an existing
# exchange. Neither participant, event nor delivery state comes from a board.
bindings={}
for task in set(labels.values()):
    if not task:continue
    file=pathlib.Path.home()/'AI-Collab'/'群聊'/task[5:]/'.原生通道.json'
    try:
        if file.resolve()!=file or not file.is_file() or file.stat().st_size>32000:continue
        conf=json.loads(file.read_text(encoding='utf8'))
        if conf.get('task')==task and conf.get('version')==1:
            wb=conf.get('workbench',{})
            if isinstance(wb,dict) and isinstance(wb.get('sessions'),dict) and token(wb.get('parentThread')):
                bindings[task]=wb
    except (ValueError,OSError,AttributeError):pass
ev_map = {}
for start in range(0, len(ids), 400):
    chunk = ids[start:start+400]
    q = ','.join(['?'] * len(chunk))
    for eid, at_ms, state, reason in c.execute(f"SELECT id, at_ms, state, reason FROM exchange_event WHERE id IN ({q}) ORDER BY rowid ASC", chunk):
        ev_map.setdefault(eid, []).append({'atMs': at_ms or 0, 'state': state or '', 'reason': reason})
out = []
for r in rows.values():
    m=meta(r)
    binding=bindings.get(labels[r[0]],{})
    hosts=binding.get('sessions',{})
    linked=r[2] in hosts and r[5] in hosts and r[1]=='codex' and r[4]=='codex'
    view={'parentThread':binding['parentThread'],'fromHost':str(hosts[r[2]])[:24],'toHost':str(hosts[r[5]])[:24]} if linked else {}
    reply=r[8] or token(m.get('repliedBy'))
    verified=bool(reply and c.execute('SELECT 1 FROM exchange WHERE id=? AND reply_to=? AND from_session=? AND to_session=? AND from_source=? AND to_source=?',(reply,r[0],r[5],r[2],r[4],r[1])).fetchone())
    evs = ev_map.get(r[0], [])
    last_state = evs[-1]['state'] if evs else None
    msg_state=token(m.get('state'))
    current=last_state if last_state in ('uncertain','refused','cancelled','failed') else msg_state or last_state or 'unknown'
    out.append({
        **view, 'taskId':labels[r[0]], 'chain':token(m.get('chain')), 'count':m.get('count') if type(m.get('count')) is int else None,
        'asked':bool(r[14] or m.get('asked') is True), 'answered':flag(m,'answered'), 'pickUp':flag(m,'pickUp'),
        'waitsForUser':flag(m,'waitsForUser'), 'messagingMatched':bool(m), 'replyVerified':verified,
        'nativeReason':m['reason'] if isinstance(m.get('reason'),str) and not verified else None,
        'eventState':last_state, 'eventReason':evs[-1]['reason'] if evs else None,
        'id': r[0], 'fromSource': r[1], 'fromSession': r[2], 'fromTitle': r[3],
        'toSource': r[4], 'toSession': r[5], 'toTitle': r[6],
        'replyTo': r[7], 'repliedBy': reply, 'sentAtMs': r[9], 'endedAtMs': r[10],
        'state': current, 'events': evs,
        'wordsPreview': r[11], 'fullWords': r[12]
    })
c.close()
print(json.dumps({
    'rows': out, 'recentIds': recent_ids, 'arrivalIds': arrival_ids, 'changedIds': changed_ids,
    'rowId': str(row_id) if row_id is not None else None,
    'eventRowId': str(event_row_id) if event_row_id is not None else None,
}, ensure_ascii=False))
`;
    const raw = await this.runPython([
      '-IB', '-c', py, CONV_DB, String(limit), since === undefined ? '' : String(since),
      afterRowId ?? '', afterEventRowId ?? '', before ? String(before.at) : '', before?.id ?? '',
    ], 6000);
    return redactDeep(JSON.parse(raw) as ExchangeRead, true);
  }

  // Lead exposes the assignment and state, including isolated children.
  // Match both ids before reading model and time. No transcript, title, draft
  // or tool payload from a child enters this metadata-only path.
  async leadMetadata(links:{thread:string,id:string}[]):Promise<{thread:string,id:string,model:string,updatedAt:string}[]> {
    if(!links.length || !fs.existsSync(ALMA_DB))return [];
    const py=`
import sqlite3, json, sys, urllib.parse
uri='file:'+urllib.parse.quote(sys.argv[1])+'?mode=ro'
c=sqlite3.connect(uri,uri=True,timeout=.6)
c.execute('PRAGMA query_only=ON')
rows=[]
for parent,child in json.load(sys.stdin):
    row=c.execute("""
      SELECT t.model,t.updated_at FROM chat_threads t
      JOIN chat_threads p ON p.id=? AND coalesce(p.is_incognito,0)=0
      WHERE t.id=? AND json_valid(t.metadata)
        AND json_extract(t.metadata,'$.leadParentId')=p.id
        AND (coalesce(t.is_incognito,0)=0 OR json_extract(t.metadata,'$.isolated')=1)
        AND NOT EXISTS (SELECT 1 FROM thread_trash d WHERE d.thread_id=t.id)
      """,(parent,child)).fetchone()
    if row: rows.append(dict(thread=parent,id=child,model=row[0] or '',updatedAt=row[1]))
c.close()
print(json.dumps(rows,ensure_ascii=False))
`;
    const pairs=links.map(x=>[x.thread,x.id]);
    const output=await this.runPython(['-IB','-c',py,ALMA_DB],3000,JSON.stringify(pairs));
    return redactDeep(JSON.parse(output),true);
  }

  async getActiveAlmaTurns(limit = 20, force = false, include:string[]=[]): Promise<AlmaThreadMeta[]> {
    if (!fs.existsSync(ALMA_DB)) return [];
    return this.cachedCall(`db:alma:${limit}:${JSON.stringify(include)}`, DB_RECHECK_MS, async () => {
      const py = `
import sqlite3, json, sys, urllib.parse, datetime
db = sys.argv[1]
lim = int(sys.argv[2])
uri = 'file:' + urllib.parse.quote(db) + '?mode=ro'
c = sqlite3.connect(uri, uri=True, timeout=0.6)
c.execute('PRAGMA query_only=ON')
rows = c.execute("""
SELECT id, title, coalesce(model,''), coalesce(is_generating,0), updated_at
FROM chat_threads
WHERE coalesce(is_incognito,0)=0
ORDER BY is_generating DESC, updated_at DESC
LIMIT ?
""", (lim,)).fetchall()
# Keep the selected thread and explicit Lead children even beyond the recent window.
extra=set(json.load(sys.stdin))-set(r[0] for r in rows)
for k in sorted(extra):
    r=c.execute("SELECT id,title,coalesce(model,''),coalesce(is_generating,0),updated_at FROM chat_threads WHERE id=? AND coalesce(is_incognito,0)=0",(k,)).fetchone()
    if r: rows.append(r)
events={}
for tid,_,_,active,_ in rows:
    if not active: continue
    msg=c.execute("SELECT id,message,updated_at FROM chat_messages WHERE thread_id=? ORDER BY timestamp DESC LIMIT 1",(tid,)).fetchone()
    if not msg: continue
    try:
        m=json.loads(msg[1])
        if m.get("role")!="assistant": continue
        parts=m.get("parts") or []
        for i in range(len(parts)-1,-1,-1):
            part=parts[i]
            kind=str(part.get("type") or "")
            if kind=="text" and part.get("text"):
                label="正在撰写回复" if part.get("state")!="done" else "已更新进度"
            elif kind.startswith("tool-") or kind=="dynamic-tool":
                # ACP titles sometimes contain a complete command. Emit a category only.
                hint=(str(part.get("toolName") or kind)).lower()
                label=next((name for keys,name in (
                    (("test","check","playwright"),"验证结果"),
                    (("patch","write","edit"),"修改文件"),
                    (("search","grep","find"),"检索资料"),
                    (("read","view","open"),"查看文件"),
                    (("task","subagent"),"派发任务"),
                    (("build","compile"),"构建项目")) if any(x in hint for x in keys)),"执行工具")
                state=part.get("state")
                label=label+(" · 出错" if state=="output-error" else " · 已返回" if state=="output-available" else " · 进行中")
            else: continue
            events[tid]={"key":str(msg[0])+":"+str(i)+":"+label,"label":label}
            break
    except (TypeError,AttributeError,ValueError): pass
c.close()
out = []
for r in rows:
    ms = 0
    try:
        ms = int(datetime.datetime.fromisoformat(str(r[4]).replace('Z','+00:00')).timestamp()*1000)
    except Exception:
        pass
    out.append({'id': r[0], 'title': str(r[1] or '')[:120], 'model': str(r[2] or ''), 'isGenerating': bool(r[3]), 'event':events.get(r[0]), 'updatedAt': str(r[4] or ''), 'updatedAtMs': ms})
print(json.dumps(out, ensure_ascii=False))
`;
      const raw = await this.runPython(['-IB', '-c', py, ALMA_DB, String(limit)], 5000, JSON.stringify(include));
      return redactDeep(JSON.parse(raw) as AlmaThreadMeta[], true);
    }, force, () => sqliteStamp(ALMA_DB));
  }

  async getAlmaSubagentSteps(limit = 16, force = false): Promise<AlmaSubagentStep[]> {
    if (!fs.existsSync(ALMA_DB)) return [];
    return this.cachedCall(`db:alma_steps:${limit}`, DB_RECHECK_MS, async () => {
      const py = `
import sqlite3, json, sys, urllib.parse, datetime
db = sys.argv[1]
lim = int(sys.argv[2])
uri = 'file:' + urllib.parse.quote(db) + '?mode=ro'
c = sqlite3.connect(uri, uri=True, timeout=0.6)
c.execute('PRAGMA query_only=ON')
rows = c.execute("""
SELECT s.id, s.thread_id, coalesce(t.title,''), coalesce(t.model,''),
       coalesce(s.tool_names,'[]'), '',
       coalesce(s.duration_ms,0), s.created_at
FROM agent_op_trace_steps s
LEFT JOIN chat_threads t ON t.id = s.thread_id
WHERE coalesce(t.is_incognito,0)=0 AND (s.tool_names LIKE '%subagent%' OR s.tool_names LIKE '%send_message%' OR s.tool_names LIKE '%hud_%')
ORDER BY s.created_at DESC
LIMIT ?
""", (lim,)).fetchall()
c.close()
out = []
for r in rows:
    ms = 0
    try:
        ms = int(datetime.datetime.fromisoformat(str(r[7]).replace('Z','+00:00')).timestamp()*1000)
    except Exception:
        pass
    try:
        tn = json.loads(r[4]) if isinstance(r[4], str) else []
    except Exception:
        tn = []
    out.append({
        'id': str(r[0]), 'threadId': str(r[1]), 'threadTitle': str(r[2])[:80],
        'model': str(r[3]), 'toolNames': tn if isinstance(tn, list) else [],
        'textPreview': str(r[5])[:220], 'durationMs': int(r[6] or 0), 'createdAtMs': ms
    })
print(json.dumps(out, ensure_ascii=False))
`;
      const raw = await this.runPython(['-IB', '-c', py, ALMA_DB, String(limit)], 5000);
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
    for (const proc of this.activeProcs) {
      try { proc.kill('SIGTERM'); } catch {}
    }
    this.activeProcs.clear();
    this.cache.clear();
    this.inflight.clear();
    this.errors.clear();
  }
}
