import { useEffect, useState } from 'react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../db';

/**
 * Object URL for a stored image. Watches the image's row, so an image that arrives later (a sync
 * delivers cards first, then their images) or is replaced or deleted shows up at once.
 */
export function useBlobUrl(blobId?: string | null, fallbackUrl?: string): string | null {
  // The query result says which id it was read for: right after the id changes, useLiveQuery
  // still hands back the previous image until the new read finishes.
  const loaded = useLiveQuery(
    async () => ({ id: blobId ?? null, blob: blobId ? ((await db.mediaBlobs.get(blobId))?.blob ?? null) : null }),
    [blobId]
  );
  const blob = loaded && loaded.id === (blobId ?? null) ? loaded.blob : null;
  const [objectUrl, setObjectUrl] = useState<{ id: string; url: string } | null>(null);

  // An id always holds the same picture, so only react to it appearing, vanishing or changing id;
  // sync bookkeeping on the row hands back a fresh Blob copy that would otherwise make it flicker.
  const present = Boolean(blob);
  useEffect(() => {
    if (!blob || !blobId) {
      setObjectUrl(null);
      return;
    }
    const url = URL.createObjectURL(blob);
    setObjectUrl({ id: blobId, url });
    return () => URL.revokeObjectURL(url);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blobId, present]);

  // Never show another id's picture, even for the one render before the effect catches up.
  return (objectUrl && objectUrl.id === blobId ? objectUrl.url : null) ?? fallbackUrl ?? null;
}
