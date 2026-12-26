"""Enhanced read-only session & task adapter wrapping original HUDChat without modifying it.

Adds indexing & reading for alma, deepseek, gemini, and claude alongside original
codex, antigravity, and cursor sessions, plus full tasknotes/appearances forwarding.
Only visible messages, tool counts, and usage metadata leave this process.
"""
from __future__ import annotations

from pathlib import Path
import contextlib
import hashlib
import json
import os
import re
import sqlite3
import subprocess
import sys

import os
HUDCHAT_DIR=Path(__file__).resolve().parent/'vendor_hudchat'
sys.path.insert(0, str(HUDCHAT_DIR))

import read as orig_read  # type: ignore
import tasks as orig_tasks  # type: ignore
import usage as orig_usage  # type: ignore

_ORIG_INDEX = orig_read.index
_ORIG_DETAIL = orig_read.detail

HOME = Path.home()
SUP = HOME / "Library" / "Application Support"
ALMA_DB = SUP / "alma" / "chat_threads.db"
INGEST_DB = SUP / "app.agenthud.mac" / "ingestion.sqlite"
CONV_DB = SUP / "AgentHUDPrivate" / "conversations.sqlite"
EXTRA_SOURCES = ("alma", "deepseek", "gemini", "claude")

EMAIL_RE = re.compile(r"[\w.+-]+@[\w.-]+\.[a-zA-Z]{2,}")
EXCLUDED_COORD_RE = re.compile(r"(协调员|dot[-_\s]?coordinator|\bcoordinator\b)", re.IGNORECASE)
TASK_WS_RE = re.compile(r"^(~/documents/(?:alma|codex)/20\d\d-\d\d-\d\d/[a-z0-9_.-]+)(?:/|$)", re.IGNORECASE)
EMPTY_STUB_TITLE_RE = re.compile(r"^(?:Antigravity CLI|Gemini Chat|Codex|Claude Desktop|Cursor)\s*·\s*[0-9a-f_-]{6,}$", re.IGNORECASE)


def _norm_task_workspace(project: str) -> str | None:
    p = str(project or "").strip().replace(str(HOME), "~").rstrip("/")
    if not p:
        return None
    low = p.lower()
    if "workspaces/default" in low:
        return None
    m = TASK_WS_RE.match(low)
    if m:
        return m.group(1)
    return None


def _is_empty_stub_session(row: dict) -> bool:
    if not isinstance(row, dict):
        return True
    if int(row.get("total") or 0) > 0:
        return False
    title = str(row.get("title") or "").strip()
    if not title or EMPTY_STUB_TITLE_RE.match(title):
        return True
    return False


def _short_member_name(model: str, src: str) -> str:
    mm = str(model or "").strip()
    ss = str(src or "").lower()
    if not mm or mm.lower() == "unknown":
        return {"codex": "Codex", "antigravity": "Antigravity", "alma": "Alma", "deepseek": "DeepSeek", "gemini": "Gemini 桌面", "claude": "Claude 桌面", "cursor": "Cursor"}.get(ss, ss or "未知模型")
    if "orchestrator-neon" in mm.lower():
        return "Gemini Orchestrator (Neon)"
    if "gemini-4-neon" in mm.lower() or "gemini neon" in mm.lower():
        return "Gemini Neon"
    if "gemini-4-carbon" in mm.lower() or "gemini carbon" in mm.lower():
        return "Gemini Carbon"
    if "gemini-4-hydrogen" in mm.lower() or "hydrogen" in mm.lower():
        return "Gemini Hydrogen"
    if "helium" in mm.lower():
        return "Gemini Helium"
    return mm


