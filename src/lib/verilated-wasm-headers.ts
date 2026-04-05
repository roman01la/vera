/**
 * WASM-patched Verilator headers for threading support.
 *
 * When VL_THREADED=1, the standard verilated.h includes <mutex>, <thread>,
 * and <condition_variable> which don't work in WASM. These patched versions
 * replace std::mutex with atomics-based spinlocks and remove pthread deps.
 *
 * Written to the virtual FS by compiler.worker.ts, overriding the originals
 * from verilator-headers.json.
 */

/**
 * Patched verilated.h — replaces VerilatedMutex (std::mutex) with
 * an atomics-based spinlock using WASM wait/notify builtins.
 *
 * Only the VerilatedMutex and VerilatedLockGuard classes are replaced.
 * The rest of verilated.h is used from verilator-headers.json unchanged.
 *
 * This patch is applied by replacing lines 66-67 (#include <mutex>/<thread>)
 * and lines 203-229 (VerilatedMutex class) in the original header.
 */

/** Content to prepend before the mutex class — replaces <mutex>/<thread> includes */
export const VERILATED_H_MUTEX_INCLUDES = `
// WASM-patched: replace <mutex>/<thread> with atomics
#include <atomic>
`

/**
 * Replacement VerilatedMutex class using WASM atomics.
 * Must be ABI-compatible: same class name, same public methods.
 */
export const VERILATED_H_MUTEX_CLASS = `
/// Mutex, wrapped to allow -fthread_safety checks
/// WASM-patched: uses atomic spinlock + wasm wait/notify instead of std::mutex
class VL_CAPABILITY("mutex") VerilatedMutex final {
private:
    std::atomic<int32_t> m_locked{0};

public:
    VerilatedMutex() = default;
    ~VerilatedMutex() = default;
    VL_UNCOPYABLE(VerilatedMutex);
    const VerilatedMutex& operator!() const { return *this; }
    void lock() VL_ACQUIRE() VL_MT_SAFE {
        if (VL_LIKELY(try_lock())) return;
        for (int i = 0; i < VL_LOCK_SPINS; ++i) {
            if (VL_LIKELY(try_lock())) return;
            VL_CPU_RELAX();
        }
        // Blocking wait using WASM atomics
        while (!try_lock()) {
            __builtin_wasm_memory_atomic_wait32(
                reinterpret_cast<int32_t*>(&m_locked), 1, -1);
        }
    }
    void unlock() VL_RELEASE() VL_MT_SAFE {
        m_locked.store(0, std::memory_order_release);
        __builtin_wasm_memory_atomic_notify(
            reinterpret_cast<int32_t*>(&m_locked), 1);
    }
    bool try_lock() VL_TRY_ACQUIRE(true) VL_MT_SAFE {
        int32_t expected = 0;
        return m_locked.compare_exchange_strong(
            expected, 1, std::memory_order_acquire, std::memory_order_relaxed);
    }
};
`

/**
 * Patched verilated_threads.h — replaces std::condition_variable_any, std::thread,
 * pthread_t with WASM-compatible alternatives.
 *
 * The VlMTaskVertex class works as-is (uses std::atomic).
 * VlWorkerThread and VlThreadPool are rewritten to use WASM task slots.
 */
