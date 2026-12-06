import sys
from pathlib import Path
p=Path(sys.argv[1])
s=p.read_text()
for dst,src in [('r','netConn'),('netConn','r')]:
 old=f'io.CopyBuffer({dst}, {src}, b[:])'
 assert s.count(old)==1
 new=f'n, err := {old}\n\t\tfmt.Fprintf(os.Stderr, "GO fdC=%d r=%d src={src} local=%v remote=%v bytes=%d err=%v\\n", fdC, r.Fd(), netConn.LocalAddr(), netConn.RemoteAddr(), n, err)'
 s=s.replace(old,new)
p.write_text(s)
