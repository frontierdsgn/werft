import { say } from './messages.js';

export const MAX_CONTROL_BYTES = 64 * 1024;

export async function readControlBody(request) {
  const body = await readBody(request, MAX_CONTROL_BYTES);
  if (body === null) throw Object.assign(new Error(say(request)('body.tooLarge')), { status: 413 });
  return body;
}

// Buffer at most limit bytes before handing the body to the Fetch parsers.
export async function readBody(request, limit) {
  if (Number(request.headers.get('content-length')) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array();
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        reader.cancel().catch(() => {});
        return null;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}
