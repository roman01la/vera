/**
 * WASM-native Verilator thread pool implementation.
 *
 * Implements the classes declared in the WASM-patched verilated_threads.h
 * (see verilated-wasm-headers.ts). Must match the header's class layouts exactly.
 */

export const VERILATED_THREADS_WASM_CPP = `
// verilated_threads_wasm.cpp — WASM atomics-based thread pool for Verilator
// Implements classes from the WASM-patched verilated_threads.h

#include "verilatedos.h"
#include "verilated.h"
#include "verilated_threads.h"

#include <cstdio>
#include <cstring>

//=============================================================================
// Globals declared extern in verilated_threads.h

std::atomic<uint64_t> VlMTaskVertex::s_yields;

VlWasmTaskSlot g_wasmTaskSlots[VL_MAX_WASM_THREADS];
uint32_t g_wasmNumWorkers = 0;
VerilatedContext* g_wasmWorkerContext = nullptr;

//=============================================================================
// VlMTaskVertex

VlMTaskVertex::VlMTaskVertex(uint32_t upstreamDepCount)
    : m_upstreamDepsDone{0}
    , m_upstreamDepCount{upstreamDepCount} {}

//=============================================================================
// VlWorkerThread

VlWorkerThread::VlWorkerThread(VerilatedContext* contextp, uint32_t slotIndex)
    : m_slotIndex{slotIndex}
    , m_contextp{contextp} {}

VlWorkerThread::~VlWorkerThread() {}

// addTask is INLINE in the header — no out-of-line definition needed

void VlWorkerThread::shutdown() {
    VlWasmTaskSlot& slot = g_wasmTaskSlots[m_slotIndex];
    slot.status.store(2, std::memory_order_release);
    __builtin_wasm_memory_atomic_notify(
        reinterpret_cast<int32_t*>(&slot.status), 1);
}

void VlWorkerThread::wait() {
    VlWasmTaskSlot& slot = g_wasmTaskSlots[m_slotIndex];
    uint32_t st;
    while ((st = slot.status.load(std::memory_order_acquire)) == 1) {
        __builtin_wasm_memory_atomic_wait32(
            reinterpret_cast<int32_t*>(&slot.status), 1, 1000000);
    }
}

void VlWorkerThread::main() {}
void* VlWorkerThread::start(void*) { return nullptr; }

//=============================================================================
// VlThreadPool

VlThreadPool::VlThreadPool(VerilatedContext* contextp, unsigned nThreads) {
    g_wasmWorkerContext = contextp;
    if (nThreads > VL_MAX_WASM_THREADS) nThreads = VL_MAX_WASM_THREADS;
    g_wasmNumWorkers = nThreads;

    for (unsigned i = 0; i < nThreads; ++i) {
        g_wasmTaskSlots[i].status.store(0, std::memory_order_relaxed);
        g_wasmTaskSlots[i].fnp = nullptr;
        g_wasmTaskSlots[i].selfp = nullptr;
        g_wasmTaskSlots[i].evenCycle = false;
        m_workers.push_back(new VlWorkerThread{contextp, i});
        m_unassignedWorkers.push(i);
    }
}

VlThreadPool::~VlThreadPool() {
    for (unsigned i = 0; i < g_wasmNumWorkers; ++i) {
        g_wasmTaskSlots[i].status.store(2, std::memory_order_release);
        __builtin_wasm_memory_atomic_notify(
            reinterpret_cast<int32_t*>(&g_wasmTaskSlots[i].status), 1);
    }
    for (auto& w : m_workers) delete w;
}

//=============================================================================
// Exported entry points for JavaScript Web Workers

extern "C" {

__attribute__((visibility("default"))) __attribute__((used))
uint32_t wasm_get_thread_count() {
    return g_wasmNumWorkers;
}

// Debug: return addresses and state of task slots
__attribute__((visibility("default"))) __attribute__((used))
uint32_t wasm_debug_slot_addr() {
    return reinterpret_cast<uint32_t>(&g_wasmTaskSlots[0]);
}

__attribute__((visibility("default"))) __attribute__((used))
uint32_t wasm_debug_slot_status(uint32_t idx) {
    if (idx >= VL_MAX_WASM_THREADS) return 0xDEAD;
    return g_wasmTaskSlots[idx].status.load(std::memory_order_relaxed);
}

__attribute__((visibility("default"))) __attribute__((used))
uint32_t wasm_debug_num_workers() {
    return g_wasmNumWorkers;
}

__attribute__((visibility("default"))) __attribute__((used))
void wasm_thread_entry(uint32_t threadId) {
    if (threadId >= VL_MAX_WASM_THREADS) return;

    if (g_wasmWorkerContext) {
        Verilated::threadContextp(g_wasmWorkerContext);
    }

    VlWasmTaskSlot& slot = g_wasmTaskSlots[threadId];

    while (true) {
        // Wait for a task (status != 0)
        while (slot.status.load(std::memory_order_acquire) == 0) {
            __builtin_wasm_memory_atomic_wait32(
                reinterpret_cast<int32_t*>(&slot.status), 0, -1);
        }

        uint32_t status = slot.status.load(std::memory_order_acquire);

        if (status == 2) return;  // Shutdown

        if (status == 1 && slot.fnp) {
            slot.fnp(slot.selfp, slot.evenCycle);
        }

        // Mark done
        slot.status.store(0, std::memory_order_release);
        __builtin_wasm_memory_atomic_notify(
            reinterpret_cast<int32_t*>(&slot.status), 1);
    }
}

}  // extern "C"
`
