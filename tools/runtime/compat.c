#define _GNU_SOURCE
#include <dlfcn.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <spawn.h>
#include <stdarg.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <sys/stat.h>
#include <dirent.h>

/* Compatibility for the redistributed Bionic tools. All translated paths stay
 * in the app-owned prefix; this does not bypass Android filesystem permissions. */
extern char **environ;
static const char *mapped(const char *name, char out[PATH_MAX]) {
    if (!name) return name;
    const char *prefix = getenv("PREFIX"), *suffix = NULL, *root = prefix;
    if (prefix && !strncmp(name,prefix,strlen(prefix)) && (!name[strlen(prefix)] || name[strlen(prefix)]=='/')) return name;
    const char *old = "/data/data/com.termux/files/usr";
    size_t n = strlen(old);
    if (!strncmp(name, old, n) && (!name[n] || name[n] == '/')) suffix = name + n;
    else if (!strncmp(name, "/usr/bin/", 9)) suffix = name + 4;
    else if (!strncmp(name, "/bin/", 5)) suffix = name;
    else if (!strcmp(name, "/system/bin/sh")) suffix = "/bin/bash";
    if (!suffix || !root || !*root) return name;
    if (snprintf(out, PATH_MAX, "%s%s", root, suffix) >= PATH_MAX) { errno = ENAMETOOLONG; return name; }
    return out;
}
#define RESOLVE(type, name) static type real; if (!real) real = (type)dlsym(RTLD_NEXT, name)

int open(const char *p, int flags, ...) {
    typedef int (*Fn)(const char*, int, ...); RESOLVE(Fn, "open");
    mode_t mode = 0; if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) { va_list args; va_start(args, flags); mode = va_arg(args, int); va_end(args); }
    char buf[PATH_MAX]; return real(mapped(p, buf), flags, mode);
}
int open64(const char *p, int flags, ...) {
    mode_t mode = 0; if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) { va_list args; va_start(args, flags); mode = va_arg(args, int); va_end(args); }
    return open(p, flags, mode);
}
int __open_2(const char *p, int flags) { return open(p, flags); }
int openat(int fd, const char *p, int flags, ...) {
    typedef int (*Fn)(int, const char*, int, ...); RESOLVE(Fn, "openat");
    mode_t mode = 0; if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) { va_list args; va_start(args, flags); mode = va_arg(args, int); va_end(args); }
    char buf[PATH_MAX]; return real(fd, mapped(p, buf), flags, mode);
}
int openat64(int fd, const char *p, int flags, ...) {
    mode_t mode = 0; if ((flags & O_CREAT) || (flags & O_TMPFILE) == O_TMPFILE) { va_list args; va_start(args, flags); mode = va_arg(args, int); va_end(args); }
    return openat(fd, p, flags, mode);
}
int __openat_2(int fd, const char *p, int flags) { return openat(fd, p, flags); }
FILE *fopen(const char *p, const char *mode) { typedef FILE *(*Fn)(const char*,const char*); RESOLVE(Fn,"fopen"); char buf[PATH_MAX]; return real(mapped(p,buf),mode); }
FILE *fopen64(const char *p, const char *mode) { return fopen(p,mode); }
int access(const char *p, int mode) { typedef int (*Fn)(const char*,int); RESOLVE(Fn,"access"); char buf[PATH_MAX]; return real(mapped(p,buf),mode); }
int faccessat(int fd, const char *p, int mode, int flags) { typedef int (*Fn)(int,const char*,int,int); RESOLVE(Fn,"faccessat"); char buf[PATH_MAX]; return real(fd,mapped(p,buf),mode,flags); }
int stat(const char *p, struct stat *s) { typedef int (*Fn)(const char*,struct stat*); RESOLVE(Fn,"stat"); char buf[PATH_MAX]; return real(mapped(p,buf),s); }
int lstat(const char *p, struct stat *s) { typedef int (*Fn)(const char*,struct stat*); RESOLVE(Fn,"lstat"); char buf[PATH_MAX]; return real(mapped(p,buf),s); }
int fstatat(int fd, const char *p, struct stat *s, int flags) { typedef int (*Fn)(int,const char*,struct stat*,int); RESOLVE(Fn,"fstatat"); char buf[PATH_MAX]; return real(fd,mapped(p,buf),s,flags); }
DIR *opendir(const char *p) { typedef DIR *(*Fn)(const char*); RESOLVE(Fn,"opendir"); char buf[PATH_MAX]; return real(mapped(p,buf)); }
int chdir(const char *p) { typedef int (*Fn)(const char*); RESOLVE(Fn,"chdir"); char buf[PATH_MAX]; return real(mapped(p,buf)); }
char *realpath(const char *p, char *out) { typedef char *(*Fn)(const char*,char*); RESOLVE(Fn,"realpath"); char buf[PATH_MAX]; return real(mapped(p,buf),out); }

