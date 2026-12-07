import type { ReactNode } from 'react';
import { DROP_RING, useFileDrop } from '../../services/platform/fileDrop';

/**
 * Wraps a spot that takes a file (a portrait, a restore panel). Files dropped on it go to
 * `onFile`; `accept` filters them (default: images). Anything else falls through to the app.
 */
export function FileDropTarget({
  onFile,
  accept = (f) => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|avif)$/i.test(f.name),
  className = '',
  ringClass = 'rounded-lg',
  disabled,
  children,
}: {
  onFile: (file: File) => void;
  accept?: (file: File) => boolean;
  className?: string;
  ringClass?: string;
  disabled?: boolean;
  children: ReactNode;
}) {
  const { dragging, dropProps } = useFileDrop(
    (files) => {
      const file = files.find(accept);
      if (file) onFile(file);
    },
    { disabled }
  );
  return (
    <div {...dropProps} className={`${className} ${ringClass} transition-shadow ${dragging ? DROP_RING : ''}`}>
      {children}
    </div>
  );
}

export const isJsonFile = (f: File) => /\.json$/i.test(f.name) || f.type === 'application/json';
