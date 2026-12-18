import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { Config } from '../config.js';
import { fetchJikanEpisodes } from './jikan-client.js';
import { remergeAnime } from './merge.js';
import { runSequential, sequentialCore } from './sequential-runner.js';
import { writeCursor } from './indexer-cursor.js';
import type { YieldCtx } from './chunked-runner.js';

export type JikanTarget = { malId: number };

type MappingInput = { malId: number | null; airing: boolean };
type CacheInput = { malId: number; complete: boolean; stale: boolean; fetchedAt: Date };

/** An airing show gets new episodes and filler marks over time, so its list is re-read daily. */
export const AIRING_REFRESH_MS = 24 * 60 * 60 * 1000;

/**
 * Which MAL ids to ask jikan-edge about. Pure (no DB, no network) so it is unit-testable.
 *
 * - full: every mapped MAL id.
 * - incremental: ids with no cached list yet, whose cached list is incomplete or was
 *   served stale, or that are airing and were last read more than a day ago.
 *
 * Several AniDB entries can share one MAL id; it is asked once, and is "airing" when any
 * of them is.
 */
export function selectJikanTargets(
  mappings: MappingInput[],
  cached: CacheInput[],
  mode: 'incremental' | 'full',
  now: number = Date.now()
): JikanTarget[] {
  const airingByMal = new Map<number, boolean>();
  for (const row of mappings) {
    if (!row.malId || row.malId <= 0) continue;
    airingByMal.set(row.malId, (airingByMal.get(row.malId) ?? false) || row.airing);
  }
  const cacheByMal = new Map(cached.map((entry) => [entry.malId, entry]));

  const targets: JikanTarget[] = [];
  for (const [malId, airing] of airingByMal) {
    const entry = cacheByMal.get(malId);
    const wanted =
      mode === 'full' ||
      !entry ||
      !entry.complete ||
      entry.stale ||
      (airing && now - entry.fetchedAt.getTime() >= AIRING_REFRESH_MS);
    if (wanted) targets.push({ malId });
  }
  return targets.sort((a, b) => a.malId - b.malId);
}

export async function getJikanSyncTargets(mode: 'incremental' | 'full'): Promise<JikanTarget[]> {
  const [mappings, cached] = await Promise.all([
    db.query.mapping.findMany({ columns: { malId: true, airing: true } }),
    db.query.jikanCache.findMany({ columns: { malId: true, complete: true, stale: true, fetchedAt: true } })
  ]);
  return selectJikanTargets(mappings, cached, mode);
}

async function indexOneJikan(target: JikanTarget): Promise<void> {
  try {
    const result = await fetchJikanEpisodes(target.malId);

    // A run that broke off half way must not replace a complete list we already hold.
    const existing = await db.query.jikanCache.findFirst({ where: eq(schema.jikanCache.malId, target.malId) });
    if (!result.data.complete && existing?.complete) {
      console.warn(`[jikan-index] mal_id=${target.malId}: got ${result.data.episodes.length} episodes but the list is incomplete; kept the cached complete one`);
      return;
    }

    const now = new Date();
    const values = {
      rawData: { episodes: result.data.episodes, sourceUrl: Config.jikan.baseUrl },
      complete: result.data.complete,
      pageCount: result.pageCount,
      episodeCount: result.data.episodes.length,
      stale: result.stale,
      fetchedAt: now
    };
    await db
      .insert(schema.jikanCache)
      .values({ malId: target.malId, ...values })
      .onConflictDoUpdate({ target: schema.jikanCache.malId, set: values });

    // Every AniDB entry that points at this MAL id picks the new flags/fill up now.
    const rows = await db.query.mapping.findMany({ columns: { anidbId: true }, where: eq(schema.mapping.malId, target.malId) });
    for (const row of rows) await remergeAnime(row.anidbId);
  } catch (error) {
    // One bad title must not stop the pass; it is retried on the next one (no cache row = still a target).
    console.error(`[jikan-index] failed to index mal_id=${target.malId}:`, error instanceof Error ? error.message : error);
  }
}

export async function runJikanSync(mode: 'incremental' | 'full', ctx?: YieldCtx) {
  if (!Config.jikan.enabled) {
    console.warn('[jikan-index] JIKAN_ENABLED=false -- skipping Jikan sync');
    return { processed: 0, done: true, yielded: false };
  }
  const targets = await getJikanSyncTargets(mode);
  if (mode === 'full') {
    // The full list is every mapped id, so it is stable and a saved cursor resumes it correctly.
    return runSequential('jikan-full-reconcile', targets, indexOneJikan, ctx, Config.jikan.titleDelayMs);
  }
  // The incremental list SHRINKS as titles get cached, so a saved position would skip
  // titles after a yield; resuming means asking for the (now shorter) list again from 0.
  // The checkpoint is still written so /indexer/status shows when it last ran.
  const { endCursor, ...result } = await sequentialCore('jikan-reconcile', targets, 0, indexOneJikan, ctx, Config.jikan.titleDelayMs);
  await writeCursor('jikan-reconcile', 0);
  return result;
}
