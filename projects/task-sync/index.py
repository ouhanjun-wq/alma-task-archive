import json,re,sqlite3,urllib.request,sys,time,os
from pathlib import Path
os.umask(0o077)
root=Path(__file__).parent
http=urllib.request.build_opener(urllib.request.ProxyHandler({}))
def get(path):
    with http.open('http://127.0.0.1:23001/api/threads'+path,timeout=4) as r:
        return json.load(r)
def category(title):
    for pattern,name in [
        ('同步.*(github|硬盘)|github.*(drive|硬盘)','任务同步'),
        ('计算器','Mac 工具'),('alma|阿拉玛|hud|五方会谈|审核通道|军团','Alma 与 HUD'),
        ('be20[0-9]|bsas[0-9]+|线代|理论力学|数字电路|家教|生物|雅思|申请|旅行',None),
        ('macos|mac |桌面设置','Mac 工具')]:
        match=re.search(pattern,title,re.I)
        if match:return name or match.group().upper()
    return '待分类'
def run():
    threads=get('')
    db=sqlite3.connect(root/'index.sqlite')
    with db:
        db.execute('create table if not exists tasks(id text primary key,category text,title text,workspace text,updated text,state text,lastmsg text)')
        db.execute('create table if not exists versions(thread text,msg text primary key,observed integer,github text,drive text)')
        db.execute('create table if not exists checks(id integer primary key,ts integer)')
        initial=not db.execute('select 1 from checks').fetchone()
        for t in threads:
            if t.get('isIncognito') is not False:continue
            tid=t['id']
            if not re.fullmatch('[a-zA-Z0-9_-]+',tid):continue
            title=t.get('title') or ''
            mid=((t.get('metadata') or {}).get('activePath') or [''])[-1]
            old=db.execute('select state,lastmsg from tasks where id=?',(tid,)).fetchone()
            state='生成中' if t.get('isGenerating') else '待核验'
            if t.get('isGenerating') is False and mid:
                if old and old[1]==mid and old[0] in ('正常结束','未正常结束'):state=old[0]
                else:
                    path='/'+tid+'/messages?page=1&limit=1&offset='
                    try:
                        total=get(path+'0')['total']
                        m=get(path+str(total-1))['messages'][0]
                        if m['id']==mid and m['message']['role']=='assistant':
                            reason=(m.get('metadata') or {}).get('turnEndReason')
                            if reason=='stop' and any(p.get('type')=='text' and p.get('text','').strip() for p in m['message']['parts']):
                                state='正常结束'
                                status='历史待确认' if initial else '待确认'
                                db.execute('insert or ignore into versions values(?,?,?,?,?)',(tid,mid,int(time.time()),status,status))
                            elif reason:state='未正常结束'
                    except (KeyError,IndexError,OSError,ValueError):pass
            row=(tid,category(title),title,t.get('workspaceId'),t.get('updatedAt'),state,mid)
            if db.execute('select * from tasks where id=?',(tid,)).fetchone()!=row:
                db.execute('insert or replace into tasks values(?,?,?,?,?,?,?)',row)
        db.execute('insert or replace into checks values(1,?)',(int(time.time()),))
if __name__=='__main__':
    try:run()
    except (OSError,ValueError):sys.exit(1)
