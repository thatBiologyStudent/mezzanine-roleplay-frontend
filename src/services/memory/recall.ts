import { useEffect, useState } from 'react';
import { db } from '../../db';
import type { ChatMessage, MemoryEntry } from '../../types';
import { getEmbedderState, memorySimilarities, onEmbedderState, type EmbedderState, type VectorStore } from './semantic';

/** Memory vectors live in their own local table, never synced or backed up. */
export const dbVectorStore: VectorStore = {
  get: (ids) => db.memoryVectors.bulkGet(ids),
  put: async (rows) => {
    await db.memoryVectors.bulkPut(rows);
  },
};

/** Meaning scores for this turn's memories, or undefined (feature off, model not ready, or an error). */
export function recallSimilarity(
  enabled: boolean,
  memories: MemoryEntry[],
  branchMessages: ChatMessage[],
  scanDepth: number
): Promise<Map<string, number> | undefined> {
  if (!enabled) return Promise.resolve(undefined);
  return memorySimilarities(memories, branchMessages, scanDepth, dbVectorStore);
}

export function useEmbedderState(): EmbedderState {
  const [state, setState] = useState(getEmbedderState);
  useEffect(() => onEmbedderState(setState), []);
  return state;
}
