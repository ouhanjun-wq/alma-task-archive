"""Create local synthetic status bar input for TestR417; no runtime data."""
import json
from pathlib import Path
from sys import argv
target=Path(argv[1])
target.mkdir(exist_ok=True)
rows=[dict(Chat='a',Text=f'{1100+i:,} tok · {17+i} tok/s',WebTotal=f'{1100+i:,}',Visible=True) for i in range(14)]
with (target/'meter.json').open('x') as f:json.dump(dict(Frames=rows),f)
