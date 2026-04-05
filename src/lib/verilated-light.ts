/**
 * Minimal Verilator runtime for WASM simulation.
 *
 * Replaces verilated.cpp with only the symbols that aren't already
 * inline in the headers. Eliminates iostream, threading, and C++
 * exception dependencies.
 */

export const VERILATED_LIGHT_CPP = `
// verilated_light.cpp — minimal runtime for WASM
#include <cstdlib>
#include <cstring>
#include <cstdio>
#include <cstdarg>
#include <string>

#include "verilated_config.h"
#include "verilatedos.h"

// Forward declares to avoid pulling in full headers
class VerilatedContextImpData {};

// Include main headers
#include "verilated.h"
#include "verilated_syms.h"

// ── Static member definitions ────────────────────────────────────
// These are declared in Verilated class but need out-of-line definitions.

VerilatedContext* Verilated::s_lastContextp = nullptr;
thread_local Verilated::ThreadLocal Verilated::t_s;

// ── VerilatedContext ─────────────────────────────────────────────

VerilatedContext::VerilatedContext()
    : m_impdatap{std::unique_ptr<VerilatedContextImpData>(new VerilatedContextImpData)} {
    Verilated::lastContextp(this);
    Verilated::threadContextp(this);
}

VerilatedContext::~VerilatedContext() {}

void VerilatedContext::gotFinish(bool flag) VL_MT_SAFE { m_s.m_gotFinish = flag; }
void VerilatedContext::addModel(const VerilatedModel*) {}
#if !VL_THREADED
void VerilatedContext::prepareClone() {}
#endif

// ── VerilatedModel ───────────────────────────────────────────────

VerilatedModel::VerilatedModel(VerilatedContext& context)
    : m_context{context} {}

// ── Verilated non-inline methods ─────────────────────────────────

const char* Verilated::productName() VL_PURE { return VERILATOR_PRODUCT; }
const char* Verilated::productVersion() VL_PURE { return VERILATOR_VERSION; }
void Verilated::runFlushCallbacks() VL_MT_SAFE {}
void Verilated::runExitCallbacks() VL_MT_SAFE {}

// ── Error handling (printf-based, no exceptions) ─────────────────

void VL_PRINTF_MT(const char* formatp, ...) VL_MT_SAFE {
    va_list ap; va_start(ap, formatp); vprintf(formatp, ap); va_end(ap);
}
void VL_DBG_MSGF(const char*, ...) VL_MT_SAFE {}

void vl_fatal(const char* filename, int linenum, const char* hier, const char* msg) VL_MT_SAFE {
    printf("[FATAL] %s:%d %s: %s\\n", filename, linenum, hier ? hier : "", msg ? msg : "");
}
#ifndef VL_USER_STOP_MAYBE
void vl_stop_maybe(const char* filename, int linenum, const char* hier, bool maybe) VL_MT_SAFE {
    if (maybe) return;
    Verilated::threadContextp()->gotFinish(true);
}
#endif
#ifndef VL_USER_FINISH_MAYBE
void vl_finish_maybe(const char*, int, const char*, bool maybe) VL_MT_SAFE {
    if (maybe) return;
    Verilated::threadContextp()->gotFinish(true);
}
#endif

// ── String formatting ────────────────────────────────────────────

std::string _vl_string_vprintf(const char* formatp, va_list ap) VL_MT_SAFE {
    char buf[4096];
    vsnprintf(buf, sizeof(buf), formatp, ap);
    return std::string(buf);
}

// ── VlRNG ────────────────────────────────────────────────────────

uint64_t VlRNG::rand64() VL_MT_UNSAFE {
    m_state[0] ^= m_state[0] << 13;
    m_state[0] ^= m_state[0] >> 7;
    m_state[0] ^= m_state[0] << 17;
    return m_state[0];
}

// ── Scoped random reset (used by generated code for signal init) ──

IData VL_SCOPED_RAND_RESET_I(int bits, uint64_t, uint64_t) VL_MT_SAFE { return 0; }
QData VL_SCOPED_RAND_RESET_Q(int bits, uint64_t, uint64_t) VL_MT_SAFE { return 0; }
WDataOutP VL_SCOPED_RAND_RESET_W(int obits, WDataOutP outwp, uint64_t, uint64_t) VL_MT_SAFE {
    for (int i = 0; i < VL_WORDS_I(obits); ++i) outwp[i] = 0;
    return outwp;
}
WDataOutP VL_RAND_RESET_W(int obits, WDataOutP outwp) VL_MT_SAFE {
    for (int i = 0; i < VL_WORDS_I(obits); ++i) outwp[i] = 0;
    return outwp;
}
WDataOutP VL_ZERO_RESET_W(int obits, WDataOutP outwp) VL_MT_SAFE {
    for (int i = 0; i < VL_WORDS_I(obits); ++i) outwp[i] = 0;
    return outwp;
}

// ── VerilatedSyms ────────────────────────────────────────────────

VerilatedSyms::VerilatedSyms(VerilatedContext* contextp)
    : _vm_contextp__{contextp ? contextp : Verilated::threadContextp()}
    , __Vm_evalMsgQp{nullptr} {}

VerilatedSyms::~VerilatedSyms() {}

// ── VerilatedScope ───────────────────────────────────────────────

VerilatedScope::~VerilatedScope() {
    if (m_callbacksp) { delete[] m_callbacksp; m_callbacksp = nullptr; }
}

// ── Hash function ────────────────────────────────────────────────

uint64_t VL_MURMUR64_HASH(const char* key) VL_PURE {
    uint64_t h = 0xcbf29ce484222325ULL;
    for (const char* p = key; *p; ++p) {
        h ^= static_cast<uint64_t>(*p);
        h *= 0x100000001b3ULL;
    }
    return h;
}

// ── Hot-path stubs (called every sim cycle — MUST be in WASM, not JS) ──

// VlDeleter::deleteAll — called every eval cycle, no-op in single-threaded WASM
void VlDeleter::deleteAll() VL_MT_SAFE {}

// endOfEval is called after every eval cycle in Verilated generated code
void Verilated::endOfEval(VerilatedEvalMsgQueue*) VL_MT_SAFE {}

// stackCheck — monitors stack depth, no-op in WASM (stack overflow traps natively)
void Verilated::stackCheck(uint64_t) VL_MT_SAFE {}

// overWidthError — diagnostic for signal width mismatches (declared noreturn)
void Verilated::overWidthError(const char* sigName) VL_MT_SAFE {
    vl_fatal(__FILE__, __LINE__, "", sigName);
    __builtin_unreachable();
}

// ── VerilatedContext methods ─────────────────────────────────────

void VerilatedContext::timeunit(int) VL_MT_SAFE {}
void VerilatedContext::executingFinal(bool) VL_MT_SAFE {}
void VerilatedContext::threads(unsigned n) VL_MT_SAFE {
    if (n == 0) return;
    m_threads = n;
}

VerilatedContext::Serialized::Serialized() {}

#if VL_THREADED
#include "verilated_threads.h"
// threadPoolp creates/returns the thread pool for multi-threaded simulation
VerilatedVirtualBase* VerilatedContext::threadPoolp() {
    printf("[threading] threadPoolp: m_threads=%u, pool=%p\\n", m_threads, m_threadPool.get());
    if (m_threads == 1) return nullptr;
    if (!m_threadPool) {
        printf("[threading] Creating VlThreadPool with %u workers\\n", m_threads - 1);
        m_threadPool.reset(new VlThreadPool{this, m_threads - 1});
    }
    return m_threadPool.get();
}
void VerilatedContext::prepareClone() { delete m_threadPool.release(); }
VerilatedVirtualBase* VerilatedContext::threadPoolpOnClone() {
    if (VL_UNLIKELY(m_threadPool)) (void)m_threadPool.release();
    m_threadPool = std::unique_ptr<VlThreadPool>(new VlThreadPool{this, m_threads - 1});
    return m_threadPool.get();
}

void Verilated::endOfThreadMTaskGuts(VerilatedEvalMsgQueue*) VL_MT_SAFE {}
#endif

// ── VerilatedModel methods ──────────────────────────────────────

std::unique_ptr<VerilatedTraceConfig> VerilatedModel::traceConfig() const { return nullptr; }

// ── OS stubs ────────────────────────────────────────────────────

namespace VlOs {
    unsigned getProcessDefaultParallelism() { return 1; }
}

// ── Thread pool stub (only for single-threaded builds) ──────────

#if !VL_THREADED
extern "C" {
    void _ZN12VlThreadPoolC1EP16VerilatedContextj(void*, unsigned int) {}
    void _ZN12VlThreadPoolC2EP16VerilatedContextj(void*, unsigned int) {}
    void _ZN12VlThreadPoolD1Ev(void*) {}
    void _ZN12VlThreadPoolD2Ev(void*) {}
    void _ZN12VlThreadPoolD0Ev(void*) {}
}
#endif
#include <pthread.h>
#include <sched.h>
extern "C" {
    int pthread_getaffinity_np(pthread_t, size_t, cpu_set_t*) { return -1; }
}
`
