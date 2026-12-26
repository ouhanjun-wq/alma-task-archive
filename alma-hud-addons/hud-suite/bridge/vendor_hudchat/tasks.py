"""Project grouping, independent of external session trackers."""
import hashlib
def groups(rows):
    out={}
    for sid,r in rows.items():
        if r.get('source')!='alma':continue
        group=r.get('project') or r.get('parentId') or sid
        key='task:'+hashlib.sha256(group.encode()).hexdigest()[:18]
        item=out.setdefault(key,dict(id=key,title=r.get('project') or r.get('title') or '本地会话',sources=[],ts=0,total=0))
        item['sources'].append(sid)
        item['ts']=max(item['ts'],int(r.get('ts',0)))
        item['total']+=int(r.get('total') or 0)
    return {k:v for k,v in out.items() if len(v['sources'])>1}
def handle(key,rows):
    import read
    t=groups(rows).get(key)
    if not t:return {'error':'请在 Alma 工作区管理分组'}
    msgs=[]
    for sid in t['sources']:
        for m in read.detail(rows[sid],rows).get('messages',[]):
            msgs.append(dict(m,sessionId=sid))
    return dict(task=t,messages=sorted(msgs,key=lambda m:m.get('ts',0)),related=[],context={},summary={},calls=0)
