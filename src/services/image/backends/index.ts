/** Registry of the ported image backends. OpenArt is not here: it needs an OAuth + MCP port first. */
import type { PortedImageBackend } from '../../../types';
import type { BackendConn } from './conn';
import { ChatImageBackend } from './chatImage';
import { CivitaiImageBackend } from './civitai';
import { CloudflareImageBackend } from './cloudflare';
import { GeminiImageBackend } from './gemini';
import { NvidiaImageBackend } from './nvidia';
import { SDNextImageBackend } from './sdnext';
import type { ImageBackend } from './types';

export function createPortedBackend(backend: PortedImageBackend, conn: BackendConn): ImageBackend {
  switch (backend) {
    case 'cloudflare':
      return new CloudflareImageBackend(conn);
    case 'nvidia':
      return new NvidiaImageBackend(conn);
    case 'civitai':
      return new CivitaiImageBackend(conn);
    case 'gemini':
      return new GeminiImageBackend(conn);
    case 'chat_image':
      return new ChatImageBackend(conn);
    case 'sdnext':
      return new SDNextImageBackend(conn);
  }
}

/**
 * What each ported backend's txt2img accepts, read from the backend files
 * (Alembic's capabilities, txt2img slice). The settings UI uses this to show
 * the steps / negative-prompt fields only where they are sent. Kept as a static
 * record for the UI; engine.test.ts asserts it matches each class's capabilities.
 */
export const PORTED_CAPABILITIES: Record<PortedImageBackend, { negative: boolean; steps: boolean }> = {
  // cloudflare.ts: negative_prompt for the sd family; steps for flux-2-dev/leonardo/sd
  cloudflare: { negative: true, steps: true },
  // nvidia.ts: no negative field; steps for dev and the generic body
  nvidia: { negative: false, steps: true },
  // civitai.ts: negativePrompt for non-flux ecosystems; steps always
  civitai: { negative: true, steps: true },
  // gemini.ts: neither is sent
  gemini: { negative: false, steps: false },
  // chatImage.ts: neither is sent
  chat_image: { negative: false, steps: false },
  // sdnext.ts: negative_prompt and steps always sent
  sdnext: { negative: true, steps: true },
};
