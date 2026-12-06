#define _DARWIN_C_SOURCE
#include <sys/socket.h>
#include <sys/uio.h>
#include <unistd.h>
#include <fcntl.h>
#include <stdarg.h>
#include <stdlib.h>
#include <stdio.h>
#include <errno.h>
#include <string.h>
#include <pthread.h>
#define REPLACE(name) __attribute__((used)) static const struct {const void* a; const void* b;} interpose_##name __attribute__((section("__DATA,__interpose"))) = { (const void*)tr_##name, (const void*)name };
static int out=-1;
static _Thread_local int recursion;
__attribute__((constructor)) static void init(void){const char *p=getenv("TS_SYSCALL_LOG"); if(p) out=open(p,O_WRONLY|O_CREAT|O_APPEND,0600);}
static void rec(const char *name,int fd,long count,long opt){
 if(out<0||fd<3||fd==out||recursion)return;
 int saved=errno; recursion=1; char buf[160]; int n=snprintf(buf,sizeof(buf),"%d %llu %s fd=%d ret=%ld info=%ld errno=%d\n",getpid(),(unsigned long long)pthread_self(),name,fd,count,opt,count<0?saved:0);write(out,buf,n);recursion=0;errno=saved;
}
#define BASIC_IO(name,type) static ssize_t tr_##name(int fd,type buf,size_t n){ssize_t r=name(fd,buf,n);rec(#name,fd,r,n);return r;} REPLACE(name)
BASIC_IO(read,void*)
BASIC_IO(write,const void*)
static ssize_t tr_readv(int fd,const struct iovec *io,int n){ssize_t r=readv(fd,io,n);rec("readv",fd,r,n);return r;} REPLACE(readv)
static ssize_t tr_writev(int fd,const struct iovec *io,int n){ssize_t r=writev(fd,io,n);rec("writev",fd,r,n);return r;} REPLACE(writev)
static int tr_shutdown(int fd,int how){int r=shutdown(fd,how);rec("shutdown",fd,r,how);return r;} REPLACE(shutdown)
static int tr_close(int fd){rec("closing",fd,0,0);return close(fd);} REPLACE(close)
static int tr_socketpair(int d,int t,int p,int fd[2]){int r=socketpair(d,t,p,fd);if(!r)rec("pair",fd[0],fd[1],t);return r;} REPLACE(socketpair)
static void msg(const char* name,int fd,const struct msghdr *m,ssize_t n,int flags){int opt=-1;if(n>=0&&m){struct cmsghdr *c=CMSG_FIRSTHDR(m);if(c&&c->cmsg_level==SOL_SOCKET&&c->cmsg_type==SCM_RIGHTS)memcpy(&opt,CMSG_DATA(c),sizeof(opt));} rec(name,fd,n,opt);}
static ssize_t tr_sendmsg(int fd,const struct msghdr*m,int flags){ssize_t r=sendmsg(fd,m,flags);msg("sendmsg",fd,m,r,flags);return r;} REPLACE(sendmsg)
static ssize_t tr_recvmsg(int fd,struct msghdr*m,int flags){ssize_t r=recvmsg(fd,m,flags);msg("recvmsg",fd,m,r,flags);return r;} REPLACE(recvmsg)
static ssize_t tr_recvfrom(int fd,void*b,size_t n,int fl,struct sockaddr*a,socklen_t*l){ssize_t r=recvfrom(fd,b,n,fl,a,l);rec("recvfrom",fd,r,fl);return r;} REPLACE(recvfrom)
static ssize_t tr_recv(int fd,void*b,size_t n,int fl){ssize_t r=recv(fd,b,n,fl);rec("recv",fd,r,fl);return r;} REPLACE(recv)
