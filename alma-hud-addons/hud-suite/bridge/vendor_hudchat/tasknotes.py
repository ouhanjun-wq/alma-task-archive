import json,os,re,sys
from pathlib import Path
data=json.load(sys.stdin)
key=data.get('task','')
body=str(data.get('text') or data.get('note') or '').strip()
if re.fullmatch('task:[0-9a-f]{18}',key) and 0<len(body)<=8192:
    root=Path.home()/'.config/alma/workbench-notes'
    root.mkdir(parents=True,exist_ok=True,mode=0o700)
    with os.fdopen(os.open(root/key,os.O_APPEND|os.O_CREAT|os.O_WRONLY|os.O_NOFOLLOW,0o600),'a') as f:
        print(json.dumps(body,ensure_ascii=False),file=f)
    print('{"ok":true}')
else:print('{"ok":false}')
