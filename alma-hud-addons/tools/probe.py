"""Start only the disposable loopback host. Never send a conversation turn."""
import json,http.client,os,shutil,socket,tempfile,time,subprocess,sys
from pathlib import Path as P
def check(condition,msg):
    if not condition:raise RuntimeError(msg)
def probe(folder):
    src=folder/'alma'
    with tempfile.TemporaryDirectory(prefix='hud-probe-') as td:
        home=P(td).resolve()
        plugin=home/'.config/alma/plugins/hud-suite'
        shutil.copytree(folder/'hud-suite',plugin)
        data=home/'Library/Application Support/alma'
        data.mkdir(parents=True)
        env=dict(HOME=str(home),PATH=os.environ['PATH'],TMPDIR=str(home),ALMA_DATA_DIR=str(data),ALMA_NATIVE_BUNDLE='1',ALMA_APP_PATH=str(src),ALMA_STDIN_WATCHDOG='1',ALMA_TOOL_APPROVAL='deny',ALMA_STUDIO_ROOT=str(src))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1',0))
            port=sock.getsockname()[1]
        env['ALMA_PORT']=str(port)
        profile='(version 1)(allow default)(deny network*)(allow network-bind network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))(deny file-write*)(allow file-write* (literal "/dev/null")(subpath '+json.dumps(str(home),ensure_ascii=False)+'))(deny process-exec (literal "/usr/bin/open")(literal "/usr/bin/osascript")(literal "/usr/sbin/screencapture")(subpath "/Applications"))'
        with (home/'host.log').open('w') as log:
            p=subprocess.Popen(['/usr/bin/sandbox-exec','-p',profile,shutil.which('node'),'bin/server.mjs','serve','--port',str(port)],cwd=src,env=env,stdin=subprocess.PIPE,stdout=log,stderr=log)
            try:
                runtime=home/'.config/alma/plugin-runtime/hud-suite.json'
                for _ in range(200):
                    if p.poll()!=None or runtime.exists():break
                    time.sleep(.15)
                if not runtime.exists():
                    lines=(home/'host.log').read_text(errors='replace').splitlines()
                    for l in lines:
                        if any(w in l.lower() for w in ['error','hud-suite','plugin','ready on','failed','denied']):print(l[:165].replace(str(home),'[test]'))
                    raise RuntimeError('HUD startup failed')
                info=json.loads(runtime.read_text())
                check(info['pid']==p.pid,'HUD owner')
                def get(path,payload=None,auth=True):
                    c=http.client.HTTPConnection('127.0.0.1',info['port'],timeout=12)
                    c.request('GET' if payload is None else 'POST',path,json.dumps(payload) if payload else None,{'Content-Type':'application/json',**({'Authorization':'Bearer '+info['token']} if auth else {})})
                    r=c.getresponse();s=r.read().decode();c.close()
                    check(r.status==(200 if auth else 401),path+' '+str(r.status))
                    return s
                get('/api/state',auth=False)
                check('html' in get('/').lower(),'workbench')
                check('会话簿' in get('/hudchat/index.html?mini=1'),'reader')
                check('hud-locate' in get('/hudchat/chat.js'),'reader JS')
                for key,field in [('list','rows'),('task:list','tasks')]:
                    res=json.loads(get('/api/hudchat',{'op':'load','key':key}))
                    check(isinstance(res.get(field),list),str(res.keys()))
                check(json.loads(get('/api/state')),'no state')
                print('PASS Alma Node + HUD activation / authenticated dashboard / reader / local sessions / groups')
            finally:
                p.stdin.close()
                try:p.wait(timeout=6)
                except subprocess.TimeoutExpired:
                    p.terminate();p.wait(timeout=10)
if __name__=='__main__':probe(P(sys.argv[1]).resolve())
