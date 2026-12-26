"""Reconstruct a clean, separate source tree. No downloads or in-place updates."""
from pathlib import Path
import argparse, hashlib, json, os, shutil, subprocess, tempfile, stat
root=Path(__file__).resolve().parents[1]
meta=json.loads((root/'manifest.json').read_text())
def need(ok,reason):
    if not ok: raise SystemExit(reason)
def sha(f):return hashlib.sha256(f.read_bytes()).hexdigest()
def safe(path,part):
    f=path/part
    need(f.resolve()==f and f.is_relative_to(path) and '..' not in Path(part).parts,'路径异常 '+part)
    return f
def verify(rootdir,files):
    for n,h in files.items():
        f=safe(rootdir,n)
        need(f.is_file() and sha(f)==h,'校验失败 '+n)
def run(repo,*args):
    return subprocess.check_output(['git','-c','core.hooksPath=/dev/null','-C',repo,*args],env={**os.environ,'GIT_OPTIONAL_LOCKS':'0','GIT_TERMINAL_PROMPT':'0'})
def main():
    ap=argparse.ArgumentParser()
    ap.add_argument('operation',choices=['check','build','verify'])
    ap.add_argument('path',type=Path)
    ap.add_argument('--out',type=Path)
    args=ap.parse_args()
    verify(root,{line.split('  ',1)[1]:line[:64] for line in (root/'SHA256SUMS').read_text().splitlines()})
    path=args.path.resolve(strict=True)
    if args.operation=='verify':
        verify(path/'alma',{x['path']:x['after'] for x in meta['paths']})
        verify(path/'alma',meta['locks'])
        verify(path/'hud-suite',meta['plugin'])
        print('输出校验通过');return
    need(run(path,'rev-parse','HEAD').decode().strip()==meta['base'],'基线提交不匹配')
    need(not run(path,'status','--porcelain','--untracked-files=all'),'仅在干净基线副本上重建')
    verify(path,meta['locks'])
    for x in meta['paths']:
        if x['base']:verify(path,{x['path']:x['base']})
        else:need(not safe(path,x['path']).exists(),'新增路径有冲突')
    if args.operation=='check':print('基线通过');return
    need(args.out is not None and not args.out.is_symlink(),'指定新目录')
    out=args.out.resolve()
    need(not out.exists() and not out.is_relative_to(path) and not out.is_relative_to(root),'输出目录已占用或嵌套在源目录中')
    with tempfile.TemporaryDirectory(dir=out.parent) as loc:
        stage=Path(loc).resolve()/'build';stage.mkdir()
        repo=stage/'alma';repo.mkdir()
        # Copy only tracked files from a clean, trusted checkout. Never include .git, caches or credentials.
        for name in run(path,'ls-files','-z').decode().split('\0'):
            if not name:continue
            f=path/name;dest=repo/name
            need(dest.parent.resolve()==dest.parent and '..' not in Path(name).parts,'路径异常')
            dest.parent.mkdir(parents=True,exist_ok=True)
            if f.is_symlink():
                target=os.readlink(f)
                need(not os.path.isabs(target) and (dest.parent/target).resolve().is_relative_to(repo),'外部符号链接')
                dest.symlink_to(target)
            else:
                need(f.is_file() and f.resolve()==f,'不支持的文件 '+name)
                shutil.copy2(f,dest)
        for x in meta['paths']:
            src=safe(root,x['payload']);f=safe(repo,x['path'])
            if x['base']:
                need(sha(f)==x['base'],'复制时基线变化')
                run(repo,'apply','--whitespace=nowarn',str(src))
            else:
                need(not f.exists(),'新增路径已占用')
                f.parent.mkdir(exist_ok=True,parents=True);shutil.copyfile(src,f)
            need(sha(f)==x['after'],'重建内容不一致 '+x['path'])
        plugin=stage/'hud-suite'
        for name in meta['plugin']:
            source=safe(root/'hud-suite',name);target=safe(plugin,name)
            target.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(source,target)
        verify(plugin,meta['plugin'])
        need(not out.exists(),'目标目录被占用')
        stage.rename(out)
    print('独立重建完成，未安装')
if __name__=='__main__':main()
