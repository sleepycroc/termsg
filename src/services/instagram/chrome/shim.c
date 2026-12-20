/*
 * Fixed-arity wrappers for libcurl's variadic calls, compiled at run time by bun:ffi `cc`.
 * A variadic function bound straight through bun:ffi gets its trailing argument in a register,
 * where Apple arm64 expects it on the stack, so every option would silently be garbage.
 * The three functions arrive as pointers that curl.ts looked up with dlsym on the pinned library's
 * own handle, so the shim references no symbol at all: nothing is resolved by name from the
 * process (where a system libcurl another framework loaded could answer), and TinyCC links
 * nothing. It needs no headers either.
 */
typedef int (*variadic_fn)(void *, int, ...);
static variadic_fn easy_setopt;
static variadic_fn easy_getinfo;
static variadic_fn multi_setopt;

/* 0 once all three pointers are set. */
int termsg_bind(void *setopt, void *getinfo, void *msetopt) {
  easy_setopt = (variadic_fn)setopt;
  easy_getinfo = (variadic_fn)getinfo;
  multi_setopt = (variadic_fn)msetopt;
  return easy_setopt && easy_getinfo && multi_setopt ? 0 : 1;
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
