/**
 * WASM-native Verilator thread pool implementation.
 *
 * Replaces verilated_threads.cpp with an implementation that uses:
 * - WASM atomics (i32.atomic.wait / i32.atomic.notify) instead of std::mutex / condition_variable
 * - Exported entry points instead of pthread_create / std::thread
 * - Shared WebAssembly.Memory instead of shared process memory
 *
 * Architecture:
 *   Main thread (simulation.worker.ts)
 *     │
 *     ├─ instantiates WASM with shared memory
 *     ├─ calls sim_init() → VlThreadPool constructor
 *     │   └─ sets up shared state in WASM memory (task queues, atomics)
 *     │   └─ returns N (number of workers needed)
 *     │
 *     ├─ JS spawns N Web Workers, each:
 *     │   └─ instantiates same WASM with same shared memory
 *     │   └─ calls wasm_thread_entry(thread_id) which enters the worker loop
 *     │
 *     └─ calls sim_eval() → model distributes MTasks via VlThreadPool
 *         └─ main thread runs MTask 0
 *         └─ workers pick up MTasks 1..N from shared queue
 *         └─ all synchronize via atomics before eval returns
 *
 * Synchronization uses a simple shared-memory protocol:
 *   - Task slots: array of {function_ptr, self_ptr, even_cycle, status} in shared memory
 *   - Status: 0=empty, 1=ready, 2=running, 3=done
 *   - Workers spin-wait on their task slot, then execute, then mark done
 *   - Main thread sets task slots and waits for all to be done
 */

