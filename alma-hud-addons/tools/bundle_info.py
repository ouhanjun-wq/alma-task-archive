"""Make an Info.plist *copy* for a local development build. No signing, installation or TCC changes."""
import argparse, pathlib, plistlib
p=argparse.ArgumentParser()
p.add_argument("template",type=pathlib.Path)
p.add_argument("output",type=pathlib.Path)
a=p.parse_args()
if a.output.exists() or a.output.is_symlink() or '.app' in a.output.resolve().parts or any(s.endswith('.app') for s in a.output.resolve().parts):
    p.error('必须输出到应用包外的新文件')
d=plistlib.loads(a.template.read_bytes())
if d.get('CFBundleExecutable')!='Alma':p.error('模板不匹配')
d.setdefault('NSMicrophoneUsageDescription','Alma needs access to the microphone for speech-to-text transcription using Whisper.')
d['F521Build']='F520-5e9e9650-F521'
with a.output.open('xb') as out: plistlib.dump(d,out,sort_keys=False)
