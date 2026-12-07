import { useState } from 'react';
import { useBlobUrl } from '../../hooks/useBlobUrl';

interface AvatarImageProps {
  blobId?: string | null;
  fallbackUrl?: string;
  name: string;
  sizeClass?: string;
  roundedClass?: string;
  className?: string;
}

export function AvatarImage({
  blobId,
  fallbackUrl,
  name,
  sizeClass = 'h-10 w-10',
  roundedClass = 'rounded-lg',
  className = '',
}: AvatarImageProps) {
  const src = useBlobUrl(blobId, fallbackUrl);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const initials = (name || '?')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? '')
    .join('');

  if (src && failedSrc !== src) {
    return (
      <img
        src={src}
        alt={`${name} portrait`}
        referrerPolicy="no-referrer"
        onError={() => setFailedSrc(src)}
        className={`${sizeClass} ${roundedClass} shrink-0 border border-[#2B2B35] object-cover ${className}`}
      />
    );
  }

  return (
    <div
      aria-label={`${name} avatar`}
      className={`${sizeClass} ${roundedClass} flex shrink-0 items-center justify-center border border-[#2B2B35] bg-gradient-to-br from-[#23232C] to-[#131318] font-display text-xs font-semibold text-[#D99B3E] select-none ${className}`}
    >
      {initials || '?'}
    </div>
  );
}
