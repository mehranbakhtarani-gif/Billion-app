import assert from 'node:assert/strict';
import {
  LOCAL_LLM_MODEL,
  extractLocalLlmText,
  getLocalLlmDeviceProfile,
} from '../src/lib/localLlmRuntime';

assert.equal(LOCAL_LLM_MODEL.family, 'Qwen3');
assert.equal(LOCAL_LLM_MODEL.parameters, '0.6B');
assert.equal(LOCAL_LLM_MODEL.license, 'Apache-2.0');

const gpuProfile = getLocalLlmDeviceProfile({ hasWorker: true, hasWasm: true, hasWebGpu: true, memoryGiB: 8 });
assert.equal(gpuProfile.supported, true);
assert.equal(gpuProfile.backend, 'webgpu');

const wasmProfile = getLocalLlmDeviceProfile({ hasWorker: true, hasWasm: true, hasWebGpu: false, memoryGiB: 8 });
assert.equal(wasmProfile.supported, true);
assert.equal(wasmProfile.backend, 'wasm');

const lowMemoryProfile = getLocalLlmDeviceProfile({ hasWorker: true, hasWasm: true, hasWebGpu: false, memoryGiB: 2 });
assert.equal(lowMemoryProfile.supported, false);
assert.equal(lowMemoryProfile.lowMemory, true);

const unsupportedProfile = getLocalLlmDeviceProfile({ hasWorker: false, hasWasm: true, hasWebGpu: false });
assert.equal(unsupportedProfile.supported, false);
assert.equal(unsupportedProfile.backend, 'unavailable');

assert.equal(
  extractLocalLlmText([{ generated_text: [{ role: 'assistant', content: 'پاسخ محلی' }] }]),
  'پاسخ محلی'
);
assert.equal(
  extractLocalLlmText([{ generated_text: [{ role: 'assistant', content: '<think>hidden</think>پاسخ نهایی<|im_end|>' }] }]),
  'پاسخ نهایی'
);
console.log('[Local LLM Runtime] 8 assertions passed.');
