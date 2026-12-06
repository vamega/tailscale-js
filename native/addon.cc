// A POSIX Node-API bridge shared by Node and Bun. No JS values cross threads.
#include <node_api.h>
#include <tailscale.h>
#include <dlfcn.h>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

#include <cerrno>
#include <cmath>
#include <cstring>
#include <limits>
#include <memory>
#include <map>
#include <set>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>
#ifdef __linux__
#include "child-watcher.h"
#endif

namespace {
#define TS_SYMBOLS(X) X(new) X(start) X(up) X(close) X(set_dir) X(set_hostname) \
    X(set_authkey) X(set_control_url) X(set_ephemeral) X(set_logfd) X(getips) \
    X(dial) X(listen) X(accept) X(getremoteaddr) X(loopback) X(status_json) X(errmsg)

struct API {
#define DECLARE(name) decltype(&tailscale_##name) ts_##name;
    TS_SYMBOLS(DECLARE)
#undef DECLARE
};
API api{};
std::once_flag initialized;
void* loadedLibrary{};
std::string loadedPath, incompatibleSymbol;

void check(napi_status result) {
    if (result != napi_ok) throw std::runtime_error("Node-API call failed");
}
std::string stringArg(napi_env env, napi_value value) {
    size_t size;
    check(napi_get_value_string_utf8(env, value, nullptr, 0, &size));
    std::string str(size, '\0');
    check(napi_get_value_string_utf8(env, value, str.data(), size + 1, &size));
    if (str.find('\0') != std::string::npos) throw std::invalid_argument("unexpected NUL in string");
    return str;
}
int intArg(napi_env env, napi_value value) {
    double n;
    check(napi_get_value_double(env, value, &n));
    if (std::trunc(n) != n || n < std::numeric_limits<int>::min() || n > std::numeric_limits<int>::max())
        throw std::invalid_argument("expected C int");
    return static_cast<int>(n);
}
napi_value jsString(napi_env env, const std::string& s) {
    napi_value out;
    check(napi_create_string_utf8(env, s.data(), s.size(), &out));
    return out;
}
napi_value jsError(napi_env env, const std::string& message) {
    napi_value error;
    check(napi_create_error(env, nullptr, jsString(env, message), &error));
    return error;
}

#ifdef __linux__
napi_value prepareChildWatcher(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 2;
        napi_value argv[2];
        check(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
        if (argc != 2) throw std::invalid_argument("expected main-thread status and libtailscale path");
        bool mainThread;
        check(napi_get_value_bool(env, argv[0], &mainThread));
        child_watcher::prepare(env, mainThread, stringArg(env, argv[1]));
        return nullptr;
    } catch (const std::exception& e) {
        napi_throw_error(env, nullptr, e.what());
        return nullptr;
    }
}
#endif

napi_value openLibrary(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 2;
        napi_value argv[2];
        check(napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr));
        if (!argc) throw std::invalid_argument("expected libtailscale path");
        bool requireChildWatcher = false;
        if (argc == 2) check(napi_get_value_bool(env, argv[1], &requireChildWatcher));
        const std::string path = stringArg(env, argv[0]);
        std::call_once(initialized, [&] {
            // Go shared objects own running threads and must remain loaded.
            loadedPath = path;
            loadedLibrary = dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL);
            if (!loadedLibrary) throw std::runtime_error(dlerror());
            API candidate{};
#define RESOLVE(name) \
            candidate.ts_##name = reinterpret_cast<decltype(api.ts_##name)>(dlsym(loadedLibrary, "tailscale_" #name)); \
            if (!candidate.ts_##name) { incompatibleSymbol = "tailscale_" #name; return; }
            TS_SYMBOLS(RESOLVE)
#undef RESOLVE
            api = candidate;
        });
        // A Go c-shared image may start runtime threads at dlopen(), even when
        // incompatible. Pin a single image and remember its ABI check result.
        if (!incompatibleSymbol.empty())
            throw std::runtime_error("libtailscale missing " + incompatibleSymbol + " in " + loadedPath +
                                     "; restart the process with a compatible library");
        if (path != loadedPath) {
            void* existing = dlopen(path.c_str(), RTLD_NOW | RTLD_NOLOAD);
            if (existing) dlclose(existing); // release only this NOLOAD reference
            if (existing != loadedLibrary)
                throw std::runtime_error("another libtailscale is already loaded from " + loadedPath);
        }
#ifdef __linux__
        if (requireChildWatcher) child_watcher::checkAlternateStack();
#endif
        return nullptr;
    } catch (const std::exception& e) {
        napi_throw_error(env, nullptr, e.what());
        return nullptr;
    }
}

