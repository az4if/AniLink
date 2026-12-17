import { createHash } from 'node:crypto';

/**
 * Stable fingerprint of a merged `anime.data` document.
 *
 * `data` is assembled by code with a fixed key order, so JSON.stringify is
 * deterministic for equal content. Nothing time-dependent may ever be put into
 * `data` (no "fetchedAt", no "now"): it would make every re-merge look like a
 * change and defeat the point of `anime.changed_at`.
 */
export function hashData(data: unknown): string {
  return createHash('sha256').update(JSON.stringify(data)).digest('hex');
}
