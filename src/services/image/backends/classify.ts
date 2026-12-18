/**
 * Slim port of Alembic's providers/classify.ts: what the image backends' model listing needs
 * (extractModelList, isImageModel, imageModelInfo). Metadata wins when present; otherwise
 * the model id is matched against known image-model names. imageModelInfo is the full
 * Alembic version (params, maxImages, upscale factors, defaults, aspect params, slots) —
 * the engine's size/parameter picking reads them; the ids listed are unchanged.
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

const UPSCALE_NAME = /(upscal|seedvr|vosr|esrgan|super-?res|4x-|x4-|real-?esr)/i;

/** Reads capability metadata (NanoGPT/OpenRouter style) into slots; undefined slots = unknown. */
export function imageModelInfo(id: string, meta: Record<string, unknown>): ImageModelInfo {
  const m = meta as any;
  const tags: string[] = (Array.isArray(m?.tags) ? m.tags : []).map((t: any) => String(t).toLowerCase());
  const caps = m?.capabilities;
  const inm: string[] | undefined = m?.architecture?.input_modalities;
  const sp = m?.supported_parameters ?? {};
  const isUpscale = tags.includes('upscale') || UPSCALE_NAME.test(id) || UPSCALE_NAME.test(String(m?.name ?? ''));
  const resolutions = Array.isArray(sp.resolutions) ? sp.resolutions.map(String) : undefined;
  const info: ImageModelInfo = { id, resolutions };
  if (m?.supported_parameters && typeof m.supported_parameters === 'object') info.params = Object.keys(m.supported_parameters);
  if (typeof m?.name === 'string' && m.name !== id) info.name = m.name;
  // price: "starting_at", or the cheapest entry of per_image (number or {size: price})
  const pr = m?.pricing;
  if (pr && typeof pr === 'object') {
    const per = pr.per_image;
    const vals = typeof per === 'number' ? [per] : per && typeof per === 'object' ? Object.values(per).filter((v): v is number => typeof v === 'number') : [];
    const p = typeof pr.starting_at === 'number' ? pr.starting_at : vals.length ? Math.min(...vals) : undefined;
    if (p !== undefined && p >= 0) info.price = p;
  }
  if (typeof sp.fixed_upscale_factor === 'number') info.fixedFactor = sp.fixed_upscale_factor;
  const maxImg = sp.max_output_images ?? sp.max_images ?? sp.n?.maximum;
  if (typeof maxImg === 'number' && maxImg > 0) info.maxImages = maxImg;
  if (typeof sp.max_input_images === 'number' && sp.max_input_images > 0) info.maxInputImages = sp.max_input_images;
  // NanoGPT: {"guidance_scale": {"min", "max", "default"}, "num_inference_steps": {...}}
  const gs = sp.guidance_scale, st = sp.num_inference_steps;
  if ((gs && typeof gs === 'object' && typeof gs.default === 'number') || (st && typeof st === 'object' && typeof st.default === 'number'))
    info.defaults = {
      cfg: typeof gs?.default === 'number' ? gs.default : undefined,
      steps: typeof st?.default === 'number' ? st.default : undefined,
      maxCfg: typeof gs?.max === 'number' ? gs.max : undefined,
      maxSteps: typeof st?.max === 'number' ? st.max : undefined,
    };
  if ('aspect_ratio' in sp || 'aspect_ratios' in sp) {
    info.aspectParam = true;
    const ar = sp.aspect_ratio ?? sp.aspect_ratios;
    if (Array.isArray(ar)) info.aspectRatios = ar.map(String);
    else if (Array.isArray(ar?.values)) info.aspectRatios = ar.values.map(String);
  }
  if (sp.upscale_factor && typeof sp.upscale_factor === 'object') info.upscaleFactor = { min: sp.upscale_factor.minimum ?? 1, max: sp.upscale_factor.maximum ?? 4 };
  info.inpaint = !!(caps?.inpainting || tags.some((t) => /inpaint|mask/.test(t)));

  const hasMeta = !!(caps || inm || tags.length);
  if (isUpscale) info.slots = ['upscale'];
  else if (hasMeta) {
    const takesImage = inm ? inm.includes('image') : !!caps?.image_to_image || tags.some((t) => /image-to-image|image-edit|img2img|inpaint/.test(t));
    const takesText = inm ? inm.includes('text') : true;
    const utility =
      tags.some((t) => /background-removal|depth-estimation|segmentation|utility|enhancement|text-removal|guided-cutout/.test(t)) ||
      /(crop|rmbg|birefnet|background-?remov|bg-?remov|depth|segment|denoise|super-?focus|cutout)/i.test(`${id} ${m?.name ?? ''}`);
    const slots: ('generate' | 'edit')[] = [];
    if (takesText && !utility && (caps?.image_generation ?? true) && !(inm && inm.length === 1 && inm[0] === 'image')) {
      // pure text→image models, plus edit models that also generate from text alone
      if (!tags.length || tags.includes('text-to-image') || !takesImage || tags.includes('image-generation')) slots.push('generate');
    }
    // utilities (crop, background removal, depth, segmentation, denoise…) are not editors: keep them out of the edit list
    if ((takesImage || caps?.image_to_image) && !utility) slots.push('edit');
    info.slots = slots.length ? slots : utility ? [] : ['edit'];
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
