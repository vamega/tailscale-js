#include <node_api.h>
#include <signal.h>
#include <stdbool.h>

// Observe the disposition without installing a handler or sending a signal.
static napi_value on_alt_stack(napi_env env, napi_callback_info info) {
    (void)info;
    struct sigaction action;
    if (sigaction(SIGCHLD, NULL, &action) < 0) {
        napi_throw_error(env, NULL, "could not inspect SIGCHLD");
        return NULL;
    }
    napi_value result;
    bool active = action.sa_handler != SIG_DFL && action.sa_handler != SIG_IGN &&
                  (action.sa_flags & SA_ONSTACK);
    if (napi_get_boolean(env, active, &result) != napi_ok) return NULL;
    return result;
}

NAPI_MODULE_INIT() {
    (void)exports;
    napi_value inspect;
    if (napi_create_function(env, "onAltStack", NAPI_AUTO_LENGTH, on_alt_stack,
                             NULL, &inspect) != napi_ok) return NULL;
    return inspect;
}