struct Call {
    std::string op, first, second, text, proxy, local, error;
    int handle = -1, argument = 0, result = -1;
    // An unclaimed descriptor is closed if JS cannot receive the result.
    bool ownsResult = false;
    int waitFd = -1;
    napi_env env{};
    napi_ref callback{};
    std::thread worker;
    ~Call() {
        if (callback) napi_delete_reference(env, callback);
        if (ownsResult && result >= 0) ::close(result);
        if (waitFd >= 0) ::close(waitFd);
    }

    void execute() {
        int rc = 0;
        if (op == "new") result = api.ts_new();
        else if (op == "start") rc = api.ts_start(handle);
        else if (op == "up") rc = api.ts_up(handle);
        else if (op == "close") rc = api.ts_close(handle);
        else if (op == "dir") rc = api.ts_set_dir(handle, first.c_str());
        else if (op == "hostname") rc = api.ts_set_hostname(handle, first.c_str());
        else if (op == "authkey") rc = api.ts_set_authkey(handle, first.c_str());
        else if (op == "control_url") rc = api.ts_set_control_url(handle, first.c_str());
        else if (op == "ephemeral") rc = api.ts_set_ephemeral(handle, argument);
        else if (op == "logfd") {
            int fd = argument == -1 ? -1 : fcntl(argument, F_DUPFD_CLOEXEC, 3);
            if (argument != -1 && fd < 0) throw std::runtime_error(strerror(errno));
            rc = api.ts_set_logfd(handle, fd);
            if (rc && fd >= 0) ::close(fd);
        } else if (op == "listen" || op == "dial") {
            auto fn = op == "listen" ? api.ts_listen : api.ts_dial;
            rc = fn(handle, first.c_str(), second.c_str(), &result);
            ownsResult = rc == 0;
        } else if (op == "accept") {
            rc = api.ts_accept(handle, &result);
            ownsResult = rc == 0;
        } else if (op == "readable" || op == "waitReadable") {
            if (handle < 0) throw std::runtime_error(strerror(EBADF));
            pollfd descriptor{waitFd >= 0 ? waitFd : handle, POLLIN, 0};
            do { result = poll(&descriptor, 1, op == "waitReadable" ? -1 : 0); }
            while (result < 0 && errno == EINTR);
            if (result < 0 || (descriptor.revents & POLLNVAL))
                throw std::runtime_error(result < 0 ? strerror(errno) : "invalid listener descriptor");
        } else if (op == "remoteaddr" || op == "ips") {
            char buffer[256]{};
            rc = op == "remoteaddr" ? api.ts_getremoteaddr(handle, argument, buffer, sizeof(buffer))
                                    : api.ts_getips(handle, buffer, sizeof(buffer));
            if (!rc) text = buffer;
        } else if (op == "status") {
            char* out = nullptr;
            rc = api.ts_status_json(handle, &out);
            std::unique_ptr<char, decltype(&free)> storage(out, &free);
            if (!rc) {
                if (!out) throw std::runtime_error("missing status JSON");
                text = out;
            }
        } else if (op == "loopback") {
            char addr[256]{}, proxyOut[33]{}, localOut[33]{};
            rc = api.ts_loopback(handle, addr, sizeof(addr), proxyOut, localOut);
            if (!rc) { text = addr; proxy = proxyOut; local = localOut; }
        } else {
            throw std::invalid_argument("unknown libtailscale operation");
        }
        if (rc) {
            std::string detail;
            if (rc > 0) detail = strerror(rc);
            // accept/getremoteaddr take listener fds, not server handles.
            else if (op != "accept" && op != "remoteaddr" && op != "close") {
                std::vector<char> buffer(256);
                while (api.ts_errmsg(handle, buffer.data(), buffer.size()) == ERANGE)
                    buffer.resize(buffer.size() * 2);
                detail = buffer.data();
            }
            throw std::runtime_error(op + " failed" + (detail.empty() ? "" : ": " + detail));
        }
    }

