"""Isolated fixture. Does not open an existing database or call a model."""
import json,os,sqlite3,subprocess,tempfile,shutil
from pathlib import Path
def test(plugin):
    with tempfile.TemporaryDirectory() as raw:
        home=Path(raw).resolve()
        root=home/'.config/alma/plugins/hud-suite'
        shutil.copytree(plugin,root)
        db=home/'Library/Application Support/alma/chat_threads.db'
        db.parent.mkdir(parents=True)
        with sqlite3.connect(db) as c:
            c.executescript('''
              create table chat_threads(id,title,model,updated_at,parent_thread_id,workspace_id,metadata,is_incognito);
              create table thread_trash(thread_id);
              create table workspaces(id,path);
              create table chat_messages(thread_id,message,timestamp,metadata);
              insert into workspaces values('w','sample');
              insert into thread_trash values('trash');''')
            for tid in ['first','next','secret','trash']:
                c.execute('insert into chat_threads values(?,?,?,?,?,?,?,?)',(tid,tid,'fixture',1700000000,'first' if tid=='next' else None,'w','{}',int(tid=='secret')))
                for role in ['assistant','user','system']:
                    c.execute('insert into chat_messages values(?,?,?,?)',(tid,json.dumps({'role':role,'parts':[{'type':'text','text':role+'-'+tid}]}),1700000000,json.dumps({'usage':{'totalTokens':12}}) if role=='assistant' else None))
        c.close()
        def get(key,body=None):
            return json.loads(subprocess.check_output(['/usr/bin/python3','-IB',root/'bridge/hudchat_full.py',key],input=json.dumps(body).encode(),env={'HOME':str(home),'PATH':'/usr/bin:/bin'},cwd=home))
        def check(ok,name):
            if not ok:raise RuntimeError(name)
        check({x['id'] for x in get('list')['rows']}=={'alma:first','alma:next'},'visible')
        check('error' in get('alma:secret') and 'error' in get('alma:trash'),'hidden')
        check({x['body'] for x in get('alma:first')['messages']}=={'user-first','assistant-first'},'content')
        key=get('task:list')['tasks'][0]['id']
        group=json.dumps(get(key))
        check('user-first' in group and 'assistant-next' in group and 'system-first' not in group,'group')
        check(get('--tasknote',{'task':key,'text':'note-test'})['ok'] and 'note-test' in json.dumps(get(key)),'note')
        totals=json.loads(subprocess.check_output(['/usr/bin/python3','-IB',root/'bridge/vendor_hudchat/usage.py','1699999999','1700000001','60','0'],env={'HOME':str(home)}))
        check(totals['buckets'][0]['selectedTokens']==24,'usage privacy')
        print('PASS synthetic messages, grouping, private/trash exclusion, notes')
if __name__=='__main__':test(Path(__file__).resolve().parents[1]/'hud-suite')
