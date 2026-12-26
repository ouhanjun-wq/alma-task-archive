"""Local, read-only data adapter for the public workbench."""
import datetime,sqlite3,json,re,contextlib
from pathlib import Path
@contextlib.contextmanager
def db(path):
    with contextlib.closing(sqlite3.connect(path.resolve().as_uri()+'?mode=ro',uri=True,timeout=1)) as c:
        c.execute('pragma query_only=on')
        yield c
def millis(value):
    try:
        t=float(value)
        return int(t if t>1e11 else t*1000)
    except (TypeError,ValueError):
        try:return int(datetime.datetime.fromisoformat(str(value).replace('Z','+00:00')).timestamp()*1000)
        except ValueError:return 0
def clean(value):return str(value or '').strip()
def text(parts):return parts if isinstance(parts,str) else '\n'.join(str(x.get('text','')) for x in parts if isinstance(x,dict))
def files(body):return []
def lines(target):
    with open(target,encoding='utf8') as f:
        for line in f:
            try:yield json.loads(line)
            except ValueError:continue
def index():return {}
def detail(d,rows):return dict(messages=[],calls=0,related=[],summary={},hidden=0)
def exchanges(uid):
    p=Path.home()/'Library/Application Support/app.agenthud.mac/ingestion.sqlite'
    if not p.is_file():return []
    try:
        with db(p) as c:
            c.row_factory=sqlite3.Row
            return [dict(x) for x in c.execute('SELECT * FROM exchanges WHERE from_session=? OR to_session=? ORDER BY sent_at_ms LIMIT 400',(uid,uid))]
    except sqlite3.Error:return []
