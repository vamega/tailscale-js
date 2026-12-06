// A test-only native addon. Instrumented access to the allocator's right
// redzone must produce the requested ASan diagnostic under Bun.
#include <node_api.h>
#include <cstdlib>

NAPI_MODULE_INIT() {
    volatile size_t size = 73;
    auto* memory = static_cast<volatile char*>(std::malloc(size));
    if (!memory) std::abort();
    memory[size] = 'x';
    return exports;
}