export const VERILATED_THREADS_H_WASM = `// -*- mode: C++; c-file-style: "cc-mode" -*-
// WASM-patched verilated_threads.h
// Replaces pthreads/condition_variable with WASM atomics wait/notify

#ifndef VERILATOR_VERILATED_THREADS_H_
#define VERILATOR_VERILATED_THREADS_H_

#include "verilatedos.h"
#include "verilated.h"

#include <atomic>
#include <vector>
#include <stack>
#include <set>
#include <cstdint>

class VlExecutionProfiler;
class VlThreadPool;

using VlSelfP = void*;
using VlExecFnp = void (*)(VlSelfP, bool);

//=============================================================================
// VlMTaskVertex — tracks dependencies for a single MTask
// Uses std::atomic which works natively in WASM with -matomics

class VlMTaskVertex final {
    static std::atomic<uint64_t> s_yields;
    std::atomic<uint32_t> m_upstreamDepsDone;
    const uint32_t m_upstreamDepCount;

public:
    explicit VlMTaskVertex(uint32_t upstreamDepCount);
    ~VlMTaskVertex() = default;

    static uint64_t yields() { return s_yields; }
    static void yieldThread() {
        ++s_yields;
        // WASM yield: brief atomic wait with timeout=0 (returns immediately but yields to scheduler)
        static std::atomic<int32_t> s_yield_addr{0};
        __builtin_wasm_memory_atomic_wait32(
            reinterpret_cast<int32_t*>(&s_yield_addr), 0, 1);
    }

    bool signalUpstreamDone(bool evenCycle) {
        if (evenCycle) {
            const uint32_t upstreamDepsDone
                = 1 + m_upstreamDepsDone.fetch_add(1, std::memory_order_release);
            assert(upstreamDepsDone <= m_upstreamDepCount);
            return (upstreamDepsDone == m_upstreamDepCount);
        }
        const uint32_t upstreamDepsDone_prev
            = m_upstreamDepsDone.fetch_sub(1, std::memory_order_release);
        assert(upstreamDepsDone_prev > 0);
        return (upstreamDepsDone_prev == 1);
    }
    bool areUpstreamDepsDone(bool evenCycle) const {
        const uint32_t target = evenCycle ? m_upstreamDepCount : 0;
        return m_upstreamDepsDone.load(std::memory_order_acquire) == target;
    }
    void waitUntilUpstreamDone(bool evenCycle) const {
        unsigned ct = 0;
        while (VL_UNLIKELY(!areUpstreamDepsDone(evenCycle))) {
            VL_CPU_RELAX();
            ++ct;
            if (VL_UNLIKELY(ct > VL_LOCK_SPINS)) {
                ct = 0;
                yieldThread();
            }
        }
    }
};

//=============================================================================
// WASM task slot — shared-memory protocol for dispatching tasks to workers

#define VL_MAX_WASM_THREADS 16

struct VlWasmTaskSlot {
    std::atomic<uint32_t> status{0};  // 0=idle, 1=has_task, 2=shutdown
    VlExecFnp fnp{nullptr};
    VlSelfP selfp{nullptr};
    bool evenCycle{false};
    uint8_t _pad[3];
};

// Global task slots and worker count — shared across all WASM instances via shared memory
extern VlWasmTaskSlot g_wasmTaskSlots[VL_MAX_WASM_THREADS];
extern uint32_t g_wasmNumWorkers;
extern VerilatedContext* g_wasmWorkerContext;

//=============================================================================
// VlWorkerThread — WASM version
// Does NOT create threads — JS Web Workers call wasm_thread_entry() instead

class VlWorkerThread final {
    friend class VlThreadPool;

    struct ExecRec final {
        VlExecFnp m_fnp = nullptr;
        VlSelfP m_selfp = nullptr;
        bool m_evenCycle = false;
        ExecRec() = default;
        ExecRec(VlExecFnp fnp, VlSelfP selfp, bool evenCycle)
            : m_fnp{fnp}, m_selfp{selfp}, m_evenCycle{evenCycle} {}
    };

    // The worker's slot index in g_wasmTaskSlots
    uint32_t m_slotIndex;
    VerilatedContext* const m_contextp;
    // Compatibility members (unused in WASM but referenced by generated code)
    mutable VerilatedMutex m_mutex;
    std::atomic<size_t> m_ready_size{0};

    static void* start(void*);
    void main();

    VL_UNCOPYABLE(VlWorkerThread);

public:
    explicit VlWorkerThread(VerilatedContext* contextp, uint32_t slotIndex);
    ~VlWorkerThread();

    template <bool N_SpinWait>
    void dequeWork(ExecRec* workp) VL_MT_SAFE_EXCLUDES(m_mutex) {
        // In WASM, workers use wasm_thread_entry() directly.
        // This is only called from the worker loop, not from JS.
        VlWasmTaskSlot& slot = g_wasmTaskSlots[m_slotIndex];

        if VL_CONSTEXPR_CXX17 (N_SpinWait) {
            for (unsigned i = 0; i < VL_LOCK_SPINS; ++i) {
                if (VL_LIKELY(slot.status.load(std::memory_order_relaxed) != 0)) break;
                VL_CPU_RELAX();
            }
        }

        // Wait for task
        while (slot.status.load(std::memory_order_acquire) == 0) {
            __builtin_wasm_memory_atomic_wait32(
                reinterpret_cast<int32_t*>(&slot.status), 0, -1);
        }

        workp->m_fnp = slot.fnp;
        workp->m_selfp = slot.selfp;
        workp->m_evenCycle = slot.evenCycle;
    }

    void addTask(VlExecFnp fnp, VlSelfP selfp, bool evenCycle = false)
        VL_MT_SAFE_EXCLUDES(m_mutex) {
        VlWasmTaskSlot& slot = g_wasmTaskSlots[m_slotIndex];

        // Wait for slot to be idle
        while (slot.status.load(std::memory_order_acquire) != 0) {
            __builtin_wasm_memory_atomic_wait32(
                reinterpret_cast<int32_t*>(&slot.status),
                static_cast<int32_t>(slot.status.load(std::memory_order_relaxed)), -1);
        }

        // Write task
        slot.fnp = fnp;
        slot.selfp = selfp;
        slot.evenCycle = evenCycle;

        // Signal: has_task
        slot.status.store(1, std::memory_order_release);
        __builtin_wasm_memory_atomic_notify(
            reinterpret_cast<int32_t*>(&slot.status), 1);
    }

    void shutdown();
    void wait();
};

//=============================================================================
// VlThreadPool — WASM version

class VlThreadPool final : public VerilatedVirtualBase {
    std::vector<VlWorkerThread*> m_workers;
    mutable VerilatedMutex m_mutex;
    std::stack<size_t> m_unassignedWorkers VL_GUARDED_BY(m_mutex);
    std::atomic<unsigned> m_assignedTasks{0};
    std::string m_numaStatus;

public:
    VlThreadPool(VerilatedContext* contextp, unsigned nThreads);
    ~VlThreadPool() override;

    size_t assignWorkerIndex() {
        const VerilatedLockGuard lock{m_mutex};
        assert(!m_unassignedWorkers.empty());
        const size_t index = m_unassignedWorkers.top();
        m_unassignedWorkers.pop();
        return index;
    }
    void freeWorkerIndexes(std::vector<size_t>& indexes) {
        const VerilatedLockGuard lock{m_mutex};
        for (const size_t index : indexes) m_unassignedWorkers.push(index);
        indexes.clear();
    }
    unsigned assignTaskIndex() { return m_assignedTasks++; }
    int numThreads() const { return static_cast<int>(m_workers.size()); }
    std::string numaStatus() const { return m_numaStatus; }
    VlWorkerThread* workerp(int index) {
        if (index < 0 || index >= static_cast<int>(m_workers.size())) {
            printf("[threading] workerp(%d) FAIL: m_workers.size()=%zu\\n", index, m_workers.size());
        }
        assert(index >= 0);
        assert(index < static_cast<int>(m_workers.size()));
        return m_workers[index];
    }

private:
    VL_UNCOPYABLE(VlThreadPool);
};

#endif
`

/**
 * Patched verilated_config.h for threaded WASM builds.
 */
export const VERILATED_CONFIG_H_THREADED = `#ifndef VERILATED_CONFIG_H_
#define VERILATED_CONFIG_H_
#define VERILATOR_PRODUCT "Verilator"
#define VERILATOR_VERSION "5.046"
#define VERILATOR_VERSION_INTEGER 5046000
#define VL_THREADED 1
#define VL_DEBUG 0
#define VL_COVERAGE 0
#endif
`
