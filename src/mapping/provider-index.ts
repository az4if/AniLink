import { eq } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { fetchTvdbSeries } from './tvdb-client.js';
import { fetchTmdb } from './tmdb-client.js';
import { indexOneAniZip } from './ani-zip-index.js';
import { indexAniListForAnime } from './anilist-index.js';
import { buildEpisodes, remergeAnime, toResolverRow } from './merge.js';
import { providerLooksIncomplete } from './provider-gapfill.js';
import type { AniListMedia } from './anilist-client.js';
import type { TvdbSeriesData } from './tvdb-client.js';
import { runSequential } from './sequential-runner.js';
import { Config } from '../config.js';
import type { YieldCtx } from './chunked-runner.js';

export type ProviderTarget = { anidbId: number };

/**
 * One title, one ordered pipeline:
 *   1. TVDB when a TVDB ID is mapped.
 *   2. TMDB when a TMDB ID is mapped and there is no TVDB ID, TVDB failed, or the TVDB
 *      list is empty/short of the known total (so TMDB can cover it in the merge).
 *   3. ani.zip always, using AniList -> MAL -> Kitsu -> AniDB lookup. It supplies titles,
 *      artwork and ID gap fills only: episodes come from TVDB, then TMDB, then Jikan
 *      (indexed by its own job, jikan-index.ts).
 *
 * The remote enrichment can fill IDs for a title that initially had neither
 * provider. Those newly discovered IDs are picked up by the next incremental
 * pass, keeping one predictable provider pass per title.
 */
export async function getProviderSyncTargets(mode: 'incremental' | 'full'): Promise<ProviderTarget[]> {
  const [mappings, tvdbCached, tmdbCached, aniZipCached, anilistCached] = await Promise.all([
    db.query.mapping.findMany({ columns: { anidbId: true, anilistId: true, tvdbId: true, tmdbTvId: true, tmdbMovieIds: true, airing: true } }),
    db.query.tvdbCache.findMany({ columns: { tvdbId: true } }),
    db.query.tmdbCache.findMany({ columns: { cacheKey: true } }),
    db.query.aniZipCache.findMany({ columns: { anidbId: true, apiData: true } }),
    db.query.anilistCache.findMany({ columns: { anilistId: true } })
  ]);
  const tvdbIds = new Set(tvdbCached.map((entry) => entry.tvdbId));
  const tmdbKeys = new Set(tmdbCached.map((entry) => entry.cacheKey));
  const aniZipIds = new Set(aniZipCached.filter((entry) => entry.apiData).map((entry) => entry.anidbId));
  const anilistIds = new Set(anilistCached.map((entry) => entry.anilistId));

  return mappings
    .filter((row) => {
      if (mode === 'full' || row.airing) return true;
      const providerCached = row.tvdbId
        ? tvdbIds.has(row.tvdbId)
        : row.tmdbTvId
          ? tmdbKeys.has(`tv:${row.tmdbTvId}`)
          : (row.tmdbMovieIds ?? []).length > 0
            ? (row.tmdbMovieIds ?? []).every((id) => tmdbKeys.has(`movie:${id}`))
            : true;
      return !providerCached || !aniZipIds.has(row.anidbId) || (row.anilistId !== null && !anilistIds.has(row.anilistId));
    })
    .map((row) => ({ anidbId: row.anidbId }))
    .sort((a, b) => a.anidbId - b.anidbId);
}

async function cacheTvdb(tvdbId: number): Promise<TvdbSeriesData> {
  const series = await fetchTvdbSeries(tvdbId);
  await db
    .insert(schema.tvdbCache)
    .values({ tvdbId, rawData: series, status: series.status, lastScrapedAt: new Date() })
    .onConflictDoUpdate({ target: schema.tvdbCache.tvdbId, set: { rawData: series, status: series.status, lastScrapedAt: new Date() } });
  return series;
}

