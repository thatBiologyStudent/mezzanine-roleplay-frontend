/**
 * Slim port of Alembic's providers/classify.ts: just what chat_image's model listing needs
 * (extractModelList, isImageModel, imageModelInfo). Metadata wins when present; otherwise
 * the model id is matched against known image-model names.
 */
import type { ImageModelInfo } from './types';

const IMAGE_NAME =
  /(dall-?e|gpt-image|imagen|flux|sdxl|stable-?diffusion|\bsd-?3|sd-?1\.5|sd15|midjourney|ideogram|recraft|seedream|seededit|hidream|playground-v|kandinsky|qwen-image|hunyuan-?image|kolors|nano-?banana|grok-.*image|image-?gen|imagine|juggernaut|pony|illustrious|animagine|dreamshaper|realvis|lumina|cogview|wan.*-t2i|chroma)/i;
const IMAGE_SUFFIX = /(-image(-preview|-generation)?|-image-\d|\/image)$/i;

function modalityIsImageOutput(m: Record<string, unknown> | undefined): boolean | undefined {
  if (!m) return undefined;
  const arch = m.architecture as Record<string, unknown> | undefined;
  const om = arch?.output_modalities ?? m.output_modalities ?? m.outputModalities;
  if (Array.isArray(om)) return om.map(String).some((x) => x.toLowerCase() === 'image');
  const mod = arch?.modality ?? m.modality ?? m.type ?? m.model_type ?? m.task;
  if (typeof mod === 'string') {
    const s = mod.toLowerCase();
    if (s.includes('->')) return s.split('->')[1].includes('image');
    if (/^(image|images|image_generation|image-generation|text-to-image|text2img|txt2img|t2i|diffusion)$/.test(s)) return true;
    if (/(chat|text|language|llm|completion|embedding|audio|vision|code)/.test(s)) return false;
  }
  if (Array.isArray(mod)) return mod.map(String).some((x) => /image/i.test(x) && !/input/i.test(x));
  return undefined;
}

export function isImageModel(id: string, meta?: Record<string, unknown>): boolean {
  const byMeta = modalityIsImageOutput(meta);
  if (byMeta !== undefined) return byMeta;
  return IMAGE_NAME.test(id) || IMAGE_SUFFIX.test(id);
}

/** Reads capability metadata (NanoGPT/OpenRouter style) into slots; undefined slots = unknown. */
export function imageModelInfo(id: string, meta: Record<string, unknown>): ImageModelInfo {
  const info: ImageModelInfo = { id };
  if (typeof meta.name === 'string' && meta.name !== id) info.name = meta.name;
  const sp = meta.supported_parameters as Record<string, unknown> | undefined;
  if (sp && typeof sp === 'object') {
    if (Array.isArray(sp.resolutions)) info.resolutions = sp.resolutions.map(String);
  }
  const pr = meta.pricing as Record<string, unknown> | undefined;
  if (pr && typeof pr === 'object') {
    const per = pr.per_image;
    const vals =
      typeof per === 'number'
        ? [per]
        : per && typeof per === 'object'
          ? Object.values(per).filter((v): v is number => typeof v === 'number')
          : [];
    const p = typeof pr.starting_at === 'number' ? pr.starting_at : vals.length ? Math.min(...vals) : undefined;
    if (p !== undefined && p >= 0) info.price = p;
  }
  return info;
}

export function extractModelList(j: unknown): { id: string; meta: Record<string, unknown> }[] {
  const obj = j as Record<string, unknown> | null;
  const arr: unknown[] = Array.isArray(j)
    ? j
    : Array.isArray(obj?.data)
      ? (obj.data as unknown[])
      : Array.isArray(obj?.models)
        ? (obj.models as unknown[])
        : Array.isArray(obj?.result)
          ? (obj.result as unknown[])
          : obj && typeof obj === 'object'
            ? Object.entries((obj.data && typeof obj.data === 'object' ? obj.data : obj) as Record<string, unknown>).map(
                ([k, v]) =>
                  v && typeof v === 'object'
                    ? { id: (v as Record<string, unknown>).id ?? (v as Record<string, unknown>).model ?? k, ...(v as Record<string, unknown>) }
                    : { id: k }
              )
            : [];
  return arr
    .map((m) =>
      typeof m === 'string'
        ? { id: m, meta: {} }
        : {
            id: String((m as Record<string, unknown>)?.id ?? (m as Record<string, unknown>)?.model ?? (m as Record<string, unknown>)?.name ?? (m as Record<string, unknown>)?.slug ?? ''),
            meta: (m ?? {}) as Record<string, unknown>,
          }
    )
    .filter((m) => m.id);
}
