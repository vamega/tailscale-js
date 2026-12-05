// Positive control for the instrumented Node process. The runner requires
// LeakSanitizer to identify this exact allocation and exit with its test code.
#include <node_api.h>
#include <cstdlib>

NAPI_MODULE_INIT() {
    auto* memory = static_cast<volatile char*>(std::malloc(73));
    if (!memory) std::abort();
    *memory = 'x';
    return exports;
}
