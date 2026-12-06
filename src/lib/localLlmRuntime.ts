/**
 * Browser-only local LLM runtime for Billion.
 * The model and runtime are cached on-device; no inference endpoint is used.
 */
export const LOCAL_LLM_MODEL = Object.freeze({
  id: 'onnx-community/Qwen3-0.6B-ONNX',
  family: 'Qwen3',
  parameters: '0.6B',
  license: 'Apache-2.0',
  runtimeUrl: 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.0/+esm',
  cacheKey: 'billion-local-ai-qwen3-06b-v1',
  approximateGpuDownloadMb: 570,
  approximateCpuDownloadMb: 920,
});

export interface LocalLlmDeviceProfile {
  supported: boolean;
  backend: 'webgpu' | 'wasm' | 'unavailable';
  memoryGiB?: number;
  lowMemory: boolean;
  reason?: string;
}

export interface LocalLlmProgress {
  progress?: number;
  file?: string;
  status?: string;
}

type LocalLlmMessage = { role: 'user' | 'assistant'; text: string };
type WorkerReply = {
  requestId: number;
  type: 'progress' | 'result' | 'error';
  progress?: LocalLlmProgress;
  result?: unknown;
  error?: string;
};
type PendingRequest = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  onProgress?: (progress: LocalLlmProgress) => void;
};

let localWorker: Worker | null = null;
let modelReadyInSession = false;
let requestCounter = 0;
const pendingRequests = new Map<number, PendingRequest>();

export function getLocalLlmDeviceProfile(overrides?: {
  hasWorker?: boolean;
  hasWasm?: boolean;
  hasWebGpu?: boolean;
  memoryGiB?: number;
}): LocalLlmDeviceProfile {
  const nav = typeof navigator !== 'undefined'
    ? (navigator as Navigator & { deviceMemory?: number; gpu?: unknown })
    : undefined;
  const hasWorker = overrides?.hasWorker ?? typeof Worker !== 'undefined';
  const hasWasm = overrides?.hasWasm ?? typeof WebAssembly !== 'undefined';
  const hasWebGpu = overrides?.hasWebGpu ?? Boolean(nav && 'gpu' in nav && nav.gpu);
  const memoryGiB = overrides?.memoryGiB ?? nav?.deviceMemory;
  const lowMemory = typeof memoryGiB === 'number' && memoryGiB < 4;

  if (!hasWorker || !hasWasm) {
    return {
      supported: false,
      backend: 'unavailable',
      memoryGiB,
      lowMemory,
      reason: 'این مرورگر قابلیت‌های لازم برای اجرای مدل محلی را ندارد؛ موتور قواعدی آفلاین همچنان فعال است.',
    };
  }
  if (lowMemory) {
    return {
      supported: false,
      backend: 'unavailable',
      memoryGiB,
      lowMemory: true,
      reason: 'حافظه قابل‌استفاده دستگاه برای مدل ۰٫۶ میلیارد پارامتری کافی نیست؛ برای جلوگیری از کندی یا بسته‌شدن برنامه، موتور قواعدی محلی فعال می‌ماند.',
    };
  }
  return {
    supported: true,
    backend: hasWebGpu ? 'webgpu' : 'wasm',
    memoryGiB,
    lowMemory: false,
  };
}

export function isLocalLlmModelInstalled(): boolean {
  if (modelReadyInSession) return true;
  if (typeof localStorage === 'undefined') return false;
  try {
    return localStorage.getItem(LOCAL_LLM_MODEL.cacheKey) === 'ready';
  } catch {
    return false;
  }
}

function setInstalledFlag(installed: boolean): void {
  modelReadyInSession = installed;
  if (typeof localStorage === 'undefined') return;
  try {
    if (installed) localStorage.setItem(LOCAL_LLM_MODEL.cacheKey, 'ready');
    else localStorage.removeItem(LOCAL_LLM_MODEL.cacheKey);
  } catch {
    // Storage can be unavailable in private browsing; runtime remains usable for this session.
  }
}

