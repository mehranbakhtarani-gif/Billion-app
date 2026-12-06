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
