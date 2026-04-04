// Stubs for functions not available in Emscripten's libc.
// Verilator's verilatedos_c.h references pthread_getaffinity_np when
// CPU_ZERO is defined (which Emscripten's pthread.h does provide),
// but Emscripten doesn't implement the actual function.

#ifdef __EMSCRIPTEN__

#include <pthread.h>
#include <cerrno>

extern "C" {

// Stub: always return ENOSYS (function not implemented).
// This causes Verilator to fall back to std::thread::hardware_concurrency().
int pthread_getaffinity_np(pthread_t, size_t, cpu_set_t*) {
    return ENOSYS;
}

}

#endif
