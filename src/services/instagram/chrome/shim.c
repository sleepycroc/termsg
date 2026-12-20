/*
 * Fixed-arity wrappers for libcurl's variadic calls, compiled at run time by bun:ffi `cc`.
 * A variadic function bound straight through bun:ffi gets its trailing argument in a register,
 * where Apple arm64 expects it on the stack, so every option would silently be garbage.
 * The functions are taken with dlsym from the pinned library's own handle, never by name from the
 * process: a system libcurl that another framework loaded would otherwise answer for them.
 * The prototypes are declared here by hand so that TinyCC needs no headers.
 */
extern void *dlopen(const char *path, int mode);
extern void *dlsym(void *handle, const char *name);

typedef int (*variadic_fn)(void *, int, ...);
static variadic_fn easy_setopt;
static variadic_fn easy_getinfo;
static variadic_fn multi_setopt;

/* 0 once the three functions are bound; RTLD_NOW is 2 on macOS and Linux. */
int termsg_bind(const char *path) {
  void *library = dlopen(path, 2);
  if (!library) return 1;
  easy_setopt = (variadic_fn)dlsym(library, "curl_easy_setopt");
  easy_getinfo = (variadic_fn)dlsym(library, "curl_easy_getinfo");
  multi_setopt = (variadic_fn)dlsym(library, "curl_multi_setopt");
  return easy_setopt && easy_getinfo && multi_setopt ? 0 : 2;
}

int termsg_setopt_long(void *handle, int option, long value) {
  return easy_setopt(handle, option, value);
}

int termsg_setopt_ptr(void *handle, int option, void *value) {
  return easy_setopt(handle, option, value);
}

/* curl_off_t is 64 bits on every supported platform, which `long` is not on LLP64. */
int termsg_setopt_off(void *handle, int option, long long value) {
  return easy_setopt(handle, option, value);
}

int termsg_getinfo(void *handle, int info, void *out) {
  return easy_getinfo(handle, info, out);
}

int termsg_multi_setopt_long(void *multi, int option, long value) {
  return multi_setopt(multi, option, value);
}

/* struct CURLMsg as multi.h lays it out; its offsets are checked against curl.ts in a test. */
struct termsg_msg {
  int msg;
  void *easy_handle;
  union {
    void *whatever;
    int result;
  } data;
};

int termsg_msg_offset(int field) {
  struct termsg_msg probe;
  char *base = (char *)&probe;
  if (field == 0) return (int)((char *)&probe.msg - base);
  if (field == 1) return (int)((char *)&probe.easy_handle - base);
  return (int)((char *)&probe.data.result - base);
}
