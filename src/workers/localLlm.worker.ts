/**
 * Dedicated worker: keeps model initialization and token generation off the UI thread.
 */
import { LOCAL_LLM_MODEL, extractLocalLlmText } from '../lib/localLlmRuntime';

type WorkerRequest = {
  requestId: number;
  action: 'load' | 'generate' | 'clear';
  payload?: {
    preferWebGPU?: boolean;
    systemPrompt?: string;
    messages?: Array<{ role: 'user' | 'assistant'; text: string }>;
  };
};
type WorkerScope = {
  onmessage: ((event: MessageEvent<WorkerRequest>) => void) | null;
  postMessage: (message: unknown) => void;
};
const scope = globalThis as unknown as WorkerScope;
type TextGenerator = (
  messages: Array<{ role: string; content: string }>,
  options: Record<string, unknown>
) => Promise<unknown>;

let generator: TextGenerator | null = null;
let activeBackend: 'webgpu' | 'wasm' | null = null;
type TransformersRuntime = {
  pipeline: (task: string, model: string, options: Record<string, unknown>) => Promise<unknown>;
  env: Record<string, unknown>;
};
let runtimeModule: TransformersRuntime | null = null;

async function initializeRuntime(): Promise<TransformersRuntime> {
  if (runtimeModule) return runtimeModule;
  const runtime = await import(/* @vite-ignore */ LOCAL_LLM_MODEL.runtimeUrl) as unknown as TransformersRuntime;
  runtime.env.useBrowserCache = true;
  runtime.env.useWasmCache = true;
  runtime.env.cacheKey = LOCAL_LLM_MODEL.cacheKey;
    runtimeModule = runtime;
  return runtime;
}

async function loadModel(requestId: number, preferWebGPU: boolean, allowRemoteModels: boolean): Promise<'webgpu' | 'wasm'> {
  if (generator && activeBackend) {
    const cachedRuntime = await initializeRuntime();
    cachedRuntime.env.allowRemoteModels = false;
    return activeBackend;
  }
  const runtime = await initializeRuntime();
  runtime.env.allowRemoteModels = allowRemoteModels;

  const progressCallback = (info: unknown) => {
    if (!info || typeof info !== 'object') return;
    const item = info as { status?: string; file?: string; progress?: number };
    if (item.status === 'progress' || item.status === 'download') {
      scope.postMessage({
        requestId,
        type: 'progress',
        progress: {
          status: item.status,
          file: item.file,
          progress: typeof item.progress === 'number' ? item.progress : undefined,
        },
      });
    }
  };

  if (preferWebGPU) {
    try {
      const gpuNav = navigator as Navigator & { gpu?: { requestAdapter: () => Promise<unknown> } };
      const adapter = await gpuNav.gpu?.requestAdapter();
      if (adapter) {
        const loaded = await runtime.pipeline('text-generation', LOCAL_LLM_MODEL.id, {
          device: 'webgpu',
          dtype: 'q4f16',
          progress_callback: progressCallback,
        });
        generator = loaded as TextGenerator;
        activeBackend = 'webgpu';
        runtime.env.allowRemoteModels = false;
        return activeBackend;
      }
    } catch {
      generator = null;
      activeBackend = null;
    }
  }

  const loaded = await runtime.pipeline('text-generation', LOCAL_LLM_MODEL.id, {
    dtype: 'q4',
    progress_callback: progressCallback,
  });
  generator = loaded as TextGenerator;
  activeBackend = 'wasm';
  runtime.env.allowRemoteModels = false;
  return activeBackend;
}

scope.onmessage = async (event) => {
  const { requestId, action, payload } = event.data;
  try {
    if (action === 'load') {
      const backend = await loadModel(requestId, Boolean(payload?.preferWebGPU), true);
      scope.postMessage({ requestId, type: 'result', result: backend });
      return;
    }
    if (action === 'clear') {
      generator = null;
      activeBackend = null;
      scope.postMessage({ requestId, type: 'result', result: true });
      return;
    }
    if (!generator) await loadModel(requestId, true, false);
    if (!generator) throw new Error('مدل محلی آماده نیست.');
    const conversation = [
      { role: 'system', content: String(payload?.systemPrompt || '') },
      ...(payload?.messages || []).map((message) => ({
        role: message.role,
        content: message.text,
      })),
    ];
    const output = await generator(conversation, {
      max_new_tokens: 240,
      do_sample: true,
      temperature: 0.7,
      top_p: 0.8,
      top_k: 20,
      repetition_penalty: 1.08,
      chat_template_kwargs: { enable_thinking: false },
    });
    const text = extractLocalLlmText(output);
    if (!text) throw new Error('مدل پاسخ متنی معتبری تولید نکرد.');
    scope.postMessage({ requestId, type: 'result', result: text });
  } catch (error) {
    scope.postMessage({
      requestId,
      type: 'error',
      error: error instanceof Error ? error.message : 'خطای ناشناخته در موتور مدل محلی',
    });
  }
};
