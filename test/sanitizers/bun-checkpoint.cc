// Stock Bun on Linux uses quick_exit. Check explicitly while Bun is still
// running, after all workers owning the native addon have terminated.
#include <node_api.h>
#include <sanitizer/lsan_interface.h>

static napi_value checkLeaks(napi_env, napi_callback_info) {
    __lsan_do_leak_check();
    return nullptr;
}

NAPI_MODULE_INIT() {
    napi_value check;
    if (napi_create_function(env, "checkLeaks", NAPI_AUTO_LENGTH, checkLeaks, nullptr, &check) != napi_ok)
        return nullptr;
    return check;
}