    napi_value value(napi_env env) {
        napi_value out;
        if (op == "readable" || op == "waitReadable")
            check(napi_get_boolean(env, result > 0, &out));
        else if (op == "loopback") {
            check(napi_create_object(env, &out));
            check(napi_set_named_property(env, out, "address", jsString(env, text)));
            check(napi_set_named_property(env, out, "proxyCredential", jsString(env, proxy)));
            check(napi_set_named_property(env, out, "localAPICredential", jsString(env, local)));
        } else if (op == "ips" || op == "remoteaddr" || op == "status")
            out = jsString(env, text);
        else if (result >= 0)
            check(napi_create_int32(env, result, &out));
        else
            check(napi_get_undefined(env, &out));
        return out;
    }
};

// Each JavaScript environment owns its nodes and high-level listeners. Raw
// sync listen() and all adopted connection fds are transferred to the caller.
struct Environment {
    napi_threadsafe_function completions{};
    std::map<Call*, std::unique_ptr<Call>> jobs;
    std::set<int> servers, listeners;
    bool stopping = false; // accessed only on the environment thread

    void closeListener(int fd) {
        if (!listeners.erase(fd)) throw std::runtime_error("unknown or closed listener");
        int rc = shutdown(fd, SHUT_RDWR);
        int error = errno;
        ::close(fd);
        if (rc && error != ENOTCONN) throw std::runtime_error(strerror(error));
    }
};

void cleanup(void* data) {
    auto& state = *static_cast<Environment*>(data);
    state.stopping = true;
    for (int fd : state.listeners) {
        shutdown(fd, SHUT_RDWR);
        ::close(fd);
    }
    for (auto& [key, job] : state.jobs) {
        // Promise ownership stays in JS. Release the completion callback without
        // invoking JS once teardown starts, even if the native request is pending.
        napi_delete_reference(job->env, job->callback);
        job->callback = nullptr;
        // The duplicated fd cannot be reused until this job is destroyed.
        if (job->waitFd >= 0) shutdown(job->waitFd, SHUT_RDWR);
        if (job->op != "up" && job->op != "dial") job->worker.join();
        if (job->op == "close") state.servers.erase(job->handle);
    }
    // tsnet forbids close concurrent with start. Finite calls have finished
    // before this point; a pending registration or dial may require close.
    for (int server : state.servers) api.ts_close(server);
    for (auto& [key, job] : state.jobs) {
        if (job->worker.joinable()) job->worker.join();
    }
    // Pending callbacks may be discarded with a null env. The finalizer owns
    // their Call objects and closes every fd that never made it back to JS.
    napi_release_threadsafe_function(state.completions, napi_tsfn_abort);
}

void complete(napi_env env, napi_value, void* context, void* data) {
    if (!env) return;
    auto& state = *static_cast<Environment*>(context);
    if (state.stopping) return;
    auto job = std::move(state.jobs.at(static_cast<Call*>(data)));
    state.jobs.erase(job.get());
    job->worker.join();
    if (state.jobs.empty()) napi_unref_threadsafe_function(env, state.completions);
    if (job->op == "close") state.servers.erase(job->handle);
    napi_value callback, undef;
    // A terminating Worker may already forbid JS execution.
    if (napi_get_reference_value(env, job->callback, &callback) != napi_ok ||
        napi_get_undefined(env, &undef) != napi_ok) return;
    napi_value args[] = {undef, undef};
    try {
        if (job->error.empty()) {
            args[1] = job->value(env);
            if (job->op == "listen") state.listeners.insert(job->result);
        } else args[0] = jsError(env, job->error);
    } catch (const std::exception& error) {
        napi_value message;
        if (napi_create_string_utf8(env, error.what(), NAPI_AUTO_LENGTH, &message) != napi_ok ||
            napi_create_error(env, nullptr, message, &args[0]) != napi_ok) return;
    }
    if (napi_call_function(env, undef, callback, 2, args, nullptr) == napi_ok && args[0] == undef)
        job->ownsResult = false;
    else if (job->op == "listen") state.listeners.erase(job->result);
}