function getLocalWorker(): Worker {
  if (typeof Worker === 'undefined') throw new Error('مرورگر از Web Worker پشتیبانی نمی‌کند.');
  if (localWorker) return localWorker;

  localWorker = new Worker(new URL('../workers/localLlm.worker.ts', import.meta.url), {
    type: 'module',
    name: 'billion-local-llm',
  });
  localWorker.onmessage = (event: MessageEvent<WorkerReply>) => {
    const message = event.data;
    const pending = pendingRequests.get(message.requestId);
    if (!pending) return;
    if (message.type === 'progress') {
      pending.onProgress?.(message.progress ?? {});
      return;
    }
    pendingRequests.delete(message.requestId);
    if (message.type === 'error') pending.reject(new Error(message.error || 'خطای موتور محلی'));
    else pending.resolve(message.result);
  };
  localWorker.onerror = () => {
    for (const [id, pending] of pendingRequests) {
      pending.reject(new Error('ارتباط با پردازشگر محلی قطع شد.'));
      pendingRequests.delete(id);
    }
    localWorker?.terminate();
    localWorker = null;
  };
  return localWorker;
}

function requestWorker(
  action: 'load' | 'generate' | 'clear',
  payload?: Record<string, unknown>,
  onProgress?: (progress: LocalLlmProgress) => void
): Promise<unknown> {
  const worker = getLocalWorker();
  const requestId = ++requestCounter;
  return new Promise((resolve, reject) => {
    pendingRequests.set(requestId, { resolve, reject, onProgress });
    worker.postMessage({ requestId, action, payload });
  });
}

export async function installLocalLlmModel(
  onProgress?: (progress: LocalLlmProgress) => void
): Promise<'webgpu' | 'wasm'> {
  const profile = getLocalLlmDeviceProfile();
  if (!profile.supported) throw new Error(profile.reason || 'اجرای مدل محلی در این دستگاه پشتیبانی نمی‌شود.');
  const result = await requestWorker('load', { preferWebGPU: profile.backend === 'webgpu' }, onProgress);
  const backend = result === 'webgpu' ? 'webgpu' : 'wasm';
  setInstalledFlag(true);
  if (typeof navigator !== 'undefined' && navigator.storage?.persist) {
    await navigator.storage.persist().catch(() => false);
  }
  return backend;
}

export async function generateLocalLlmResponse(input: {
  systemPrompt: string;
  messages: LocalLlmMessage[];
}): Promise<string> {
  if (!isLocalLlmModelInstalled()) throw new Error('مدل زبانی محلی روی این دستگاه نصب نشده است.');
  try {
    const result = await requestWorker('generate', {
      systemPrompt: input.systemPrompt,
      messages: input.messages,
    });
    return typeof result === 'string' ? result : '';
  } catch (error) {
    setInstalledFlag(false);
    throw error;
  }
}

export async function clearLocalLlmModelData(): Promise<void> {
  try {
    await requestWorker('clear');
  } catch {
    // Continue with storage cleanup if the worker has already stopped.
  }
  if (typeof caches !== 'undefined') await caches.delete(LOCAL_LLM_MODEL.cacheKey);
  setInstalledFlag(false);
}

export function extractLocalLlmText(output: unknown): string {
  const first = Array.isArray(output) ? output[0] : output;
  if (!first || typeof first !== 'object') return '';
  const generated = (first as { generated_text?: unknown; text?: unknown }).generated_text
    ?? (first as { text?: unknown }).text;
  if (typeof generated === 'string') return generated.replace(/<think>[\s\S]*?<\/think>/g, '').trim();
  if (!Array.isArray(generated)) return '';
  const assistant = [...generated].reverse().find((item) =>
    item && typeof item === 'object' && (item as { role?: string }).role === 'assistant'
  ) as { content?: unknown } | undefined;
  const content = typeof assistant?.content === 'string' ? assistant.content : '';
  return content.replace(/<think>[\s\S]*?<\/think>/g, '').replace(/<\|im_end\|>/g, '').trim();
}
