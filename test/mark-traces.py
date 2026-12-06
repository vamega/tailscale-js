from pathlib import Path
p=Path('tailscale.go')
s=p.read_text()
for src, dst in [('netConn','r'), ('r','netConn')]:
    orig=f'io.CopyBuffer({dst}, {src}, b[:])'
    assert s.count(orig)==1
    s=s.replace(orig, f'n, err := {orig}\n  fmt.Fprintf(os.Stderr, "COPY %d '+src+'->'+dst+' local=%s remote=%s n=%d err=%v\\n",fdC,netConn.LocalAddr(),netConn.RemoteAddr(),n,err)')
p.write_text(s)
