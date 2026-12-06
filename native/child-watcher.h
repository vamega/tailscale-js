// Linux Node only. Keep libuv's SIGCHLD registration alive on the main loop,
// including when the first Go caller is a Worker. The watcher never reaps a child.
#pragma once
#include <dlfcn.h>
#include <node_api.h>
#include <signal.h>
#include <uv.h>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>

namespace child_watcher {
struct Watcher {
    uv_signal_t signal{};
    napi_async_cleanup_hook_handle cleanup{};
    void (*handler)(int){};
};
static std::mutex mutex;
static Watcher* owner{};

static struct sigaction disposition() {
    struct sigaction action{};
    if (sigaction(SIGCHLD, nullptr, &action)) throw std::runtime_error("could not inspect SIGCHLD");
    return action;
}

static void closeWatcher(Watcher* state) {
    uv_close(reinterpret_cast<uv_handle_t*>(&state->signal), [](uv_handle_t* handle) {
        auto* state = static_cast<Watcher*>(handle->data);
        napi_remove_async_cleanup_hook(state->cleanup);
        delete state;
    });
}

static void cleanup(napi_async_cleanup_hook_handle, void* data) {
    auto* state = static_cast<Watcher*>(data);
    std::lock_guard<std::mutex> lock(mutex);
    if (owner == state) owner = nullptr;
    if (!uv_is_closing(reinterpret_cast<uv_handle_t*>(&state->signal))) closeWatcher(state);
}

// An existing Node signal listener or child process already owns a libuv
// registration. Join it without changing the disposition. Reject custom native
// handlers, SIG_IGN and auto-reap settings before asking libuv to own SIGCHLD.
static bool canRegister(uv_loop_t* loop, const struct sigaction& action) {
    if (action.sa_flags & (SA_NOCLDWAIT | SA_NOCLDSTOP | SA_RESETHAND)) return false;
    if (action.sa_handler == SIG_DFL) return true;
    if (action.sa_handler == SIG_IGN || (action.sa_flags & SA_SIGINFO)) return false;
    Dl_info handler{}, uv{};
    if (!dladdr(reinterpret_cast<void*>(action.sa_handler), &handler) ||
        !dladdr(reinterpret_cast<void*>(uv_signal_start), &uv) || handler.dli_fbase != uv.dli_fbase) return false;
    bool watching = false;
    uv_walk(loop, [](uv_handle_t* handle, void* data) {
        if (!uv_is_active(handle)) return;
        if (handle->type == UV_PROCESS ||
            (handle->type == UV_SIGNAL && reinterpret_cast<uv_signal_t*>(handle)->signum == SIGCHLD)) {
            *static_cast<bool*>(data) = true;
        }
    }, &watching);
    return watching;
}

static void prepare(napi_env env, bool mainThread, const std::string& library) {
    std::lock_guard<std::mutex> lock(mutex);
    if (owner) {
        if (disposition().sa_handler != owner->handler) throw std::runtime_error("another component replaced Node's SIGCHLD handler");
        return;
    }
    if (!mainThread) throw std::runtime_error("Linux Node workers require the parent to start with --import=tailscale-js/preload before using libtailscale");
    // dlopen must run Go's signal preinitialization after libuv registers.
    // Refuse an already mapped image before changing any host disposition.
    if (void* mapped = dlopen(library.c_str(), RTLD_LAZY | RTLD_NOLOAD)) {
        dlclose(mapped);
        throw std::runtime_error("libtailscale was already loaded; restart Node with --import=tailscale-js/preload before loading Go");
    }
    uv_loop_t* loop = nullptr;
    if (napi_get_uv_event_loop(env, &loop) != napi_ok || !loop) throw std::runtime_error("could not access Node's main event loop");
    if (!canRegister(loop, disposition())) throw std::runtime_error("SIGCHLD is already managed outside this Node loop; tailscale-js requires a Node-owned child watcher");
    auto state = std::make_unique<Watcher>();
    if (napi_add_async_cleanup_hook(env, cleanup, state.get(), &state->cleanup) != napi_ok) throw std::runtime_error("could not register child watcher cleanup");
    int rc = uv_signal_init(loop, &state->signal);
    if (rc < 0) {
        napi_remove_async_cleanup_hook(state->cleanup);
        throw std::runtime_error(uv_strerror(rc));
    }
    auto* watcher = state.release(); // cleanup owns the initialized uv handle
    watcher->signal.data = watcher;
    rc = uv_signal_start(&watcher->signal, [](uv_signal_t*, int) {}, SIGCHLD);
    if (rc < 0) {
        closeWatcher(watcher);
        throw std::runtime_error(uv_strerror(rc));
    }
    uv_unref(reinterpret_cast<uv_handle_t*>(&watcher->signal));
    watcher->handler = disposition().sa_handler;
    owner = watcher;
}

static void checkAlternateStack() {
    std::lock_guard<std::mutex> lock(mutex);
    auto action = disposition();
    if (!owner || action.sa_handler == SIG_DFL || action.sa_handler == SIG_IGN ||
        action.sa_handler != owner->handler || !(action.sa_flags & SA_ONSTACK))
        throw std::runtime_error("libtailscale initialized without a protected SIGCHLD handler; restart Node with --import=tailscale-js/preload before loading Go");
}
} // namespace child_watcher
