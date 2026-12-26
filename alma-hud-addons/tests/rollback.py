"""A simulated failure after staging must leave a previous backup intact."""
import os,tempfile,runpy
from pathlib import Path
from unittest.mock import patch
with tempfile.TemporaryDirectory() as tmp:
    tmp=Path(tmp).resolve()
    os.environ['HOME']=str(tmp)
    setup=runpy.run_path(str(Path(__file__).resolve().parents[1]/'tools/setup.py'))
    root=setup['root']
    assert root.parent.parent==tmp
    old=root.with_name('AlmaStudio.saved')
    old.mkdir(parents=True)
    (old/'keep').write_text('saved')
    def simulate(*args,**kwargs):
        if args[0]=='rebuild.py':
            args[-1].mkdir()
            (args[-1]/'partial').write_text('incomplete')
            raise RuntimeError('injected')
    with patch.dict(setup['install'].__globals__,{'run':lambda *a,**kw:None,'py':simulate}):
        try:setup['install']()
        except RuntimeError as e:assert str(e)=='injected'
        else:raise RuntimeError('expected failure')
    assert not root.exists() and not list(root.parent.glob('.studio-*')) and (old/'keep').read_text()=='saved'
    print('PASS rollback after staged failure')