def _build_auto_workspace_groups(allrows: dict[str, dict]) -> dict[str, dict]:
    # Strong links first. Never merge by activity time, similar titles or a general project folder.
    rows = {k:r for k,r in allrows.items() if isinstance(r,dict) and not r.get("archived")
            and not _is_excluded_coordinator(r) and not _is_empty_stub_session(r)}
    parent = {k:k for k in rows}
    def root(k):
        while parent[k] != k:
            parent[k] = parent[parent[k]]
            k = parent[k]
        return k
    # Named tasks take precedence even across a common parent or thread.
    labels={k:{str(r['taskId'])} if r.get('taskId') else set() for k,r in rows.items()}
    def join(a,b):
        if b not in parent:return
        x,y=root(a),root(b)
        if x==y or len(labels[x]|labels[y])>1:return
        parent[x]=y
        labels[y].update(labels[x])
    domains = {}
    # Do not turn two distinct tasks into a single room via an unlabelled hub.
    claims={}
    for k,r in rows.items():
        for ref in (r.get('parentId'),'alma:'+str(r.get('threadId') or '')):
            if ref in rows and r.get('taskId'):claims.setdefault(ref,set()).add(str(r['taskId']))
    for k,r in rows.items():
        if len(claims.get(r.get('parentId'),()))<2:join(k,r.get("parentId"))
        for field in ("taskId","threadId"):
            if r.get(field):
                key = (field,str(r[field]))
                if field=='threadId' and len(claims.get('alma:'+str(r[field]),()))>1:continue
                join(k, domains.setdefault(key,k))
                if field == "threadId":
                    join(k, "alma:"+str(r[field]))
    # Preserve pre-existing per-chat workspace keys. Do not combine two unrelated Alma roots.
    spaces = {}
    for k,r in rows.items():
        ws = _norm_task_workspace(r.get("project"))
        if ws:
            spaces.setdefault(ws,[]).append(k)
    for ids in spaces.values():
        hosts = {root(k) for k in ids if rows[k].get("source") == "alma"}
        tasks = {rows[k].get("taskId") for k in ids if rows[k].get("taskId")}
        if len(tasks)>1:
            continue
        if len(hosts)<=1:
            for k in ids[1:]:join(ids[0],k)
        elif '/chat-' in _norm_task_workspace(rows[ids[0]].get('project')):
            # Archived siblings sharing the same folder remain independently accessible.
            owners={root(k) for k in ids if rows[k]['source']=='alma' and not rows[k].get('_archivedHost')}
            if len(owners)==1:
                owner=next(iter(owners))
                for k in ids:
                    if root(k) not in hosts:join(k,owner)
    buckets = {}
    for k,r in rows.items():
        buckets.setdefault(root(k),[]).append(r)

    groups: dict[str, dict] = {}
    for members_rows in buckets.values():
        hosts = [r for r in members_rows if r.get("source") == "alma"]
        if len(members_rows) < 2 and not hosts and not members_rows[0].get('taskId'):
            continue
        primary = min(hosts or members_rows,key=lambda r:(bool(r.get("parentId")),r["id"]))
        ws = _norm_task_workspace(primary.get("project")) or ""
        if ws and len({root(k) for k in spaces.get(ws,[])}) > 1:
            owners={root(k) for k in spaces[ws] if rows[k]['source']=='alma' and not rows[k].get('_archivedHost')}
            if '/chat-' not in ws or owners!={root(primary['id'])}:ws=''
        explicit=next((str(x['taskId']) for x in members_rows if x.get('taskId')),None)
        stable = ('task:'+explicit) if explicit else ws or ('thread:'+primary['id'] if hosts else 'task:'+primary['id'])
        members_rows.sort(key=lambda r: (r.get("ts") or 0))
        gid_hex = hashlib.sha256(f"auto-ws:{stable}".encode("utf-8")).hexdigest()[:18]
        tid = f"task:{gid_hex}"
        alma_rows = [r for r in members_rows if r.get("source") == "alma"]
        best_title_row = (
            max(alma_rows, key=lambda r: (int(r.get("total") or 0),r.get("ts") or 0))
            if alma_rows
            else max(members_rows, key=lambda r: (int(r.get("total") or 0), r.get("ts") or 0))
        )
        title = _redact(str(best_title_row.get("title") or ws.split("/")[-1])).strip()[:64]
        usage_sum = {"input": 0, "output": 0, "read": 0, "write": 0, "reasoning": 0}
        total_tok = 0
        usd_sum = 0.0
        has_usd = False
        member_names: list[str] = []
        breakdown: list[dict] = []
        for r in members_rows:
            u = r.get("usage") or {}
            for k in usage_sum:
                usage_sum[k] += int(u.get(k, 0) or 0)
            tok = int(r.get("total") or 0)
            total_tok += tok
            if isinstance(r.get("usd"), (int, float)):
                usd_sum += float(r["usd"])
                has_usd = True
            nm = _short_member_name(r.get("model") or "", r.get("source") or "")
            if nm not in member_names and not EXCLUDED_COORD_RE.search(nm):
                member_names.append(nm)
            breakdown.append({
                "id": r["id"],
                "source": r.get("source") or "",
                "model": nm,
                "rawModel": r.get("model") or "",
                "title": _redact(str(r.get("title") or r["id"]))[:72],
                "total": tok,
                "ts": r.get("ts") or 0,
                "usage": {k: int(u.get(k, 0) or 0) for k in usage_sum},
                "isHost": r.get("source") == "alma", "parentId": r.get("parentId"), "acp": r.get("acp",False), "agentName":r.get("agentName",""),
            })

        breakdown.sort(key=lambda x: -(x["ts"] or 0))
        latest_ts = max(int(r.get("ts") or 0) for r in members_rows)
        sources = [r["id"] for r in sorted(members_rows, key=lambda x: -(x.get("ts") or 0))]
        groups[tid] = {
            "id": tid,
            "units": [gid_hex],
            "group": True,
            "autoGrouped": True,
            "workspace": ws,
            "title": title,
            "subjects": [r.get("title") or "" for r in members_rows[:12]],
            "members": member_names[:10],
            "sources": sources,
            "source": best_title_row.get("source") or "alma",
            "model": "",
            "usage": usage_sum,
            "total": total_tok,
            "usd": round(usd_sum, 4) if has_usd else None,
            "ts": latest_ts,
            "started": min(int(r.get("ts") or 0) for r in members_rows),
            "boardStamp": hashlib.sha256(str([(b["id"],b["ts"],b["total"]) for b in breakdown]).encode()).hexdigest()[:12],
            "count": len(members_rows),
            "replies": len(members_rows),
            "acks": 0,
            "unconfirmed": 0,
            "blocked": 0,
            "files": 0,
            "sessionBreakdown": breakdown,
            "_rows": members_rows,
        }
    return split_host_tasks(groups)

