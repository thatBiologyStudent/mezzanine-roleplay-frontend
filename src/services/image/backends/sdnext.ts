import { SDNextBackend } from './a1111';
import type { BackendConn } from './conn';

/**
 * SD.Next (and A1111-compatible hosts): /sdapi/v1 endpoints.
 * Since the full engine port, this is Alembic's SDNextBackend (src/providers/image/a1111.ts,
 * ported in ./a1111.ts) under Mezzanine's original class name: SD.Next speaks the A1111 API,
 * so txt2img, img2img (mask + reference mode), upscale, interrogate, samplers, upscalers,
 * modelDefaults and ControlNet pose all come from the A1111 port; only the upscale default
 * differs (SDNextBackend). The txt2img request shape is unchanged from the earlier
 * txt2img-only port.
 */
export class SDNextImageBackend extends SDNextBackend {
  constructor(conn: BackendConn) {
    super(conn);
  }
}
