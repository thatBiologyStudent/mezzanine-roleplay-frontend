export async function saveBlobFile(blob: Blob, filename: string, revokeAfterMs = 1500): Promise<void> {
  const url = URL.createObjectURL(blob);
  try {
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), revokeAfterMs);
  }
}

export async function saveTextFile(
  content: string,
  filename: string,
  mimeType = 'text/plain;charset=utf-8'
): Promise<void> {
  const blob = new Blob([content], { type: mimeType });
  await saveBlobFile(blob, filename);
}

export function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.style.display = 'none';
    let settled = false;

    const cleanup = () => {
      if (input.parentNode) {
        input.parentNode.removeChild(input);
      }
    };

    input.addEventListener('change', () => {
      if (settled) return;
      settled = true;
      const file = input.files?.[0] ?? null;
      cleanup();
      resolve(file);
    });

    input.addEventListener('cancel', () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(null);
    });

    document.body.appendChild(input);
    input.click();
  });
}

export function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      resolve(commaIdx >= 0 ? result.slice(commaIdx + 1) : result);
    };
    reader.onerror = () => reject(reader.error ?? new Error('Failed to convert Blob to base64'));
    reader.readAsDataURL(blob);
  });
}

export function base64ToBlob(base64: string, mimeType = 'image/png'): Blob {
  const clean = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(clean);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

export async function ensurePngBlob(inputBlob?: Blob | null, fallbackUrl?: string): Promise<Blob> {
  if (inputBlob && inputBlob.type === 'image/png') {
    return inputBlob;
  }

  let sourceUrl = '';
  let revoke = false;

  if (inputBlob) {
    sourceUrl = URL.createObjectURL(inputBlob);
    revoke = true;
  } else if (fallbackUrl) {
    sourceUrl = fallbackUrl;
  }

  if (sourceUrl) {
    try {
      const img = await loadImageElement(sourceUrl);
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth || 512;
      canvas.height = img.naturalHeight || 512;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(img, 0, 0);
        const pngBlob = await canvasToPngBlob(canvas);
        if (pngBlob) return pngBlob;
      }
    } catch {
      // Fall through to generated studio card PNG
    } finally {
      if (revoke) URL.revokeObjectURL(sourceUrl);
    }
  }

  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 512;
  const ctx = canvas.getContext('2d');
  if (ctx) {
    const grad = ctx.createLinearGradient(0, 0, 512, 512);
    grad.addColorStop(0, '#16161B');
    grad.addColorStop(1, '#0B0B0D');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 512, 512);
    ctx.strokeStyle = '#D99B3E';
    ctx.lineWidth = 4;
    ctx.strokeRect(24, 24, 464, 464);
  }
  const pngBlob = await canvasToPngBlob(canvas);
  if (!pngBlob) {
    throw new Error('Could not encode PNG canvas for character card export.');
  }
  return pngBlob;
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Unable to load image ${src}`));
    img.src = src;
  });
}

function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), 'image/png');
  });
}

export function sanitizeFilename(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 64) || 'export';
}