# Separate only a user's explicit new task within its own conversation.
# No matching by subject similarity, nearby timestamps or agent names.
_NEW_ROOM=re.compile(r'^(?:(?:好的?|嗯|那你)[，,。\s]*)?(?:新任务|独立任务|另一个任务|下一(?:个|项)任务|另外一件事|换个话题|另开一个任务|单独开一个任务)[：:，,。\s]+(.+)')
def split_host_tasks(groups):
    if not ALMA_DB.is_file():return groups
    roots={m['id']:v for v in groups.values() for m in v['_rows']
           if m['source']=='alma' and not m.get('parentId') and not m.get('taskId')}
    if not roots:return groups
    marks={};first={}
    try:
        with orig_read.db(ALMA_DB) as db:
            for tid,mid,ts,raw in db.execute("""SELECT thread_id,id,timestamp,message FROM chat_messages
                WHERE substr(message,1,180) LIKE '%"role":"user"%' AND thread_id IN
                (SELECT id FROM chat_threads WHERE coalesce(is_incognito,0)=0 AND NOT EXISTS
                (SELECT 1 FROM thread_trash WHERE thread_id=chat_threads.id)) ORDER BY timestamp,id"""):
                uid='alma:'+tid
                if uid not in roots:continue
                try:m=json.loads(raw)
                except (TypeError,ValueError):continue
                if not isinstance(m,dict) or m.get('role')!='user':continue
                stamp=orig_read.millis(ts)
                first.setdefault(uid,stamp)
                text=next((p.get('text') for p in (m.get('parts') or []) if isinstance(p,dict) and p.get('type')=='text' and p.get('text')),m.get('content') or '')
                hit=_NEW_ROOM.match(str(text).strip())
                if hit and stamp>first[uid]:
                    label=_redact(re.split(r'[。！？\n]',hit[1])[0].strip())[:64]
                    if label:marks.setdefault(uid,[]).append((stamp,str(mid),label))
    except (OSError,sqlite3.Error):return groups
    for uid,cuts in marks.items():
        group=roots[uid]
        if len([m for m in group['_rows'] if m['source']=='alma' and not m.get('parentId')])!=1:continue
        base=group['id'];bounds=[(first[uid],'',group['title'])]+cuts
        host=next(m for m in group['_rows'] if m['id']==uid)
        events=[]
        if host.get('_path'):
            try:
                with orig_read.db(INGEST_DB) as meter:
                    events=meter.execute('SELECT at_ms,input,output,cache_read,cache_write,reasoning FROM usage_meter_event WHERE contribution=?',(host['_path'],)).fetchall()
            except (OSError,sqlite3.Error):pass
        measured=bool(events) and all(isinstance(e[0],(float,int)) for e in events) and sum(sum(int(v or 0) for v in e[1:]) for e in events)==host.get('total')
        for i,(lo,mid,label) in enumerate(bounds):
            hi=bounds[i+1][0] if i+1<len(bounds) else None
            key='task:'+hashlib.sha256(('segment:'+uid+':'+mid).encode()).hexdigest()[:18] if i else base
            # Never attribute another source's messages by a time window. Other
            # sources remain attached to the original task unless explicitly linked.
            members=[m for m in group['_rows'] if not i or m['id']==uid]
            breakdown=[dict(m) for m in group['sessionBreakdown'] if not i or m['id']==uid]
            for m in breakdown:
                if m['id']==uid:
                    selected=[e for e in events if (not i or e[0]>=lo) and (hi is None or e[0]<hi)] if measured else []
                    usage={field:sum(int(e[j] or 0) for e in selected) for j,field in enumerate(('input','output','read','write','reasoning'),1)}
                    m.update(total=sum(usage.values()),usage=usage,ts=min(m['ts'],hi-1) if hi else m['ts'],title=label)
                    members=[dict(r,total=m['total'],usage=usage,title=label) if r['id']==uid else r for r in members]
            groups[key]=dict(group,id=key,units=[key[5:]],title=label,subjects=[label] if i else group['subjects'],
                sources=[m['id'] for m in breakdown],members=list(dict.fromkeys(m['model'] for m in breakdown)),
                sessionBreakdown=breakdown,_rows=members,_segment=(uid,lo if i else 0,hi),
                started=lo,ts=max([lo]+[m['ts'] for m in breakdown]),workspace='' if i else group['workspace'],
                total=sum(m['total'] for m in breakdown),usage={k:sum(m['usage'].get(k,0) for m in breakdown) for k in group['usage']},
                partial=True,usd=None,count=len(members),replies=len(members),
                boardStamp=hashlib.sha256(str((group['boardStamp'],lo,hi,usage)).encode()).hexdigest()[:12])
    return groups

def _list_workspace_files(norm_ws: str) -> list[dict]:
    # Resolve actual filesystem casing safely under HOME/Documents
    parts = [p for p in norm_ws.lstrip("~/").split("/") if p]
    cur = HOME
    for part in parts:
        if not cur.is_dir():
            return []
        target = next((c for c in cur.iterdir() if c.name.lower() == part.lower()), None)
        if target is None:
            return []
        cur = target
    out: list[dict] = []
    for sub in (cur, cur / "outputs"):
        if not sub.is_dir():
            continue
        for f in sorted(sub.iterdir()):
            if f.name.startswith(".") or not f.is_file():
                continue
            if f.suffix.lower() not in (".md", ".html", ".json", ".pdf", ".png", ".jpg", ".ts", ".js", ".py", ".txt"):
                continue
            out.append({"path": str(f), "label": ("交付 · " if sub.name == "outputs" else "工作区 · ") + f.name})
            if len(out) >= 16:
                return out
    return out


