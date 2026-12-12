import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { useBlobUrl } from '../../hooks/useBlobUrl';

interface ImageLightboxProps {
  /** Same shape the chat's SpeakerPortrait carries, so call sites can pass it straight through. */
  image: { name: string; avatar_blob_id?: string; fallback_avatar_url?: string };
  onClose: () => void;
}

/** A portrait at full screen; closes on the backdrop, the X, or Escape. */
export function ImageLightbox({ image, onClose }: ImageLightboxProps) {
  const src = useBlobUrl(image.avatar_blob_id, image.fallback_avatar_url);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!src) return null;
  // A portal: cards use backdrop blurs, and a fixed element under a blur is positioned
  // relative to the card, not the screen.
  return createPortal(
    <div
      role="dialog"
      aria-label={`${image.name} portrait, full screen`}
      aria-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/85 p-6 backdrop-blur-sm"
      onClick={onClose}
    >
      <img
        src={src}
        alt={`${image.name} portrait`}
        referrerPolicy="no-referrer"
        onClick={(e) => e.stopPropagation()}
        className="max-h-full max-w-full rounded-xl object-contain shadow-2xl"
      />
      <button
        type="button"
        aria-label="Close full screen portrait"
        onClick={onClose}
        className="absolute top-4 right-4 rounded-lg border border-white/15 bg-white/10 p-2 text-white/90 transition-colors hover:bg-white/20"
      >
        <X className="h-5 w-5" />
      </button>
    </div>,
    document.body
  );
}