struct invocation { char filename[PATH_MAX], interpreter[PATH_MAX], argument[512]; char **argv; const char *program; };
static int prepare(struct invocation *i, const char *file, char *const argv[]) {
    memset(i,0,sizeof(*i)); i->program = mapped(file,i->filename); i->argv = (char**)argv;
    typedef int (*Open)(const char*,int,...); Open rawopen = (Open)dlsym(RTLD_NEXT,"open");
    int fd = rawopen(i->program,O_RDONLY|O_CLOEXEC); if (fd < 0) return 0;
    char line[512]; ssize_t bytes = read(fd,line,sizeof(line)-1); close(fd);
    if (bytes < 3 || line[0]!='#' || line[1]!='!') return 0;
    line[bytes]=0; char *end=strchr(line,'\n'); if (end) *end=0;
    char *start=line+2; while (*start==' ' || *start=='\t') start++;
    end=start; while (*end && *end!=' ' && *end!='\t' && *end!='\r') end++;
    char *arg=end; if (*end) { *end++=0; arg=end; while (*arg==' ' || *arg=='\t') arg++; }
    char *tail=arg+strlen(arg); while (tail>arg && (tail[-1]=='\r'||tail[-1]==' '||tail[-1]=='\t')) *--tail=0;
    if (!*start) return 0;
    char temp[PATH_MAX]; const char *interp=mapped(start,temp);
    snprintf(i->interpreter,sizeof(i->interpreter),"%s",interp);
    snprintf(i->argument,sizeof(i->argument),"%s",arg);
    size_t count=0; while (argv[count]) count++;
    i->argv=calloc(count+4,sizeof(char*)); if (!i->argv) return -1;
    size_t j=0; i->argv[j++]=i->interpreter;
    if (*i->argument) i->argv[j++]=i->argument;
    i->argv[j++]=(char*)i->program;
    for (size_t k=1;k<count;k++) i->argv[j++]=argv[k];
    i->program=i->interpreter; return 1;
}
int execve(const char *file, char *const argv[], char *const env[]) {
    typedef int (*Fn)(const char*,char *const[],char *const[]); RESOLVE(Fn,"execve");
    struct invocation i; int script=prepare(&i,file,argv); if (script<0) return -1;
    int result=real(i.program,i.argv,env), saved=errno; if (script) free(i.argv); errno=saved; return result;
}
int execv(const char *file,char *const argv[]) { return execve(file,argv,environ); }
static int searchExec(const char *file,char *const argv[],char *const env[]) {
    if (strchr(file,'/')) return execve(file,argv,env);
    const char *value=getenv("PATH"); char *paths=strdup(value?value:"/system/bin"); if (!paths) return -1;
    int denied=0; char *cursor=paths,*dir;
    while ((dir=strsep(&cursor,":"))) { char filename[PATH_MAX]; if(snprintf(filename,sizeof(filename),"%s/%s",*dir?dir:".",file)>=PATH_MAX) continue;
        execve(filename,argv,env); if(errno==EACCES) denied=1; else if(errno!=ENOENT && errno!=ENOTDIR) { int e=errno;free(paths);errno=e;return -1; }
    }
    free(paths); errno=denied?EACCES:ENOENT; return -1;
}
int execvp(const char *file,char *const argv[]) { return searchExec(file,argv,environ); }
int execvpe(const char *file,char *const argv[],char *const env[]) { return searchExec(file,argv,env); }
int posix_spawn(pid_t *pid,const char *file,const posix_spawn_file_actions_t *actions,const posix_spawnattr_t *attr,char *const argv[],char *const env[]) {
    typedef int (*Fn)(pid_t*,const char*,const posix_spawn_file_actions_t*,const posix_spawnattr_t*,char *const[],char *const[]); RESOLVE(Fn,"posix_spawn");
    struct invocation i; int script=prepare(&i,file,argv); if(script<0) return ENOMEM;
    int result=real(pid,i.program,actions,attr,i.argv,env); if(script) free(i.argv); return result;
}
int posix_spawnp(pid_t *pid,const char *file,const posix_spawn_file_actions_t *actions,const posix_spawnattr_t *attr,char *const argv[],char *const env[]) {
    if (strchr(file,'/')) return posix_spawn(pid,file,actions,attr,argv,env);
    const char *value=getenv("PATH"); char *paths=strdup(value?value:"/system/bin"); if(!paths) return ENOMEM;
    int result=ENOENT,denied=0; char *cursor=paths,*dir;
    while ((dir=strsep(&cursor,":"))) { char filename[PATH_MAX]; if(snprintf(filename,sizeof(filename),"%s/%s",*dir?dir:".",file)>=PATH_MAX) continue;
        result=posix_spawn(pid,filename,actions,attr,argv,env); if(result==EACCES) denied=1; else if(result!=ENOENT && result!=ENOTDIR) break;
    }
    free(paths); return result==ENOENT && denied?EACCES:result;
}
