"""Build usage buckets from the isolated Alma profile without loading message bodies."""
import datetime,json,sys
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parent))
import read
def periods(c):
    return []
def detail(c,row):
    return []
def local(start,end,step,exclude):
    start,end=(read.millis(x) for x in (start,end))
    step=max(1,int(step))*60000
    models={};buckets={}
    file=Path.home()/'Library/Application Support/alma/chat_threads.db'
    if file.is_file():
        with read.db(file) as db:
            for ts,model,data in db.execute("""SELECT m.timestamp,t.model,json_extract(m.metadata,'$.usage')
                FROM chat_messages m JOIN chat_threads t ON t.id=m.thread_id
                WHERE coalesce(t.is_incognito,0)=0 AND json_valid(m.metadata)
                AND NOT EXISTS (SELECT 1 FROM thread_trash d WHERE d.thread_id=t.id)"""):
                tm=read.millis(ts)
                if not start<=tm<end or not data:continue
                try:u=json.loads(data)
                except (ValueError,TypeError):continue
                if not isinstance(u,dict):continue
                def val(k):
                    v=u.get(k)
                    return max(0,int(v)) if isinstance(v,(int,float)) and v<1e15 else 0
                count=val('totalTokens') or val('inputTokens')+val('outputTokens')
                if exclude:count=max(0,count-val('cachedInputTokens'))
                if not count:continue
                model=model or 'Alma'
                key='alma/'+model
                t=start+((tm-start)//step)*step
                b=buckets.setdefault(t,dict(timestamp=datetime.datetime.fromtimestamp(t/1000,datetime.timezone.utc).isoformat(),models={},selectedTokens=0))
                b['selectedTokens']+=count
                b['models'][key]=b['models'].get(key,0)+count
                models.setdefault(key,dict(id=key,name=model,provider='alma',selectedTokens=0))['selectedTokens']+=count
    return dict(providers=[dict(id='alma')],models=list(models.values()),buckets=[buckets[t] for t in sorted(buckets)])
if __name__=='__main__' and len(sys.argv)==5:
    print(json.dumps(local(*sys.argv[1:4],sys.argv[4]=='1')))
