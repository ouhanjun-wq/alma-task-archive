"""Local Computer Use hand-off. Only a trusted local operator supplies scoped observations.
No UI, model or network calls. No claims based on action return codes.
"""
import hashlib, json, os, re, sys, time
from pathlib import Path

def need(ok):
    if not ok:
        raise ValueError("unverified")

def digest(text):
    return hashlib.sha256(text.encode()).hexdigest()

def ident(x):
    need(isinstance(x, str) and re.fullmatch(r'[A-Za-z0-9_.:-]{1,120}',x))
    return x

def run(t, op, data):
    task, token, seat = (data[k] for k in ('taskId','token','seat'))
    need(re.fullmatch('task:[a-f0-9]{18}', task) and re.fullmatch('desktop:[a-f0-9]{16}', token))
    need(seat in ('sonnet','neon'))
    source=data.get('source')
    if source is not None: need(re.fullmatch('[A-Za-z0-9_.-]{6,96}',source))
    def read():
        r=t.read(task,token)
        need(r['task']==task and r['token']==token and r['seat']==seat and not r.get('historical'))
        need(r['rev']==data['revision'] and data['prompt']==r['question'] and r['question'].strip())
        if r.get('source'): need(r['source']==source)
        return r
    def status(r):
        return dict(status=r['status'], sent=r['status'] in ('sent','complete') and bool(r.get('qid')),
                    complete=r['status']=='complete' and bool(r.get('aid')), retry=False)
    def save(v):
        t.B.atomic(state,json.dumps(v,ensure_ascii=False))
    with t.lock(task):
        r=read()
        state=t.path(task,token).with_suffix('.review')
        need(not state.is_symlink())
        v=json.loads(state.read_text()) if state.exists() else {}
        if v: need(v['source']==source and v['token']==token)
        if op in ('inspect_window','poll_reply','send','complete'):
            out=status(r)
            if not v:
                return dict(out,ok=False,phase='unbound',next='仅复核原单。未确认是否操作过时禁止重试。')
            if op=='poll_reply' and out['complete'] and v.get('reply')==digest(r['answer']):
                return dict(out,ok=True,phase='verified',answer=r['answer'])
            if op=='complete' and out['complete'] and v.get('reply')==digest(r['answer']) and data.get('answer')==r['answer']:
                return dict(out,ok=True,phase='verified')
            return dict(out,ok=op=='inspect_window',phase=v['phase'],next='由获准操作者按原单运行 relay_review.py，未知时只核对消息区，不再点击。')
        need(source and op in ('begin','written','entered','reply'))
        x=data['observation']
        # This projection comes from the local reviewer, never a tool flag or a whole window dump.
        need(x['model']==t.LABELS[seat] and x['bundle']=={'sonnet':'com.anthropic.claudefordesktop','neon':'com.google.GeminiMacOS'}[seat])
        need(all(type(x[k]) is int and x[k]>0 for k in ('pid','window')))
        binding=digest(json.dumps([task,token,seat,source,x['pid'],x['window'],ident(x['conversation']),x['model']]))
        snap=ident(x['snapshot'])
        need(x['region']=='transcript' and x['coverage']=='full-turn' and x['attachments']==[] and x['composerCount']==1)
        need(x['activity']=='background' and t.guard(seat)=='background')
        rows=x['messages']
        need(type(rows) is list and len(rows)<=2 and x['first']==x['previousCount']+1 and type(x['previousCount']) is int and x['previousCount']>=0)
        need(x['count']==x['previousCount']+len(rows))
        if op=='begin':
            for other in state.parent.glob('*.json'):
                if other.stem != token[8:]:
                    need(t.read(task,'desktop:'+other.stem).get('source')!=source)
            for pending in state.parent.glob('*.review'):
                if pending!=state:
                    need(not pending.is_symlink() and json.loads(pending.read_text()).get('source')!=source)
            need(not v and r['status']=='reserved' and not rows and x['draft']=='' and x['generation']=='idle')
            need(x['sendButtons']==[] and x['authorization']==r['rev'] and t.B.verified(task))
            v=dict(source=source,token=token,binding=binding,start=x['first'],snap=snap,phase='writing',at=time.time())
            save(v)
            return dict(ok=True,step='set_value_once',sent=False)
        need(v and v['binding']==binding and x['first']==v['start'] and snap!=v['snap'])
        if op=='written':
            need(r['status']=='reserved' and v['phase']=='writing' and 0<=time.time()-v['at']<90)
            need(not rows and x['draft']==r['question'] and x['generation']=='idle' and t.B.verified(task))
            btn,=x['sendButtons']
            need(btn['snapshot']==snap and btn['action']=='AXPress' and btn['role']=='send' and btn['state']=='enabled')
            ref=ident(btn['ref'])
            # Consume the only submission opportunity before returning, even on timeout or crash.
            v.update(phase='unknown',snap=snap)
            save(v)
            return dict(ok=True,step='review_current_button_once',ref=ref,snapshot=snap,sent=False,retry=False)
        need(v['phase'] in ('unknown','entered','reply') and x['draft']=='' and rows)
        q=rows[0]
        need(q['role']=='user' and q['index']==v['start'] and q['text']==r['question'] and q['length']==len(q['text']))
        mid=ident(q['id'])
        need(v.get('mid',mid)==mid)
        if op=='entered':
            need(r['status'] in ('reserved','sent','complete'))
            if r['status']=='complete': return dict(status(r),ok=bool(r.get('aid')))
            v.update(phase='entered',mid=mid)
            save(v)
        else:
            need(v['phase'] in ('entered','reply') and r['status'] in ('sent','complete') and r.get('qid'))
            need(len(rows)==2 and x['generation']=='finished')
            a=rows[1]; text=a['text']
            need(a['index']==v['start']+1 and a['role']=='assistant' and ident(a['id'])!=mid and a['replyTo']==mid)
            need(a['length']==len(text) and text.strip()==text and text and t.B.clean(text)==text)
            need(a['copySha256']==digest(text) and a['end']=='complete' and not text.endswith(('…','...','[truncated]')))
            if '完毕' in r['question']: need(text.splitlines()[-1].strip()=='完毕')
            need(v.get('reply',digest(text))==digest(text) and v.get('rid',a['id'])==a['id'])
            v.update(phase='reply',reply=digest(text),rid=a['id'])
            save(v)
    # The ledger itself locks, verifies the original seal and rejects duplicate transitions.
    if op=='entered' and r['status']=='reserved': t.sent(task,token,source)
    if op=='reply' and r['status']=='sent': t.finish(task,token,source,seat,text,True)
    with t.lock(task):
        r=read()
        need(r.get('qid') and (op=='entered' or r.get('aid') and r['answer']==text))
        need(t.B.verified(task))
        return dict(status(r),ok=True)

def main():
    os.umask(0o077)
    op=sys.argv[1]
    need(sys.argv[2:]==([] if op in ('inspect_window','poll_reply','send','complete') else ['--reviewed']))
    adapter=Path(os.environ['ALMA_REVIEWED_RELAY']).resolve(strict=True)
    need(adapter.name=='desktop_turn.py')
    sys.path.insert(0,str(adapter.parent))
    import desktop_turn
    data=json.load(sys.stdin)
    print(json.dumps(run(desktop_turn,op,data),ensure_ascii=False))
if __name__=='__main__':
    try: main()
    except Exception:
        print(json.dumps(dict(ok=False,phase='unknown',retry=False)))
        sys.exit(1)
