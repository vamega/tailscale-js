from pathlib import Path
p=Path('tailscale.go')
s=p.read_text()
for src, dst in [('netConn','r'), ('r','netConn')]:
    orig=f'io.CopyBuffer({dst}, {src}, b[:])'
    assert s.count(orig)==1
    s=s.replace(orig, f'n, err := {orig}\n  fmt.Fprintf(os.Stderr, "COPY %d '+src+'->'+dst+' local=%s remote=%s n=%d err=%v\\n",fdC,netConn.LocalAddr(),netConn.RemoteAddr(),n,err)')
s=s.replace('connCleanup := func() {', """ticker := time.AfterFunc(4*time.Second,func(){
            raw,err := r.SyscallConn()
            if err != nil {return}
            raw.Control(func(fd uintptr) {
                var buf [1]byte
                n,_,err := syscall.Recvfrom(int(fd),buf[:],syscall.MSG_DONTWAIT|syscall.MSG_PEEK)
                fmt.Fprintf(os.Stderr, "GO PEEK client %d peer %d %s -> %s n=%d err=%v\\n", fdC,fd, netConn.LocalAddr(),netConn.RemoteAddr(),n,err)
            })
        })
        connCleanup := func() {
            ticker.Stop()
""")
if '"time"' not in s: s=s.replace('"regexp"','"regexp"\n "time"')
p.write_text(s)