async function cacheTmdb(tmdbId: number, mediaType: 'tv' | 'movie'): Promise<void> {
  const data = await fetchTmdb(tmdbId, mediaType);
  const cacheKey = `${mediaType}:${tmdbId}`;
  await db
    .insert(schema.tmdbCache)
    .values({ cacheKey, tmdbId, mediaType, rawData: data, status: data.status, lastScrapedAt: new Date() })
    .onConflictDoUpdate({ target: schema.tmdbCache.cacheKey, set: { rawData: data, status: data.status, lastScrapedAt: new Date() } });
}

async function indexOneProvider(target: ProviderTarget): Promise<void> {
  const row = await db.query.mapping.findFirst({ where: eq(schema.mapping.anidbId, target.anidbId) });
  if (!row) return;

  let media: AniListMedia | null = null;
  if (row.anilistId) {
    try {
      media = await indexAniListForAnime(row.anidbId, row.anilistId);
    } catch (error) {
      // Provider enrichment must continue when AniList is briefly unavailable.
      console.error(`[provider-index] AniList stage failed for anidb_id=${row.anidbId}:`, error instanceof Error ? error.message : error);
    }
  }

  // TVDB first. TMDB is not only for titles without a TVDB id: it also runs when TVDB could not be
  // read, or came back with no regular episodes / fewer than the known total, because the merge
  // covers a thin TVDB list from the TMDB cache (provider-gapfill.ts) and there is nothing to
  // cover it with unless TMDB was fetched. Each stage has its own try/catch: ani.zip still runs
  // below, and its titles/artwork are useful even when a paid provider is temporarily unavailable.
  let tvdbSeries: TvdbSeriesData | null = null;
  try {
    if (row.tvdbId) {
      if (Config.tvdb.apiKey) tvdbSeries = await cacheTvdb(row.tvdbId);
      else console.warn(`[provider-index] TVDB_API_KEY is not set; skipped tvdb_id=${row.tvdbId}`);
    }
  } catch (error) {
    console.error(`[provider-index] TVDB stage failed for anidb_id=${row.anidbId}:`, error instanceof Error ? error.message : error);
  }

  const hasTmdb = Boolean(row.tmdbTvId) || (row.tmdbMovieIds ?? []).length > 0;
  const expected = media?.episodes ?? (row.airing ? row.episodeProgress : null);
  const tvdbThin = !tvdbSeries || providerLooksIncomplete(buildEpisodes(toResolverRow(row), tvdbSeries.episodes).length, expected);
  if (hasTmdb && (!row.tvdbId || tvdbThin)) {
    try {
      if (!Config.tmdb.apiKey) {
        console.warn(`[provider-index] TMDB_API_KEY is not set; skipped anidb_id=${row.anidbId}`);
      } else if (row.tmdbTvId) {
        await cacheTmdb(row.tmdbTvId, 'tv');
      } else {
        for (const tmdbId of row.tmdbMovieIds ?? []) await cacheTmdb(tmdbId, 'movie');
      }
    } catch (error) {
      console.error(`[provider-index] TMDB stage failed for anidb_id=${row.anidbId}:`, error instanceof Error ? error.message : error);
    }
  }

  await indexOneAniZip({
    anidbId: row.anidbId,
    lookup: row.anilistId ? 'anilist_id' : row.malId ? 'mal_id' : row.kitsuId ? 'kitsu_id' : 'anidb_id',
    value: row.anilistId ?? row.malId ?? row.kitsuId ?? row.anidbId
  });
  await remergeAnime(row.anidbId);
}

export async function runProviderSync(mode: 'incremental' | 'full', ctx?: YieldCtx) {
  const targets = await getProviderSyncTargets(mode);
  const jobName = mode === 'full' ? 'provider-full-reconcile' : 'provider-reconcile';
  return runSequential(jobName, targets, indexOneProvider, ctx, Config.indexDelayMs);
}
