#include <node_api.h>
#include <signal.h>
#include <stdbool.h>

// Inspect the disposition without sending any signals.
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

static void foreign_handler(int signal) { (void)signal; }

static napi_value install_foreign(napi_env env, napi_callback_info info) {
    void* ignored;
    if (napi_get_cb_info(env, info, NULL, NULL, NULL, &ignored) != napi_ok) return NULL;
    struct sigaction action = {0};
    action.sa_handler = ignored ? SIG_IGN : foreign_handler;
    sigemptyset(&action.sa_mask);
    if (sigaction(SIGCHLD, &action, NULL)) napi_throw_error(env, NULL, "could not set test disposition");
    return NULL;
}

static napi_value is_default(napi_env env, napi_callback_info info) {
    (void)info;
    struct sigaction action;
    if (sigaction(SIGCHLD, NULL, &action)) return NULL;
    napi_value result;
    if (napi_get_boolean(env, action.sa_handler == SIG_DFL, &result) != napi_ok) return NULL;
    return result;
}

static napi_value is_foreign(napi_env env, napi_callback_info info) {
    void* ignored;
    if (napi_get_cb_info(env, info, NULL, NULL, NULL, &ignored) != napi_ok) return NULL;
    struct sigaction action;
    if (sigaction(SIGCHLD, NULL, &action)) return NULL;
    napi_value result;
    if (napi_get_boolean(env, action.sa_handler == (ignored ? SIG_IGN : foreign_handler), &result) != napi_ok) return NULL;
    return result;
}

NAPI_MODULE_INIT() {
    (void)exports;
    napi_value inspect;
    if (napi_create_function(env, "onAltStack", NAPI_AUTO_LENGTH, on_alt_stack,
                             NULL, &inspect) != napi_ok) return NULL;
    napi_property_descriptor methods[] = {
        { "installIgnore", NULL, install_foreign, NULL, NULL, NULL, napi_default, (void*)1 },
        { "isIgnored", NULL, is_foreign, NULL, NULL, NULL, napi_default, (void*)1 },
        { "isDefault", NULL, is_default, NULL, NULL, NULL, napi_default, NULL },
        { "installForeign", NULL, install_foreign, NULL, NULL, NULL, napi_default, NULL },
        { "isForeign", NULL, is_foreign, NULL, NULL, NULL, napi_default, NULL },
    };
    if (napi_define_properties(env, inspect, sizeof(methods) / sizeof(*methods), methods) != napi_ok) return NULL;
    return inspect;
}
