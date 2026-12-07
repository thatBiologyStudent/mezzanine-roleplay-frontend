import { useRef, useState, type DragEvent as ReactDragEvent } from 'react';
import { extractCardJsonFromPng } from '../../utils/pngCard';

/** Dragging files from the desktop (not text or a link from the page). */
export function hasFiles(e: { dataTransfer: DataTransfer | null }): boolean {
  return Array.from(e.dataTransfer?.types ?? []).includes('Files');
}

/**
 * Drop target for files. Spread `dropProps` on the element; `dragging` is true while files hover
 * over it. A handled drop stops there, so the app-wide drop does not import it a second time.
 */
export function useFileDrop(onFiles: (files: File[]) => void, options: { disabled?: boolean } = {}) {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const active = (e: ReactDragEvent) => !options.disabled && hasFiles(e);
  const dropProps = {
    onDragEnter: (e: ReactDragEvent) => {
      if (!active(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depth.current++;
      setDragging(true);
    },
    onDragOver: (e: ReactDragEvent) => {
      if (!active(e)) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = 'copy';
    },
    onDragLeave: (e: ReactDragEvent) => {
      if (!active(e)) return;
      e.stopPropagation();
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    },
    onDrop: (e: ReactDragEvent) => {
      if (!active(e)) return;
      e.preventDefault();
      e.stopPropagation();
      depth.current = 0;
      setDragging(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) onFiles(files);
    },
  };
  return { dragging, dropProps };
}

/** Ring shown on a drop target while files hover over it. */
export const DROP_RING = 'ring-2 ring-[#D99B3E] ring-offset-2 ring-offset-[#0F0F13]';

export type ImportKind = 'card' | 'chat' | 'lorebook' | 'backup' | 'image' | 'unknown';

/** What a dropped file is, from its name and, for JSON and PNG, its contents. */
export async function classifyImportFile(file: File): Promise<ImportKind> {
  const name = file.name.toLowerCase();
  if (name.endsWith('.charx')) return 'card';
  if (name.endsWith('.jsonl') || name.endsWith('.txt')) return 'chat';
  if (name.endsWith('.png') || file.type === 'image/png') {
    try {
      extractCardJsonFromPng(new Uint8Array(await file.arrayBuffer()));
      return 'card';
    } catch {
      return 'image';
    }
  }
  if (file.type.startsWith('image/') || /\.(jpe?g|webp|gif|avif|bmp)$/.test(name)) return 'image';
  if (!name.endsWith('.json') && file.type !== 'application/json') return 'unknown';
  let raw: unknown;
  try {
    raw = JSON.parse((await file.text()).replace(/^﻿/, ''));
  } catch {
    return 'unknown';
  }
  return classifyJson(raw);
}

export function classifyJson(raw: unknown): ImportKind {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return 'unknown';
  const o = raw as Record<string, unknown>;
  if (o.format === 'foliorp_backup_v1') return 'backup';
  if (typeof o.spec === 'string' && o.spec.startsWith('chara_card')) return 'card';
  const data = (o.data && typeof o.data === 'object' ? o.data : o) as Record<string, unknown>;
  if (typeof data.name === 'string' && ('first_mes' in data || 'description' in data) && !('entries' in o)) return 'card';
  if ('entries' in o || 'entries' in data) return 'lorebook';
  if ('chat_metadata' in o || 'user_name' in o) return 'chat';
  return 'unknown';
}
