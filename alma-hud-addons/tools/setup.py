"""Install an independent build; never merge into an existing app or profile."""
import hashlib,json,os,platform,plistlib,shutil,subprocess,sys,tempfile,zlib,struct
from pathlib import Path as P
os.umask(0o077)
src=P(__file__).resolve().parents[1]
root=P.home()/'Applications'/'AlmaStudio'
app='Alma Studio.app'
marker='.alma-studio-v1'
def need(test,message):
    if not test:raise SystemExit(message)
def run(args,cwd=None,**kw):
    subprocess.run(list(map(str,args)),cwd=cwd,check=True,**kw)
def py(file,*args):run([sys.executable,'-IB',src/'tools'/file,*args])
def verify():
    lines=(src/'SHA256SUMS').read_text().splitlines()
    for row in lines:
        h,k=row.split('  ',1); p=src/k
        need(p.resolve()==p and p.is_relative_to(src) and '..' not in p.parts and hashlib.sha256(p.read_bytes()).hexdigest()==h,'文件校验失败 '+k)
def png(i):
    # Original geometric badges. No fonts, remote images or third-party marks.
    def chunk(k,v):return struct.pack('>I',len(v))+k+v+struct.pack('>I',zlib.crc32(k+v))
    buf=bytearray()
    for y in range(64):
        buf.append(0)
        for x in range(64):
            dx,dy=x-31,y-31
            inside=dx*dx+dy*dy<960
            star=abs(dx)+abs(dy)<19 and ((x//7+y//7+i)%3!=0)
            buf.extend((255,252,232,255) if star else (48+(73*i)%145,70+(41*i)%110,85+(37*i)%121,255 if inside else 0))
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',64,64,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(buf))+chunk(b'IEND',b'')
def package(out):
    a=out/'alma'; bridge=out/'hud-suite/bridge'
    tools=out/'tools';tools.mkdir()
    (tools/'node').symlink_to(P(shutil.which('node')).resolve())
    (tools/'bun').symlink_to(P(shutil.which('bun')).resolve())
    backend=tools/'hud-local-backend'
    backend.write_text('#!/bin/sh\nset -eu\ncd "$ALMA_STUDIO_ROOT"\nexec node bin/server.mjs serve "$@"\n')
    backend.chmod(0o700)
    run(['node','--import','tsx','scripts/build-server.ts'],a)
    run(['node','--import','tsx','scripts/build-computer-use-mcp.ts'],a)
    run(['bash','computer-use/build.sh'],a)
    run(['swiftc','-O',src/'tools/Reader.swift','-o',bridge/'Reader'])
    icons=out/'hud-suite/web/avatars';icons.mkdir()
    for i,k in enumerate(json.loads((src/'manifest.json').read_text())['iconNames']):
        need(P(k).name==k and k.endswith('.png'),'头像名异常')
        (icons/k).write_bytes(png(i))
    contents=out/app/'Contents';exe=contents/'MacOS/Alma';exe.parent.mkdir(parents=True)
    native=a/'desktop-native'
    shutil.copy2(src/'tools/launch.go',native/'studio_launch_darwin.go')
    for folder in (native,a/'server-go'):
        run(['go','mod','download'],folder);run(['go','mod','verify'],folder)
    run(['go','build','-mod=readonly','-o',exe,'.'],native)
    run(['go','build','-mod=readonly','-o',a/'bin/alma-server','./cmd/alma-server'],a/'server-go')
    info=json.loads((native/'mygo.json').read_text())['macos']['infoPlist']
    info.pop('CFBundleURLTypes',None);info.pop('CFBundleDocumentTypes',None)
    info.update(CFBundleName='Alma Studio',CFBundleIdentifier='local.alma.hudstudio',CFBundleExecutable='Alma',CFBundlePackageType='APPL',CFBundleVersion='3045',CFBundleShortVersionString='0.4.3045',F521Build='F521-Inline-PartB-20261226-public-1.2.0',NSHighResolutionCapable=True)
    (contents/'Info.plist').write_bytes(plistlib.dumps(info))
    run(['codesign','--force','--sign','-','--timestamp=none',out/app])
    profile=out/'profile'
    for k in ['AI-Collab/群聊','AI-Collab/模型外观','Documents/Alma','Library/Application Support/alma','.config/alma/plugins','.local/bin']:
        (profile/k).mkdir(parents=True,exist_ok=True)
    (profile/'.local/bin/alma').symlink_to('../../../alma/bin/alma')
    shutil.copytree(out/'hud-suite',profile/'.config/alma/plugins/hud-suite')
    (out/marker).write_text('1.2.0\n')
def test(out):
    need((out/marker).read_text().strip()=='1.2.0','不是本版')
    py('rebuild.py','verify',out)
    run(['codesign','--verify','--strict',out/app])
    run(['codesign','--verify','--strict',out/'alma/computer-use/Alma Computer Use.app'])
    run(['node','--check',out/'alma/bin/server.mjs'])
    for f in (out/'hud-suite').rglob('*'):
        if f.is_file():
            g=out/'profile/.config/alma/plugins/hud-suite'/f.relative_to(out/'hud-suite')
            need(g.is_file() and f.read_bytes()==g.read_bytes(),'插件漂移 '+g.name)
    py('probe.py',out)
def install():
    need(platform.system()=='Darwin' and platform.machine()=='arm64','需要 Apple Silicon Mac')
    need(sys.version_info>=(3,9),'需要 Python 3.9+')
    for k in ['git','go','swiftc','node','pnpm','npm','bun','codesign','sandbox-exec']:need(shutil.which(k),'缺少 '+k)
    need(subprocess.check_output(['node','-v']).startswith(b'v22.'),'需要 Node 22')
    need(not root.exists() and not root.is_symlink(),'已存在，拒绝覆盖')
    root.parent.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root.parent,prefix='.studio-') as tmp:
        work=P(tmp).resolve();base=work/'base';out=work/'release'
        run(['git','init','-q',base])
        sha=json.loads((src/'manifest.json').read_text())['base']
        run(['git','-c','credential.helper=','fetch','--depth=1','https://github.com/yetone/alma.git',sha],base)
        run(['git','checkout','--detach','-q',sha],base)
        py('rebuild.py','build',base,'--out',out)
        a=out/'alma'
        need(subprocess.check_output(['pnpm','-v'],cwd=a).strip()==b'10.14.0','需要 pnpm 10.14.0')
        run(['pnpm','install','--frozen-lockfile','--ignore-scripts'],a)
        run(['pnpm','run','postinstall'],a)
        nodeHome=P(shutil.which('node')).resolve().parents[1]
        run(['npm','rebuild','better-sqlite3','node-pty','--build-from-source'],a,env={**os.environ,'npm_config_nodedir':str(nodeHome)})
        package(out);test(out)
        need(not root.exists() and not root.is_symlink(),'目标冲突')
        out.rename(root)
    print('已安装',root/app)
if __name__=='__main__':
    os.environ.update(GOTELEMETRY='off',GOWORK='off',GIT_TERMINAL_PROMPT='0',GOTOOLCHAIN='local')
    verify()
    op=sys.argv[1:] or ['install']
    if op==['install']:install()
    elif op==['check']:test(root)
    elif op==['rollback']:
        retired=root.with_name('AlmaStudio.saved')
        need(not root.is_symlink() and (root/marker).read_text().strip()=='1.2.0' and not retired.exists() and not retired.is_symlink(),'拒绝覆盖或移动未知目录')
        root.rename(retired);print('已移入',retired)
    else:raise SystemExit('install | check | rollback')