def _build_auto_group_detail(group: dict, allrows: dict[str, dict]) -> dict:
    member_rows: list[dict] = list(group.get("_rows") or [])
    # Prioritize host Alma sessions + highest-token/newest sub-sessions (cap 8 for fast response)
    alma_first = [r for r in member_rows if r.get("source") == "alma"]
    others = sorted(
        [r for r in member_rows if r.get("source") != "alma"],
        key=lambda r: (-(r.get("ts") or 0), -(int(r.get("total") or 0))),
    )
    selected = alma_first + others

    msgs: list[dict] = []
    files_seen: set[str] = set()
    for r in selected:
        try:
            det = enhanced_detail(r, allrows)
        except Exception:
            continue
        row_tok = int(r.get("total") or 0)
        row_model = _short_member_name(r.get("model") or "", r.get("source") or "")
        for m in (det.get("messages") or []):
            if group.get('_segment') and group['_segment'][0]==r['id']:
                _,lo,hi=group['_segment'];stamp=m.get('ts') or 0
                if stamp<lo or (hi is not None and stamp>=hi):continue
            body = str(m.get("body") or "").strip()
            if not body:
                continue
            if _is_excluded_coordinator(m):
                continue
            if body.startswith(("[Context:","[The ","<reminder>")) and "Message sent-at:" in body:
                body = re.split(r"\[Message sent-at:[^\]]+\]",body)[-1].strip()
                body = body.split("## Response Guidelines")[0].strip()
                if not body: continue
            m_copy = dict(m,body=body)
            m_copy["origin"] = r["id"]
            m_copy["sessionTitle"] = _redact(str(r.get("title") or ""))[:60]
            m_copy["sessionTokens"] = row_tok
            if not m_copy.get("model"):
                m_copy["model"] = row_model
            for fp in m_copy.get("files") or []:
                files_seen.add(str(fp))
            msgs.append(m_copy)

    msgs.sort(key=lambda m: (m.get("ts") or 0))


    ws_files = _list_workspace_files(group["workspace"]) if group.get("workspace") else []
    for wf in ws_files:
        files_seen.add(wf["path"])

    task_meta = {k: v for k, v in group.items() if not k.startswith("_")}
    task_meta["count"] = len(msgs) if msgs else len(member_rows)
    task_meta["replies"] = sum(1 for m in msgs if m.get("role") in ("assistant", "peer"))
    task_meta["files"] = len(files_seen)
    task_meta["eventTotal"] = len(msgs)
    # Keep the same index revision in the list and the expanded room.

    ctx = {
        "fields": [],
        "history": [
            {
                "name": b["model"],
                "ts": b["ts"],
                "status": "已汇总",
                "answered": True,
                "version": "",
                "event": b["id"],
                "tokens": b["total"],
            }
            for b in task_meta.get("sessionBreakdown") or []
        ],
        "materials": ws_files,
        "revision": task_meta["boardStamp"],
        "pending": [],
        "deduplicated": True,
    }
    return {
        "appearances": {},
        "task": task_meta,
        "messages": msgs,
        "context": ctx,
        "related": [],
        "hidden": 0,
        "calls": 0,
        "summary": {},
    }
SECRET_RE = re.compile(
    r"(?:-----BEGIN [\w ]*PRIVATE KEY-----[\s\S]*?-----END [\w ]*PRIVATE KEY-----|"
    r"(?:\bsk|ghp|gho|xoxb|xoxp|AIza)[-_][A-Za-z0-9_-]{10,}|"
    r"\b(?:Bearer|bearer)\s+[A-Za-z0-9._-]{16,})"
)


def _redact(text: str) -> str:
    if not text:
        return ""
    text = SECRET_RE.sub("[凭据已脱敏]", text)
    text = EMAIL_RE.sub("本地账号", text)
    return text


def _alma_titles() -> dict[str, str]:
    titles: dict[str, str] = {}
    if not ALMA_DB.is_file():
        return titles
    try:
        with orig_read.db(ALMA_DB) as c:
            for tid, title in c.execute("SELECT id, title FROM chat_threads"):
                if tid and title:
                    titles[str(tid)] = str(title)[:200]
    except (OSError, sqlite3.Error):
        pass
    return titles