template<bool async>
napi_value invoke(napi_env env, napi_callback_info info) {
    try {
        size_t argc = 6;
        napi_value argv[6];
        void* context = nullptr;
        check(napi_get_cb_info(env, info, &argc, argv, nullptr, &context));
        if constexpr (async) {
            napi_valuetype type;
            if (!argc || napi_typeof(env, argv[--argc], &type) != napi_ok || type != napi_function)
                throw std::invalid_argument("expected completion callback");
        }
        auto& state = *static_cast<Environment*>(context);
        if (!argc || !api.ts_errmsg) throw std::invalid_argument("libtailscale is not loaded");
        auto job = std::make_unique<Call>();
        const auto& op = job->op = stringArg(env, argv[0]);
        size_t expected = 2;
        if (op == "new") expected = 1;
        else if (op == "dir" || op == "authkey" || op == "hostname" || op == "control_url" ||
                 op == "ephemeral" || op == "logfd" || op == "remoteaddr") expected = 3;
        else if (op == "listen" || op == "dial") expected = 4;
        if (argc != expected) throw std::invalid_argument("invalid argument count for " + op);
        if (argc >= 2) job->handle = intArg(env, argv[1]);
        if (argc >= 3) {
            if (op == "ephemeral" || op == "logfd" || op == "remoteaddr")
                job->argument = intArg(env, argv[2]);
            else job->first = stringArg(env, argv[2]);
        }
        if (argc == 4) job->second = stringArg(env, argv[3]);
        if (!async) {
            if (op == "closeListener") {
                state.closeListener(job->handle);
                return job->value(env);
            }
            if (op == "close") state.servers.erase(job->handle);
            job->execute();
            if (op == "new") state.servers.insert(job->result);
            auto result = job->value(env);
            job->ownsResult = false;
            return result;
        }
        if (op == "waitReadable") {
            // Dup before returning to JS. A closing listener wakes the poll
            // with shutdown; reuse of its original fd cannot redirect the wait.
            job->waitFd = fcntl(job->handle, F_DUPFD_CLOEXEC, 3);
            if (job->waitFd < 0) throw std::runtime_error(strerror(errno));
        }
        job->env = env;
        check(napi_create_reference(env, argv[argc], 1, &job->callback));
        Call* pending = job.get();
        state.jobs.emplace(pending, std::move(job));
        try {
            if (state.jobs.size() == 1) check(napi_ref_threadsafe_function(env, state.completions));
            pending->worker = std::thread([pending, tsfn = state.completions] {
                try { pending->execute(); }
                catch (const std::exception& e) { pending->error = e.what(); }
                napi_call_threadsafe_function(tsfn, pending, napi_tsfn_nonblocking);
            });
        } catch (...) {
            state.jobs.erase(pending);
            if (state.jobs.empty()) napi_unref_threadsafe_function(env, state.completions);
            throw;
        }
        return nullptr;
    } catch (const std::exception& e) {
        napi_throw_error(env, nullptr, e.what());
        return nullptr;
    }
}
} // namespace

NAPI_MODULE_INIT() {
    try {
        auto state = std::make_unique<Environment>();
        auto* context = state.get();
        // One queue per JS environment keeps its callbacks and native workers
        // alive until the cleanup hook has joined them. Hooks run in LIFO order.
        check(napi_create_threadsafe_function(env, nullptr, nullptr, jsString(env, "tailscale"),
            0, 1, context, [](napi_env, void* data, void*) { delete static_cast<Environment*>(data); },
            context, complete, &context->completions));
        state.release(); // owned by the queue's finalizer
        check(napi_add_env_cleanup_hook(env, cleanup, context));
        check(napi_unref_threadsafe_function(env, context->completions));
        napi_property_descriptor methods[] = {
#ifdef __linux__
            {"prepareChildWatcher", nullptr, prepareChildWatcher, nullptr, nullptr, nullptr, napi_default, nullptr},
#endif
            {"open", nullptr, openLibrary, nullptr, nullptr, nullptr, napi_default, nullptr},
            {"call", nullptr, invoke<false>, nullptr, nullptr, nullptr, napi_default, context},
            {"request", nullptr, invoke<true>, nullptr, nullptr, nullptr, napi_default, context},
        };
        check(napi_define_properties(env, exports, sizeof(methods) / sizeof(methods[0]), methods));
        return exports;
    } catch (const std::exception& error) {
        napi_throw_error(env, nullptr, error.what());
        return nullptr;
    }
}
