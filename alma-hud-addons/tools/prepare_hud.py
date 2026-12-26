"""Stage optional locally licensed HUDChat resources in an isolated build."""
from pathlib import Path as P
import argparse,hashlib,json,shutil,tempfile,subprocess
import sys
sys.path.insert(0,str(P(__file__).resolve().parent))
from rebuild import meta,root,verify,need,sha,safe
ap=argparse.ArgumentParser()
ap.add_argument('hudchat',type=P,help='HUDChat source with MiniChat build')
ap.add_argument('target',type=P,help='new empty staging path')
ap.add_argument('--icons',type=P,help='optional local web avatars directory')
args=ap.parse_args()
source=args.hudchat.resolve(strict=True)
mini=source/'MiniChat/HUD 迷你会话.app/Contents/Resources'
out=args.target.resolve()
need(not out.exists() and not args.target.is_symlink(),'目标已占用')
verify(root/'hud-suite',meta['plugin'])
def cp(src,dest):
    need(src.is_file() and not src.is_symlink(),'缺少本地依赖 '+src.name)
    dest.parent.mkdir(parents=True,exist_ok=True)
    shutil.copyfile(src,dest)
with tempfile.TemporaryDirectory(dir=out.parent) as tmp:
    stage=P(tmp).resolve()/'hud-suite'
    for f in meta['plugin']:cp(safe(root/'hud-suite',f),safe(stage,f))
    vendor=stage/'bridge/vendor_hudchat'
    contents=stage/'bridge/HUDReader.app/Contents'
    res=contents/'Resources'
    for item in meta['hudDependencies']:
        dst=safe(stage,item['target'])
        f=safe(source,item['source'])
        need(sha(f)==item['sha256'],'依赖版本不同 '+f.name)
        cp(f,dst)
    for patch,folder in zip(meta['adapter'],[vendor/'native',res]):
        f=folder/patch['path']
        need(sha(f)==patch['before'],'适配基线不匹配')
        subprocess.run(['git','apply','--whitespace=nowarn',root/'hud-adapter'/(f.name+'.patch')],cwd=folder,check=True)
        need(sha(f)==patch['after'],'适配失败')
    for item in meta['readerCopies']:
        cp(vendor/item,res/item)
    cp(root/'hud-adapter/Info.plist',contents/'Info.plist')
    if args.icons:
        for name in meta['iconNames']:cp(safe(args.icons.resolve(),name),stage/'web/avatars'/name)
    (contents/'MacOS').mkdir()
    native=vendor/'native'
    subprocess.run(['swiftc','-parse-as-library','-swift-version','5','-target','arm64-apple-macos14.0',
                    '-module-cache-path',str(P(tmp)/'module-cache'),
                    *[str(native/n) for n in ['Panel.swift','Palette.swift','LiveUpdates.swift','NoteBridge.swift']],
                    '-o',contents/'MacOS/HUDInbox'],check=True)
    need(not out.exists(),'目标被占用')
    stage.rename(out)
print('阅读器与工作台已在独立目录组装，未启动、未安装')
