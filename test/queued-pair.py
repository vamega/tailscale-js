import subprocess, socket, os, array
for via_rights in [False, True]:
 peers=[]
 passed=[]
 ctrl,rx=socket.socketpair()
 for i in range(32):
  p,q=socket.socketpair()
  if via_rights:
   ctrl.sendmsg([b'x'],[(socket.SOL_SOCKET,socket.SCM_RIGHTS,array.array('i',[q.fileno()]))])
   q.close()
  p.sendall(bytes([i]))
  p.shutdown(socket.SHUT_WR)
  if via_rights:
   _,cmsg,_,_=rx.recvmsg(1,32)
   q=socket.socket(fileno=array.array('i', cmsg[0][2])[0])
  peers.append(p)
  passed.append(q)
 fds=[p.fileno() for p in passed]
 run=subprocess.run(['node','test/queued-pair.mjs',*map(str,fds)],pass_fds=fds,timeout=30)
 print('SCM_RIGHTS',via_rights,'status',run.returncode,flush=True)
 for s in [ctrl,rx,*peers,*passed]: s.close()