export const VERILATED_THREADS_WASM_CPP = `
// verilated_threads_wasm.cpp — WASM atomics-based thread pool for Verilator
//
// This replaces verilated_threads.cpp for WASM targets.
// Uses __builtin_wasm_memory_atomic_wait32/notify instead of pthreads.

#include "verilatedos.h"
#include "verilated.h"
#include "verilated_threads.h"

#include <cstdio>
#include <cstring>
#include <atomic>

//=============================================================================
// Globals

std::atomic<uint64_t> VlMTaskVertex::s_yields;

//=============================================================================
// VlMTaskVertex

VlMTaskVertex::VlMTaskVertex(uint32_t upstreamDepCount)
    : m_upstreamDepsDone{0}
    , m_upstreamDepCount{upstreamDepCount} {}

//=============================================================================
// WASM Thread Synchronization
//
// We use a simple shared-memory task queue. Each worker thread has a slot:
//
//   struct TaskSlot {
//     atomic<uint32_t> status;    // 0=idle, 1=has_task, 2=shutdown
//     VlExecFnp fnp;             // function pointer
//     VlSelfP selfp;             // argument
//     bool evenCycle;
//   };
//
// Protocol:
//   Main thread: writes fnp/selfp/evenCycle, then sets status=1, then notifies
//   Worker: waits on status, reads task, executes, sets status=0, notifies back
//   Shutdown: main sets status=2, worker exits

#define MAX_WASM_THREADS 16

// Shared state for worker coordination
struct WasmTaskSlot {
    std::atomic<uint32_t> status{0};   // 0=idle, 1=has_task, 2=shutdown
    VlExecFnp fnp{nullptr};
    VlSelfP selfp{nullptr};
    bool evenCycle{false};
    uint8_t _pad[3];  // alignment
};

static WasmTaskSlot s_taskSlots[MAX_WASM_THREADS];
static uint32_t s_numWorkers = 0;
static VerilatedContext* s_workerContext = nullptr;

//=============================================================================
// VlWorkerThread — WASM implementation

// Map from VlWorkerThread* to its task slot index
static uint32_t s_workerSlotIndex[MAX_WASM_THREADS];

VlWorkerThread::VlWorkerThread(VerilatedContext* contextp)
    : m_ready_size{0}
    , m_contextp{contextp} {
    // In WASM, we don't create threads here.
    // JS will call wasm_thread_entry() from a Web Worker.
}

VlWorkerThread::~VlWorkerThread() {}

void VlWorkerThread::shutdown() {
    // Find our slot index and set shutdown
    for (unsigned i = 0; i < s_numWorkers; ++i) {
        if (s_workerSlotIndex[i] == static_cast<uint32_t>(reinterpret_cast<uintptr_t>(this) & 0xFFFFFFFF)) {
            s_taskSlots[i].status.store(2, std::memory_order_release);
            __builtin_wasm_memory_atomic_notify(
                reinterpret_cast<int32_t*>(&s_taskSlots[i].status), 1);
            return;
        }
    }
}

void VlWorkerThread::wait() {
    // Find our slot and wait for it to be idle
    for (unsigned i = 0; i < s_numWorkers; ++i) {
        if (s_workerSlotIndex[i] == static_cast<uint32_t>(reinterpret_cast<uintptr_t>(this) & 0xFFFFFFFF)) {
            uint32_t st;
            while ((st = s_taskSlots[i].status.load(std::memory_order_acquire)) == 1) {
                __builtin_wasm_memory_atomic_wait32(
                    reinterpret_cast<int32_t*>(&s_taskSlots[i].status), 1, 1000000);
            }
            return;
        }
    }
}

void VlWorkerThread::main() {}
void* VlWorkerThread::start(void* argp) { return nullptr; }

void VlWorkerThread::addTask(VlExecFnp fnp, VlSelfP selfp, bool evenCycle) {
    // Dispatch via task slot — this is called by Verilator-generated code
    for (unsigned i = 0; i < s_numWorkers; ++i) {
        if (s_workerSlotIndex[i] == static_cast<uint32_t>(reinterpret_cast<uintptr_t>(this) & 0xFFFFFFFF)) {
            WasmTaskSlot& slot = s_taskSlots[i];
            // Wait for slot to be idle
            uint32_t st;
            while ((st = slot.status.load(std::memory_order_acquire)) != 0) {
                if (st == 2) return;
                __builtin_wasm_memory_atomic_wait32(
                    reinterpret_cast<int32_t*>(&slot.status), st, 1000000);
            }
            slot.fnp = fnp;
            slot.selfp = selfp;
            slot.evenCycle = evenCycle;
            slot.status.store(1, std::memory_order_release);
            __builtin_wasm_memory_atomic_notify(
                reinterpret_cast<int32_t*>(&slot.status), 1);
            return;
        }
    }
}

//=============================================================================
// VlThreadPool — WASM implementation

VlThreadPool::VlThreadPool(VerilatedContext* contextp, unsigned nThreads) {
    s_workerContext = contextp;
    if (nThreads > MAX_WASM_THREADS) nThreads = MAX_WASM_THREADS;
    s_numWorkers = nThreads;

    // Initialize task slots
    for (unsigned i = 0; i < nThreads; ++i) {
        s_taskSlots[i].status.store(0, std::memory_order_relaxed);
        s_taskSlots[i].fnp = nullptr;
        s_taskSlots[i].selfp = nullptr;
        s_taskSlots[i].evenCycle = false;
        // Create worker object (no actual thread — JS handles that)
        VlWorkerThread* w = new VlWorkerThread{contextp};
        m_workers.push_back(w);
        s_workerSlotIndex[i] = static_cast<uint32_t>(reinterpret_cast<uintptr_t>(w) & 0xFFFFFFFF);
        m_unassignedWorkers.push(i);
    }
}

VlThreadPool::~VlThreadPool() {
    // Signal all workers to shutdown
    for (unsigned i = 0; i < s_numWorkers; ++i) {
        s_taskSlots[i].status.store(2, std::memory_order_release);  // 2 = shutdown
        __builtin_wasm_memory_atomic_notify(
            reinterpret_cast<int32_t*>(&s_taskSlots[i].status), 1);
    }
    for (auto& w : m_workers) delete w;
}

// Public API used by generated Verilator code
VlWorkerThread* VlThreadPool::workerp(size_t index) {
    return m_workers[index];
}

// Assign a worker for a task
size_t VlThreadPool::assignWorker(unsigned taskId) {
    const VerilatedLockGuard lock{m_mutex};
    if (m_unassignedWorkers.empty()) {
        // Round-robin if all workers are assigned
        return taskId % m_workers.size();
    }
    const size_t idx = m_unassignedWorkers.top();
    m_unassignedWorkers.pop();
    return idx;
}

void VlThreadPool::unassignWorker(size_t index) {
    const VerilatedLockGuard lock{m_mutex};
    m_unassignedWorkers.push(index);
}

// Workaround: since we can't use the full VlWorkerThread task queue
// mechanism (it relies on condition_variable which doesn't work in WASM),
// we use the simpler task slot mechanism for direct dispatch.
void VlThreadPool::addTaskToWorker(size_t workerIdx, VlExecFnp fnp, VlSelfP selfp, bool evenCycle) {
    WasmTaskSlot& slot = s_taskSlots[workerIdx];

    // Wait for slot to be idle (spin)
    uint32_t st;
    while ((st = slot.status.load(std::memory_order_acquire)) != 0) {
        if (st == 2) return;  // Worker shutting down, bail out
        __builtin_wasm_memory_atomic_wait32(
            reinterpret_cast<int32_t*>(&slot.status), st, 1000000);  // Wait with 1ms timeout
    }

    // Write task data
    slot.fnp = fnp;
    slot.selfp = selfp;
    slot.evenCycle = evenCycle;

    // Signal: set status=1 (has_task) and notify
    slot.status.store(1, std::memory_order_release);
    __builtin_wasm_memory_atomic_notify(
        reinterpret_cast<int32_t*>(&slot.status), 1);
}

void VlThreadPool::waitAllDone() {
    // Wait for all worker slots to return to idle
    for (unsigned i = 0; i < s_numWorkers; ++i) {
        uint32_t st;
        while ((st = s_taskSlots[i].status.load(std::memory_order_acquire)) == 1) {
            __builtin_wasm_memory_atomic_wait32(
                reinterpret_cast<int32_t*>(&s_taskSlots[i].status), 1, 1000000);  // 1ms timeout
        }
    }
}

//=============================================================================
// Exported entry points for JavaScript Web Workers

extern "C" {

// Called by JS to get the number of worker threads needed
__attribute__((visibility("default"))) __attribute__((used))
uint32_t wasm_get_thread_count() {
    return s_numWorkers;
}

// Called by each Web Worker after instantiating WASM with shared memory.
// Enters the worker loop: waits for tasks, executes them, repeats.
// Returns when shutdown signal (status=2) is received.
__attribute__((visibility("default"))) __attribute__((used))
void wasm_thread_entry(uint32_t threadId) {
    if (threadId >= MAX_WASM_THREADS) return;

    // Set thread context for this worker
    if (s_workerContext) {
        Verilated::threadContextp(s_workerContext);
    }

    WasmTaskSlot& slot = s_taskSlots[threadId];

    while (true) {
        // Wait for a task (status != 0)
        while (slot.status.load(std::memory_order_acquire) == 0) {
            __builtin_wasm_memory_atomic_wait32(
                reinterpret_cast<int32_t*>(&slot.status), 0, -1);  // Wait while status==0
        }

        uint32_t status = slot.status.load(std::memory_order_acquire);

        if (status == 2) {
            // Shutdown signal
            return;
        }

        if (status == 1 && slot.fnp) {
            // Execute task
            slot.fnp(slot.selfp, slot.evenCycle);
        }

        // Mark done: set status=0 (idle) and notify
        slot.status.store(0, std::memory_order_release);
        __builtin_wasm_memory_atomic_notify(
            reinterpret_cast<int32_t*>(&slot.status), 1);
    }
}

}  // extern "C"
`