def enhanced_index() -> dict[str, dict]:
    data = _ORIG_INDEX()
    alma_titles = _alma_titles()

    orig_tasks.filter_secondary = _strip_coordinator
    # Only the first session_meta record. No prompts, reasoning or tool payloads are exported.
    roots = [(HOME/".codex"/"sessions").resolve(),(HOME/".codex"/"archived_sessions").resolve()]
    for session in data.values():
        if session.get("source")!="codex" or not session.get("_path"):
            continue
        try:
            path = Path(session["_path"]).resolve()
            if not any(root in path.parents for root in roots) or not path.name.startswith("rollout-"):
                continue
            with path.open("rb") as stream:
                head=json.loads(stream.readline(262144))
            if head.get("type")!="session_meta": continue
            meta=head["payload"]
            if meta.get("id")!=session.get("id"): continue
            session["acp"]=meta.get("originator")=="@agentclientprotocol/codex-acp"
            pid=meta.get("parent_thread_id")
            if pid in data and pid!=session.get("id"):
                session["parentId"]=pid
                session["agentName"]=_redact(str(meta.get("agent_nickname") or meta.get("agent_path") or "").split("/")[-1])[:28]
        except (ValueError,OSError,TypeError,KeyError): pass

    # Merge alma / deepseek / gemini / claude from Agent HUD ingestion index
    try:
        with orig_read.db(INGEST_DB) as c:
            rows = c.execute(
                "SELECT s.source, s.session_id, s.canonical_path, i.head "
                "FROM session_mapping s JOIN ingestion_logs i ON s.canonical_path = i.path "
                "WHERE s.source IN ('alma', 'deepseek', 'gemini', 'claude')"
            ).fetchall()
        for src, uid, path, h in rows:
            if not h or uid in data:
                continue
            try:
                x = json.loads(h)
            except ValueError:
                continue
            if x.get("gone"):
                continue
            sid = uid.split(":", 1)[-1] if ":" in uid else uid
            raw_title = x.get("title") or ""
            if src == "alma" and sid in alma_titles:
                title = alma_titles[sid]
            else:
                title = raw_title or (f"{src.capitalize()} · {sid[:10]}")
            u = x.get("usage") or {}
            costs = x.get("costs") or {}
            price = (costs.get("priced") or [None])[0]
            total = sum(int(u.get(k, 0) or 0) for k in ("input", "output", "read", "write", "reasoning"))
            model = x.get("model") or ""
            if src == "deepseek" and (not model or model == "Unknown"):
                model = "deepseek-flash"
            elif src == "gemini" and (not model or model == "Unknown"):
                model = "Gemini Desktop"
            elif src == "claude" and (not model or model == "Unknown"):
                model = "Claude Desktop"
            data[uid] = dict(
                id=uid,
                source=src,
                title=_redact(str(title))[:200],
                model=str(model),
                project=str(x.get("cwd") or "").replace(str(HOME), "~"),
                ts=orig_read.millis(x.get("updated")),
                usage={
                    "input": int(u.get("input", 0) or 0),
                    "output": int(u.get("output", 0) or 0),
                    "read": int(u.get("read", 0) or 0),
                    "write": int(u.get("write", 0) or 0),
                    "reasoning": int(u.get("reasoning", 0) or 0),
                },
                total=total,
                usd=(price.get("pico") / 1e12) if price and price.get("pico") is not None else None,
                partial=bool(costs.get("unpriced_tokens")),
                archived=bool(x.get("archived")),
                _path=str(path or ""),
            )
            data[uid].update(parentId=x.get("parentId") or x.get("parentSessionId"),
                             taskId=x.get("taskId"),threadId=x.get("almaThreadId") or x.get("threadId"))
    except (OSError, sqlite3.Error):
        pass

    # A new Alma conversation can precede the Agent HUD ingestion index by several turns.
    if ALMA_DB.is_file():
        try:
            with orig_read.db(ALMA_DB) as c:
                records = c.execute("""SELECT t.id,t.title,t.model,t.updated_at,t.parent_thread_id,w.path,t.metadata
                  FROM chat_threads t LEFT JOIN workspaces w ON w.id=t.workspace_id
                  WHERE coalesce(t.is_incognito,0)=0 AND NOT EXISTS
                  (SELECT 1 FROM thread_trash d WHERE d.thread_id=t.id)""").fetchall()
            for tid,title,model,updated,pid,workspace,metadata in records:
                try:meta=json.loads(metadata or '{}')
                except (ValueError,TypeError):meta={}
                if not isinstance(meta,dict):meta={}
                uid = "alma:"+tid
                row = data.setdefault(uid,dict(id=uid,source="alma",usage={},total=0,usd=None,partial=True,archived=False))
                row.update(title=_redact(str(title or row.get("title") or "Alma 对话"))[:200],
                    model=model or row.get("model") or "",threadId=tid,
                    parentId="alma:"+pid if pid else None, _archivedHost=meta.get('gtdStatus')=='archived',
                    project=str(workspace or row.get("project") or "").replace(str(HOME),"~"),
                    ts=max(orig_read.millis(updated),row.get("ts") or 0))
        except (OSError,sqlite3.Error):
            pass

    if "records" in locals():
        visible = {"alma:"+r[0] for r in records}
        data = {k:v for k,v in data.items() if v.get("source")!="alma" or k in visible}
    # Overlay exchange collaboration markers for newly added sources too
    try:
        with orig_read.db(CONV_DB) as c:
            for sender, target in c.execute(
                "SELECT DISTINCT from_session, to_session FROM exchange WHERE length(words) > 0"
            ):
                for key, peer in ((sender, target), (target, sender)):
                    if key in data:
                        data[key]["collab"] = True
                        data[key].setdefault("_partners", set()).add(peer)
    except (OSError, sqlite3.Error):
        pass

    for row in data.values():
        if row.get("source") in EXTRA_SOURCES or row.get("_partners"):
            row["peers"] = sorted(
                {data[k]["model"] for k in row.get("_partners", ()) if k in data and data[k].get("model")}
            )
    return data


def _extract_alma_messages(uid: str, model: str) -> tuple[list[dict], int, dict[str, int]]:
    sid = uid.split(":", 1)[-1] if ":" in uid else uid
    out: list[dict] = []
    calls = 0
    summary: dict[str, int] = {}
    if not ALMA_DB.is_file():
        return out, calls, summary
    try:
        with orig_read.db(ALMA_DB) as c:
            rows = c.execute(
                "SELECT message, timestamp FROM chat_messages WHERE thread_id = ? ORDER BY timestamp ASC",
                (sid,),
            ).fetchall()
        for raw_msg, ts in rows:
            try:
                m = json.loads(raw_msg) if isinstance(raw_msg, str) else {}
            except ValueError:
                continue
            role = m.get("role")
            if role not in ("user", "assistant"):
                continue
            parts = m.get("parts") or []
            texts: list[str] = []
            msg_calls = 0
            msg_sum: dict[str, int] = {}
            if isinstance(parts, list):
                for p in parts:
                    if not isinstance(p, dict):
                        continue
                    ptype = p.get("type")
                    if ptype == "text" and p.get("text"):
                        texts.append(str(p["text"]))
                    elif ptype in ("tool-invocation", "tool_call", "dynamic-tool") or str(ptype or "").startswith("tool-"):
                        msg_calls += 1
                        tname = str(p.get("toolName") or p.get("name") or "工具")
                        msg_sum[tname] = msg_sum.get(tname, 0) + 1
            if not texts and isinstance(m.get("content"), str):
                texts.append(m["content"])
            body = _redact("\n".join(texts)).strip()
            if not body:
                calls += msg_calls
                for k, v in msg_sum.items():
                    summary[k] = summary.get(k, 0) + v
                continue
            if role == "user":
                body = orig_read.clean(body)
                if not body:
                    continue
            out.append(
                dict(
                    role=role,
                    body=body,
                    who="你" if role == "user" else "alma",
                    model="" if role == "user" else (m.get("model") or model or "Alma"),
                    ts=orig_read.millis(ts),
                    calls=msg_calls,
                    summary=msg_sum,
                    progress=False,
                    files=orig_read.files(body),
                    peer="",
                )
            )
    except (OSError, sqlite3.Error):
        pass
    return out, calls, summary


