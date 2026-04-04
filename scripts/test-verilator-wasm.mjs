// Test script for the Verilator WASM build.
// Usage: node scripts/test-verilator-wasm.mjs

import { readFileSync } from 'fs';
import { createRequire } from 'module';
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(__dirname, '..', 'public', 'wasm');

// Emscripten MODULARIZE output is a var assignment IIFE.
// To import in Node, we evaluate it and extract the factory function.
// We need to provide `require` since Emscripten's JS glue uses it for Node.js.
const require = createRequire(join(wasmDir, 'verilator_bin.js'));
const code = readFileSync(join(wasmDir, 'verilator_bin.js'), 'utf8');
const factory = new Function('require', '__dirname', '__filename', code + '\nreturn createVerilatorModule;')(require, wasmDir, join(wasmDir, 'verilator_bin.js'));

process.chdir(wasmDir);

try {
    const Module = await factory();
    console.log('Module initialized successfully.');
    console.log('FS root contents:', Module.FS.readdir('/'));
    console.log('Verilator include contents:', Module.FS.readdir('/verilator/include'));
    console.log('\nRunning: verilator --version');
    try {
        Module.callMain(['--version']);
    } catch (e) {
        // callMain throws on exit(0) with EXIT_RUNTIME=0
        if (e.status === 0) {
            console.log('(exited cleanly)');
        } else {
            console.error('callMain error:', e.message || e);
        }
    }
} catch (e) {
    console.error('Failed to initialize module:', e);
    process.exit(1);
}
