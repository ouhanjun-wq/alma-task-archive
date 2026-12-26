"""Fixed read methods, one request per JSON line. No executable input."""
import json, sys, select, pathlib, sqlite3, os
cache={}
def ledger_for(path):
    try:
        st=path.stat()
        key=(st.st_ino,st.st_size,st.st_mtime_ns)
        if path.is_symlink() or not path.is_file() or st.st_size>=64000000:return {}
        if cache.get("key")!=key:
            data=json.loads(path.read_text(encoding='utf8'))
            keys=("id","fingerprint","sentAtMs","replyTo","from","to","repliedBy","state","chain","count","asked","answered","pickUp","waitsForUser","reason")
            index={x["id"]:{k:x[k] for k in keys if k in x} for x in data.get("messages",[]) if isinstance(x,dict) and isinstance(x.get("id"),str)}
            cache.update(key=key,index=index)
        return cache["index"]
    except (OSError,ValueError,AttributeError,TypeError):
        return {}

def batches(ids):
    ids=list(ids)
    for i in range(0,len(ids),400):
        chunk=ids[i:i+400]
        yield ','.join('?'*len(chunk)),chunk

def history(args, data):
    # Only the already filtered progress metadata, never a transcript.
    base=pathlib.Path.home()/"Library"/"Application Support"/"alma"/"hud-progress"
    base.mkdir(mode=0o700,parents=True,exist_ok=True)
    c=sqlite3.connect(base/"steps.sqlite",timeout=2)
    try:
        with c:
            c.execute("CREATE TABLE IF NOT EXISTS steps(id TEXT PRIMARY KEY, item TEXT NOT NULL)")
            if data:
                c.executemany("INSERT OR IGNORE INTO steps VALUES (?,?)",[(x['id'],json.dumps(x,ensure_ascii=False)) for x in data])
                return True
            rows=c.execute("SELECT rowid,item FROM steps WHERE rowid<? ORDER BY rowid DESC LIMIT 81",(int(args[0]) or 9223372036854775807,)).fetchall()
            return dict(items=[json.loads(x[1]) for x in rows[:80]],next=rows[79][0] if len(rows)>80 else None)
    finally:c.close()

def exchanges(args, data):
    import sqlite3, json, sys, urllib.parse
    db, lim, since, after, after_event, at, before_id = args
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
    ledger=ledger_for(pathlib.Path(db).parent/'messaging/messages.json')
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
    # One batch per ancestry level. Verify the reverse endpoints on every hop.
    pending={r[7] for r in rows.values() if r[7]}-parents.keys()
    for _ in range(63):
        if not pending:break
        more=set()
        for q,chunk in batches(pending):
            for row in c.execute(f"SELECT id,from_session,to_session,reply_to,substr(words,1,100) FROM exchange WHERE id IN ({q})",chunk):
                parents[row[0]]=row[1:]
                if row[3]:more.add(row[3])
        pending=more-parents.keys()
    replies={}
    for q,chunk in batches({r[8] or token(meta(r).get('repliedBy')) for r in rows.values()}-{None}):
        for row in c.execute(f"SELECT id,reply_to,from_session,to_session,from_source,to_source FROM exchange WHERE id IN ({q})",chunk):
            replies[row[0]]=row[1:]
    def thread_label(mid):
        seen=set()
        for _ in range(64):
            if mid in seen or mid not in parents:return None
            seen.add(mid)
            src,dst,ref,text=parents[mid]
            if not ref:
                match=re.match(r'^\[群聊 (task:[a-f0-9]{18})\](?:\s|$)',text or '')
                return match[1] if match else None
            if ref not in parents:return None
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
        verified=bool(reply and replies.get(reply)==(r[0],r[5],r[2],r[4],r[1]))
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
    return {
        'rows': out, 'recentIds': recent_ids, 'arrivalIds': arrival_ids, 'changedIds': changed_ids,
        'rowId': str(row_id) if row_id is not None else None,
        'eventRowId': str(event_row_id) if event_row_id is not None else None,
    }

def links(args, data):
    import sqlite3, json, sys, urllib.parse
    uri='file:'+urllib.parse.quote(args[0])+'?mode=ro'
    c=sqlite3.connect(uri,uri=True,timeout=.6)
    c.execute('PRAGMA query_only=ON')
    rows=[]
    for parent,child in data:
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
    return rows

def turns(args, data):
    import sqlite3, json, sys, urllib.parse, datetime
    db = args[0]
    lim = int(args[1])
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
    extra=set(data)-set(r[0] for r in rows)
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
    return out

def steps(args, data):
    import sqlite3, json, sys, urllib.parse, datetime
    db = args[0]
    lim = int(args[1])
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
    return out

methods={f.__name__:f for f in (exchanges,links,turns,steps,history)}
if __name__=="__main__":
    os.umask(0o077)
    # Drain complete frames before selecting again, including pipelined requests.
    buf=bytearray()
    while select.select([0],[],[],120)[0]:
        data=os.read(0,65536)
        if not data:break
        buf.extend(data)
        while b'\n' in buf:
            line,_,buf=buf.partition(b'\n')
            req=json.loads(line)
            reply=dict(jsonrpc="2.0",id=req["id"])
            try:reply["result"]=methods[req["method"]](*req["params"])
            except Exception as exc:reply["error"]=dict(code=-32000,message=type(exc).__name__)
            print(json.dumps(reply,ensure_ascii=False,separators=(',',':')),flush=True)