def _extract_dsh_messages(path_str: str, model: str) -> tuple[list[dict], int, dict[str, int]]:
    out: list[dict] = []
    calls = 0
    summary: dict[str, int] = {}
    if not path_str:
        return out, calls, summary
    p = Path(path_str)
    try:
        resolved = p.resolve()
        dsh_root = (HOME / ".dsh").resolve()
        if dsh_root not in resolved.parents or not resolved.is_file():
            return out, calls, summary
    except OSError:
        return out, calls, summary

    if resolved.name.endswith((".zstd", ".zst")):
        proc = subprocess.Popen(
            ["/opt/homebrew/bin/zstd", "-dc", str(resolved)],
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        raw_stream = proc.stdout
    else:
        proc = None
        raw_stream = resolved.open("rb")

    def iter_events():
        try:
            with raw_stream as f:  # type: ignore
                for line in f:
                    if len(line) > 50_000_000:
                        continue
                    try:
                        obj = json.loads(line)
                    except (ValueError, UnicodeError, RecursionError):
                        continue
                    if isinstance(obj, dict):
                        yield obj
        finally:
            if proc:
                proc.wait()

    turn_calls = 0
    turn_sum: dict[str, int] = {}
    for ev in iter_events():
        t = ev.get("type")
        ts = orig_read.millis(ev.get("time"))
        data = ev.get("data") or {}
        if t == "tool/call":
            turn_calls += 1
            name = str(data.get("name") or data.get("toolName") or "工具")
            turn_sum[name] = turn_sum.get(name, 0) + 1
            continue
        if t == "user/message":
            src_kind = (data.get("source") or {}).get("kind", "")
            if src_kind == "user-approval":
                continue
            txt = orig_read.text(data.get("content") or [])
            txt = _redact(orig_read.clean(txt))
            if not txt:
                continue
            out.append(
                dict(
                    role="user",
                    body=txt,
                    who="你",
                    model="",
                    ts=ts,
                    calls=0,
                    summary={},
                    progress=False,
                    files=orig_read.files(txt),
                    peer="",
                )
            )
        elif t == "assistant/message":
            msg = data.get("message") or {}
            txt = orig_read.text(msg.get("content") or [])
            txt = _redact(txt).strip()
            if not txt:
                calls += turn_calls
                for k, v in turn_sum.items():
                    summary[k] = summary.get(k, 0) + v
                turn_calls = 0
                turn_sum = {}
                continue
            out.append(
                dict(
                    role="assistant",
                    body=txt,
                    who="deepseek",
                    model=model or "DeepSeek V4.1 Flash",
                    ts=ts,
                    calls=turn_calls,
                    summary=turn_sum.copy(),
                    progress=False,
                    files=orig_read.files(txt),
                    peer="",
                )
            )
            turn_calls = 0
            turn_sum = {}
    calls += turn_calls
    for k, v in turn_sum.items():
        summary[k] = summary.get(k, 0) + v
    return out, calls, summary


def _extract_antigravity_fallback(path_str: str, uid: str, default_model: str) -> tuple[list[dict], int, dict[str, int]]:
    out: list[dict] = []
    calls = 0
    summary: dict[str, int] = {}
    if not path_str:
        return out, calls, summary
    p = Path(path_str)
    # Try sibling compact transcript.jsonl first when canonical_path is transcript_full.jsonl
    candidates = []
    if p.name == "transcript_full.jsonl":
        compact = p.with_name("transcript.jsonl")
        if compact.is_file():
            candidates.append(compact)
    candidates.append(p)
    target = next((c for c in candidates if c.is_file() and (HOME / ".gemini") in c.resolve().parents), None)
    if target is None:
        return out, calls, summary
    seen_bodies: set[str] = set()
    for x in orig_read.lines(target):
        typ = x.get("type")
        ts = orig_read.millis(x.get("created_at"))
        tcs = x.get("tool_calls") or []
        if tcs:
            calls += len(tcs)
            for tc in tcs:
                nm = (tc.get("name") if isinstance(tc, dict) else "") or "工具"
                tag = {
                    "read_file": "读取文件",
                    "edit_file": "修改文件",
                    "write_file": "写入文件",
                    "run_command": "本地命令",
                    "grep_search": "检索代码",
                }.get(nm, "工具")
                summary[tag] = summary.get(tag, 0) + 1
        if typ == "USER_INPUT" and x.get("source") == "USER_EXPLICIT":
            raw = str(x.get("content") or "")
            if "<USER_REQUEST>" in raw:
                raw = raw.split("<USER_REQUEST>")[-1].split("</USER_REQUEST>")[0]
            txt = _redact(raw).strip()
            if txt and not txt.startswith("[Agent HUD") and txt not in seen_bodies:
                seen_bodies.add(txt)
                out.append(
                    dict(
                        role="user",
                        body=txt,
                        who="",
                        model="",
                        ts=ts,
                        calls=0,
                        summary={},
                        progress=False,
                        files=orig_read.files(txt),
                        peer="",
                    )
                )
        elif typ == "PLANNER_RESPONSE" and x.get("status") == "DONE" and x.get("content"):
            txt = _redact(str(x.get("content") or "")).strip()
            if txt and txt not in seen_bodies:
                seen_bodies.add(txt)
                out.append(
                    dict(
                        role="assistant",
                        body=txt,
                        who="antigravity",
                        model=x.get("model") or default_model or "Antigravity",
                        ts=ts,
                        calls=0,
                        summary={},
                        progress=bool(tcs),
                        files=orig_read.files(txt),
                        peer="",
                    )
                )
    return out, calls, summary


def enhanced_detail(d: dict, allrows: dict[str, dict]) -> dict:
    src = d.get("source")
    if src not in EXTRA_SOURCES:
        res = _ORIG_DETAIL(d, allrows)
        if src == "antigravity" and isinstance(res, dict) and not res.get("messages"):
            out, calls, summary = _extract_antigravity_fallback(d.get("_path") or "", d.get("id") or "", d.get("model") or "")
            if out:
                res["messages"] = out
                if calls and not res.get("calls"):
                    res["calls"] = calls
                    res["summary"] = summary
        return res

    uid = d["id"]
    model = d.get("model") or ""
    if src == "alma":
        out, calls, summary = _extract_alma_messages(uid, model)
    elif src == "deepseek":
        out, calls, summary = _extract_dsh_messages(d.get("_path") or "", model)
    else:
        out, calls, summary = [], 0, {}

    # Overlay Agent HUD exchange messages for this session
    events = orig_read.exchanges(uid)
    for e in events:
        mine = e["from_session"] == uid
        other = e["to_session"] if mine else e["from_session"]
        sender = allrows.get(e["from_session"], {})
        target = allrows.get(e["to_session"], {})
        body = _redact((e.get("words") or "").strip())
        if not body:
            continue
        out.append(
            dict(
                role="assistant" if mine else "peer",
                body=body,
                who=e["from_source"] if not mine else src,
                model=sender.get("model") or e["from_source"],
                ts=orig_read.millis(e.get("sent_at_ms")),
                calls=0,
                summary={},
                progress=False,
                files=orig_read.files(body),
                peer=other,
                event=e["id"],
                reply=e.get("reply_to"),
                to=target.get("model") or e["to_source"],
                dispatch=e["from_source"] == "codex",
                linked=True,
            )
        )
    out.sort(key=lambda x: x.get("ts") or 0)
    return dict(messages=out, related=[], hidden=0, calls=calls, summary=summary)


def _is_excluded_coordinator(val: object) -> bool:
    if val is None:
        return False
    if isinstance(val, str):
        return bool(EXCLUDED_COORD_RE.search(val))
    if isinstance(val, dict):
        return any(
            EXCLUDED_COORD_RE.search(str(val.get(k) or ""))
            for k in ("name", "key", "model", "who", "to", "title", "source", "role")
        )
    return False


def _strip_coordinator(obj: object) -> object:
    if not isinstance(obj, dict):
        return obj
    if isinstance(obj.get("appearances"), dict):
        obj["appearances"] = {
            k: v for k, v in obj["appearances"].items()
            if not EXCLUDED_COORD_RE.search(str(k))
        }
    for list_key in ("seats", "members", "historyMembers", "messages", "rows"):
        if isinstance(obj.get(list_key), list):
            obj[list_key] = [x for x in obj[list_key] if not _is_excluded_coordinator(x)]
    if isinstance(obj.get("tasks"), list):
        cleaned_tasks = []
        for t in obj["tasks"]:
            if isinstance(t, dict):
                tc = dict(t)
                for lk in ("seats", "members", "historyMembers"):
                    if isinstance(tc.get(lk), list):
                        tc[lk] = [x for x in tc[lk] if not _is_excluded_coordinator(x)]
                cleaned_tasks.append(tc)
            else:
                cleaned_tasks.append(t)
        obj["tasks"] = cleaned_tasks
    if isinstance(obj.get("task"), dict):
        for lk in ("seats", "members", "historyMembers"):
            if isinstance(obj["task"].get(lk), list):
                obj["task"][lk] = [x for x in obj["task"][lk] if not _is_excluded_coordinator(x)]
    if isinstance(obj.get("context"), dict) and isinstance(obj["context"].get("history"), list):
        obj["context"]["history"] = [
            x for x in obj["context"]["history"] if not _is_excluded_coordinator(x)
        ]
    # Also redact retired coordinator mentions in read-only message bodies/titles so UI shows zero trace
    for mk in ("messages",):
        if isinstance(obj.get(mk), list):
            for m in obj[mk]:
                if isinstance(m, dict) and isinstance(m.get("body"), str):
                    m["body"] = re.sub(
                        r"dot-coordinator|协调员",
                        "已停用角色",
                        m["body"],
                        flags=re.IGNORECASE,
                    )
    return obj


def _merge_extra_appearances(result: dict) -> dict:
    apps = result.setdefault("appearances", {})
    looks_dir = HOME / "AI-Collab" / "模型外观"
    if looks_dir.is_dir():
        for jf in looks_dir.glob("*.json"):
            try:
                if jf.is_symlink() or EXCLUDED_COORD_RE.search(jf.name):
                    continue
                meta = json.loads(jf.read_text("utf-8"))
                names = [nm for nm in (meta.get("names") or []) if isinstance(nm, str)]
                if any(EXCLUDED_COORD_RE.search(nm) for nm in names):
                    continue
                icon_name = meta.get("icon") or ""
                icon_url = None
                if icon_name and "/" not in icon_name and icon_name.endswith(".png") and not EXCLUDED_COORD_RE.search(icon_name):
                    ip = looks_dir / icon_name
                    if ip.is_file() and not ip.is_symlink():
                        import base64
                        icon_url = "data:image/png;base64," + base64.b64encode(ip.read_bytes()).decode("ascii")
                entry = {
                    "light": meta.get("light", "#3057BF"),
                    "dark": meta.get("dark", "#98B5FF"),
                }
                if icon_url:
                    entry["icon"] = icon_url
                for nm in names:
                    if nm.strip():
                        apps.setdefault(nm.strip().lower(), entry)
            except Exception:
                continue
    return result


# Monkey-patch original read module so tasks.py reuses enhanced index/detail seamlessly
orig_read.index = enhanced_index
orig_read.detail = enhanced_detail


def _handle(key: str) -> dict:
    a = enhanced_index()
    auto_groups = _build_auto_workspace_groups(a)
    session_to_auto: dict[str, str] = {}
    for tid, grp in auto_groups.items():
        for sid in grp.get("sources") or []:
            session_to_auto[sid] = tid

    if key == "task:list":
        import room_index
        res = room_index.directory(orig_tasks,a)
        if not isinstance(res, dict):
            res = {"tasks": [], "appearances": {}}
        base_tasks = [t for t in (res.get("tasks") or []) if isinstance(t, dict)]
        # A partial overlap must not hide the rest of a task.
        existing_ids = {t.get("id") for t in base_tasks}
        merged_auto = []
        for tid, grp in auto_groups.items():
            if tid in existing_ids:
                continue
            g_srcs = set(grp.get("sources") or [])
            dup = False
            for bt in base_tasks:
                b_srcs = set(bt.get("sources") or [])
                if g_srcs and g_srcs <= b_srcs:
                    # Enrich matching manual group with aggregated token summary
                    if g_srcs != b_srcs:
                        dup = True
                        break
                    bt.setdefault("total", grp.get("total", 0))
                    bt.setdefault("usage", grp.get("usage", {}))
                    bt.setdefault("sessionBreakdown", grp.get("sessionBreakdown", []))
                    bt.setdefault("workspace", grp.get("workspace"))
                    dup = True
                    break
            if not dup:
                merged_auto.append({k: v for k, v in grp.items() if not k.startswith("_")})
        all_tasks = merged_auto + base_tasks
        all_tasks.sort(key=lambda t: -(int(t.get("ts") or 0)))
        res["tasks"] = all_tasks
        res = _merge_extra_appearances(res)
        return _strip_coordinator(res)  # type: ignore

    if key.startswith("task:"):
        if key in auto_groups:
            res = _build_auto_group_detail(auto_groups[key], a)
            res = _merge_extra_appearances(res)
            return _strip_coordinator(res)  # type: ignore
        res = orig_tasks.handle(key, a)
        if isinstance(res,dict) and (Path.home()/"AI-Collab/群聊"/key[5:]/".任务.json").is_file():
            return _merge_extra_appearances(res)
        if isinstance(res, dict):
            res = _merge_extra_appearances(res)
            res = _strip_coordinator(res)  # type: ignore
        return res

    if key == "list":
        rows_out = []
        for x in sorted(a.values(), key=lambda x: -(x.get("ts") or 0)):
            if _is_excluded_coordinator(x) or _is_empty_stub_session(x):
                continue
            clean_row = {k: v for k, v in x.items() if not k.startswith("_")}
            if x["id"] in session_to_auto:
                clean_row["autoTaskId"] = session_to_auto[x["id"]]
            rows_out.append(clean_row)
        result = {"rows": rows_out}
        try:
            with orig_read.db(INGEST_DB) as c:
                result["periods"] = orig_usage.periods(c)
        except (OSError, sqlite3.Error):
            pass
        return _strip_coordinator(result)  # type: ignore
    if key not in a:
        return {"error": "会话已变动，请刷新列表。"}
    result = enhanced_detail(a[key], a)
    try:
        with orig_read.db(INGEST_DB) as c:
            result["trend"] = orig_usage.detail(c, a[key])
    except (OSError, sqlite3.Error):
        pass
    return _strip_coordinator(result)  # type: ignore


def handle(key):
    result=_handle(key)
    if re.fullmatch('task:[0-9a-f]{18}',key) and 'messages' in result:
        notes=HOME/'.config/alma/workbench-notes'/key
        if notes.is_file() and not notes.is_symlink():
            for line in notes.read_text().splitlines():
                try:result['messages'].append(dict(who='本机批注',body=json.loads(line)))
                except ValueError:continue
    return result

def main() -> None:
    if len(sys.argv) < 2:
        print(json.dumps({"error": "missing op"}, ensure_ascii=False))
        return
    op = sys.argv[1]
    if op == "--tasknote":
        tasknotes_py = HUDCHAT_DIR / "tasknotes.py"
        proc = subprocess.run(
            ["/usr/bin/python3", "-IB", str(tasknotes_py)],
            input=sys.stdin.buffer.read(),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            timeout=15,
        )
        sys.stdout.buffer.write(proc.stdout or b'{"error":"tasknote failed"}')
        return
    try:
        print(json.dumps(handle(op), ensure_ascii=False))
    except Exception as exc:
        print(json.dumps({"error": "无法读取这份本机记录，请稍后刷新。", "code": type(exc).__name__}, ensure_ascii=False))


if __name__ == "__main__":
    main()
