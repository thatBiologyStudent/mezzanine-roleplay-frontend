/** Port of Alembic's providers/image/aspect.ts (the parts txt2img needs) and lib/size.ts tierFor. */

const RATIOS = ['1:1', '2:3', '3:2', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];

/** Nearest supported aspect ratio string for providers that take "16:9" instead of pixel sizes. */
export function nearestAspect(w: number, h: number, allowed = RATIOS): string {
  const r = w / h;
  let best = allowed[0];
  let bestD = Infinity;
  for (const a of allowed) {
    const [x, y] = a.split(':').map(Number);
    const d = Math.abs(Math.log(r / (x / y)));
    if (d < bestD) {
      bestD = d;
      best = a;
    }
  }
  return best;
}

/** Normalised tier string for providers that take "1K"/"2K"/"4K". */
export function tierFor(width: number, height: number): '1K' | '2K' | '4K' {
  const edge = Math.sqrt(width * height);
  return edge > 3000 ? '4K' : edge > 1500 ? '2K' : '1K';
}
