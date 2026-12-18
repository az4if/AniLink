import { arrayContains, eq, or, sql, type InferSelectModel } from 'drizzle-orm';
import { db, schema } from '../db/index.js';
import { reverseResolveRegular, type Provider } from './resolver.js';
import { buildMappingResponse } from './response.js';
import type { MappingRow } from './xml-parser.js';
import type { TvdbEpisode, TvdbSeriesData } from './tvdb-client.js';
import type { TmdbData, TmdbEpisode } from './tmdb-client.js';
import type { AniZipData } from './ani-zip-client.js';
import type { AniListMedia } from './anilist-client.js';
import { uniqueArtworks } from './artworks.js';
import { buildTrailers } from './trailers.js';
import { hashData } from './data-hash.js';
import { applyJikan, fillPlaceholderOverviews, generatePlaceholders, jikanAdditionLimit, summariseEpisodesSource, type JikanData, type JikanEpisode } from './episode-fill.js';
import { Config } from '../config.js';
import { fillEpisodeImages, fillMissingImagesWithBackground, fillMissingImagesWithNoImage, pickBackgroundImage, type EpisodeImageCandidate, type EpisodeImageSource } from './episode-images.js';
import { fillFromOtherProviders, pickPrimaryIndex, resolveExpectedCount } from './provider-gapfill.js';

type MappingDbRow = InferSelectModel<typeof schema.mapping>;

/** Reshapes a `mapping` DB row (nullable columns) into the plain object resolver.ts expects (non-null offsets/lists, coalesced). */
export function toResolverRow(row: MappingDbRow): MappingRow {
  return {
    anidbId: row.anidbId,
    tvdbId: row.tvdbId,
    tmdbTvId: row.tmdbTvId,
    tmdbMovieIds: row.tmdbMovieIds ?? [],
    imdbIds: row.imdbIds ?? [],
    name: row.title ?? '',
    defaultTvdbSeason: row.defaultTvdbSeason,
    tvdbAbsolute: row.tvdbAbsolute,
    tvdbEpisodeOffset: row.tvdbEpisodeOffset ?? 0,
    defaultTmdbSeason: row.defaultTmdbSeason,
    tmdbAbsolute: row.tmdbAbsolute,
    tmdbEpisodeOffset: row.tmdbEpisodeOffset ?? 0,
    mappingList: row.mappingList ?? []
  };
}

/** Who supplied an episode, or a field of one, when it is not the primary provider's own data. */
export type EpisodeOrigin = 'tvdb' | 'tmdb' | 'jikan';

export type MergedEpisode = {
  number: number; // the canonical AniDB regular-episode number
  season: number; // TVDB season this episode actually lives in
  episode: number; // TVDB episode number within that season
  absoluteNumber: number | null;
  title: string | null;
  titleEn: string | null;
  overview: string | null;
  overviewEn: string | null;
  aired: string | null;
  image: string | null;
  /** Which provider the thumbnail in `image` came from ('series-background' = the title's background, 'no-image' = the NO_IMAGE_URL stand-in; neither is a real still); null when there is no image. */
  imageSource?: EpisodeImageSource | null;
  titles?: Record<string, string>;
  anidbEpisodeId?: number | null;
  tvdbEpisodeId?: number | null;
  runtime?: number | null;
  rating?: number | null;
  summary?: string | null;
  airedUtc?: string | null;
  /**
   * MyAnimeList's filler / recap marks (via jikan-edge). `true` = marked on MAL.
   * `false` = NOT marked, which is not the same as confirmed canon: MAL cannot
   * tell "canon" from "nobody annotated this". `null` = no Jikan data for it.
   */
  filler?: boolean | null;
  recap?: boolean | null;
  /** Where the whole record came from when it is not plain provider data. */
  source?: EpisodeOrigin | 'generated';
  /** Placeholder made from the episode total; carries no image or description of its own. */
  synthetic?: boolean;
  /** `aired` is a guess from the title's start/end dates, not a real air date. */
  airedEstimated?: boolean;
  /** Fields of a provider episode that were blank and filled from another provider. */
  filled?: { title?: EpisodeOrigin; titleEn?: EpisodeOrigin; overview?: EpisodeOrigin; overviewEn?: EpisodeOrigin; aired?: EpisodeOrigin };
};

/**
 * Builds the public episode list for one anime from TVDB's raw episode
 * list, translating each TVDB (season, episode) back into the AniDB
 * regular-episode number it corresponds to via reverseResolveRegular().
 *
 * Absolute-numbered shows (tvdbAbsolute) skip the resolver entirely --
 * TVDB's own `absoluteNumber` field on each episode IS the canonical
 * number for those, no arithmetic needed (see reverseResolveRegular's
 * docstring). Specials are excluded: the resolver is deliberately scoped
 * to regular episodes only (see CONTRIBUTING.md -- AniDB's
 * special/OVA/trailer numbering has no reverse-mappable TVDB equivalent,
 * not supported for v1).
 *
 * Exported (rather than folded into mergeTvdbIntoAnime) so it's directly
 * unit-testable without a live DB -- see test/merge.test.ts.
 */
/**
 * Resolves an episode's canonical (AniDB-regular-style) number for either
 * TVDB or TMDB, honoring the same priority the forward resolver documents:
 * mapping-list overrides > absolute numbering. This matters for shows like
 * Rizelmine (anidb_id 19) that use absolute numbering by default BUT have
 * explicit mapping-list ranges for part of their run -- those explicit
 * ranges are curated, authoritative data and must win over TVDB/TMDB's own
 * absoluteNumber field, not the other way around.
 *
 * Also guards against a real bug this fixed: for absolute-numbered shows,
 * `ep.absoluteNumber` is only meaningful for the main numbered sequence.
 * TVDB/TMDB routinely set it to 0 (or leave it null) for season-0 content
 * (specials, OVAs, movies bundled under the same series id) since those
 * were never part of the absolute count to begin with -- using it blindly
 * leaked specials/OVAs/movies into the exposed episode list, all
 * colliding on canonical number 0.
 */
function resolveCanonicalNumber(
  row: MappingRow,
  ep: { seasonNumber: number; number: number; absoluteNumber: number | null },
  target: Provider
): number | null {
  const viaMappingList = reverseResolveRegular(row, { season: ep.seasonNumber, number: ep.number }, target);
  if (viaMappingList !== null) return viaMappingList;

  const usesAbsolute = target === 'tvdb' ? row.tvdbAbsolute : row.tmdbAbsolute;
  if (usesAbsolute && ep.seasonNumber !== 0 && ep.absoluteNumber !== null && ep.absoluteNumber > 0) {
    return ep.absoluteNumber;
  }

  return null;
}

export function buildEpisodes(row: MappingRow, episodes: TvdbEpisode[]): MergedEpisode[] {
  const out: MergedEpisode[] = [];

  for (const ep of episodes) {
    const number = resolveCanonicalNumber(row, { seasonNumber: ep.seasonNumber, number: ep.number, absoluteNumber: ep.absoluteNumber }, 'tvdb');
    if (number === null || number === undefined) continue;

    out.push({
      number,
      season: ep.seasonNumber,
      episode: ep.number,
      absoluteNumber: ep.absoluteNumber,
      title: ep.name,
      titleEn: ep.titleEn,
      overview: ep.overview,
      overviewEn: ep.overviewEn,
      aired: ep.aired,
      image: ep.image
    });
  }

  return out.sort((a, b) => a.number - b.number);
}

/**
 * An airing feed's episodeProgress is the highest episode that is actually
 * available now. Providers often expose scheduled/future episodes early;
 * those must never reach the public index until the feed advances.
 */
export function limitToAiredProgress(row: Pick<MappingDbRow, 'airing' | 'episodeProgress'>, episodes: MergedEpisode[]): MergedEpisode[] {
  if (!row.airing || row.episodeProgress === null) return episodes;
  return episodes.filter((episode) => episode.number <= row.episodeProgress!);
}

/**
 * Defense-in-depth, independent of resolveCanonicalNumber's own fix: if
 * AniList reports a known episode count for this title and the resolved
 * list still somehow has MORE regular episodes than that (a provider
 * mis-numbering something, a stale mapping-list entry, anything not caught
 * upstream), drop whatever falls beyond that confirmed count instead of
 * exposing it. Same "trust the more authoritative bound" approach as
 * limitToAiredProgress above, just for the finished-show case instead of
 * the currently-airing one -- the two never conflict, since a title is
 * only ever covered by one or the other (airing shows usually have no
 * confirmed AniList total yet; finished shows have no episodeProgress).
 */
export function capToExpectedEpisodeCount(expectedEpisodeCount: number | null, episodes: MergedEpisode[]): MergedEpisode[] {
  if (expectedEpisodeCount === null) return episodes;
  return episodes.filter((episode) => episode.number <= expectedEpisodeCount);
}

/** TMDB has no native absolute-number field; tmdb-client derives a stable
 * positive-season absolute order for XML mappings that use it. */
export function buildTmdbEpisodes(row: MappingRow, episodes: TmdbEpisode[]): MergedEpisode[] {
  const out: MergedEpisode[] = [];
  for (const ep of episodes) {
    const number = resolveCanonicalNumber(row, { seasonNumber: ep.seasonNumber, number: ep.number, absoluteNumber: ep.absoluteNumber }, 'tmdb');
    if (number === null || number === undefined) continue;
    out.push({
      number,
      season: ep.seasonNumber,
      episode: ep.number,
      absoluteNumber: ep.absoluteNumber,
      title: ep.name,
      titleEn: null,
      overview: ep.overview,
      overviewEn: null,
      aired: ep.aired,
      image: ep.image
    });
  }
  return out.sort((a, b) => a.number - b.number);
}

/**
 * The one TMDB season holding all of this title's episodes, else null. Uses the
 * episode mapping when it resolves any, otherwise the row's default season.
 */
export function singleTmdbSeason(
  row: Pick<MappingDbRow, 'defaultTmdbSeason' | 'tmdbAbsolute'>,
  episodes: MergedEpisode[]
): number | null {
  const seasons = new Set(episodes.map((episode) => episode.season).filter((season) => season > 0));
  if (seasons.size > 0) return seasons.size === 1 ? [...seasons][0] : null;
  return !row.tmdbAbsolute && row.defaultTmdbSeason ? row.defaultTmdbSeason : null;
}

async function cacheFor(row: MappingDbRow) {
  const tvdb = row.tvdbId
    ? await db.query.tvdbCache.findFirst({ where: eq(schema.tvdbCache.tvdbId, row.tvdbId) })
    : undefined;
  const tmdbKeys = [
    ...(row.tmdbTvId ? [`tv:${row.tmdbTvId}`] : []),
    ...(row.tmdbMovieIds ?? []).map((id) => `movie:${id}`)
  ];
  const tmdb = await Promise.all(tmdbKeys.map((cacheKey) => db.query.tmdbCache.findFirst({ where: eq(schema.tmdbCache.cacheKey, cacheKey) })));
  const aniZip = await db.query.aniZipCache.findFirst({ where: eq(schema.aniZipCache.anidbId, row.anidbId) });
  const anilist = row.anilistId
    ? await db.query.anilistCache.findFirst({ where: eq(schema.anilistCache.anilistId, row.anilistId) })
    : undefined;
  const jikan = row.malId
    ? await db.query.jikanCache.findFirst({ where: eq(schema.jikanCache.malId, row.malId) })
    : undefined;
  const segments = await db.query.animeSegment.findMany({ where: eq(schema.animeSegment.anidbId, row.anidbId) });
  // The offline catalog is one more provider: status, total and a poster for titles the others miss.
  const catalogMatches = await db.query.catalogEntry.findMany({
    where: or(
      eq(schema.catalogEntry.anidbId, row.anidbId),
      row.anilistId ? eq(schema.catalogEntry.anilistId, row.anilistId) : undefined,
      row.malId ? eq(schema.catalogEntry.malId, row.malId) : undefined
    ),
    limit: 5
  });
  const catalog =
    catalogMatches.find((entry) => entry.anidbId === row.anidbId) ??
    catalogMatches.find((entry) => row.anilistId !== null && entry.anilistId === row.anilistId) ??
    catalogMatches[0] ??
    null;
  return {
    tvdb: (tvdb?.rawData ?? null) as TvdbSeriesData | null,
    tmdb: tmdb.filter((entry): entry is NonNullable<typeof entry> => Boolean(entry?.rawData)).map((entry) => entry.rawData as TmdbData),
    aniZip: (aniZip?.apiData ?? null) as AniZipData | null,
    anilist: (anilist?.rawData ?? null) as AniListMedia | null,
    jikan: jikan ? ({ episodes: (jikan.rawData as { episodes?: JikanEpisode[] }).episodes ?? [], complete: jikan.complete, stale: jikan.stale } satisfies JikanData) : null,
    segments,
    catalog
  };
}

function firstText(...values: Array<string | null | undefined>): string | null {
  for (const value of values) if (typeof value === 'string' && value.trim() !== '') return value;
  return null;
}

/** Rebuilds one public document from whichever provider caches are present. */
export async function remergeAnime(anidbId: number, freshTvdb?: TvdbSeriesData): Promise<void> {
  const row = await db.query.mapping.findFirst({ where: eq(schema.mapping.anidbId, anidbId) });
  if (!row) return;
  const cached = await cacheFor(row);
  const tvdb = freshTvdb ?? cached.tvdb;
  const tmdb = cached.tmdb.find((entry) => entry.mediaType === 'tv') ?? cached.tmdb[0] ?? null;
  const aniZip = cached.aniZip;
  const anilist = cached.anilist;
  const catalog = cached.catalog;
  const jikan = cached.jikan;
  if (!tvdb && !tmdb && !aniZip && !anilist && !catalog) return;

  const resolverRow = toResolverRow(row);
  // TVDB wins for metadata/episodes where it exists. TMDB is a true
  // fallback for the 56% without TVDB, while its artwork is retained in all
  // cases so clients can choose their preferred provider.
  const primary = tvdb ?? tmdb;
  const fallbackImage = aniZip?.artworks.find((artwork) => artwork.type === 'poster')?.url ?? aniZip?.artworks[0]?.url ?? null;
  // The episode list is built from ONE base provider -- TVDB when it has episodes, else TMDB --
  // and TMDB then covers TVDB's holes: blank titles/overviews/dates and missing numbers
  // (provider-gapfill.ts). Thumbnails fall back per episode number the same way, and
  // `imageSource` records which provider supplied each one. When neither TVDB nor TMDB has
  // episodes, Jikan supplies them below. ani.zip is NOT an episode source.
  const imageCandidates: (EpisodeImageCandidate<MergedEpisode> & { source: 'tvdb' | 'tmdb' })[] = [
    { source: 'tvdb', episodes: tvdb ? buildEpisodes(resolverRow, tvdb.episodes) : [] },
    { source: 'tmdb', episodes: tmdb ? buildTmdbEpisodes(resolverRow, tmdb.episodes) : [] }
  ];
  const primaryIndex = pickPrimaryIndex(imageCandidates);
  const baseEpisodes: MergedEpisode[] = fillEpisodeImages(
    imageCandidates[primaryIndex],
    imageCandidates.filter((_, index) => index !== primaryIndex)
  );

  // The anime's name (also the public `title`): placeholders use it in their titles below.
  const title = aniZip?.titles.en ?? aniZip?.titles['x-jat'] ?? aniZip?.titles.ja ?? row.title ?? catalog?.title ?? null;
  // Names for the placeholder titles: `title` carries the Japanese name, `titleEn` the English one.
  // Without a Japanese name `title` falls back to the general title; without an English name `titleEn`
  // falls back to the romaji name, then to the general title.
  const placeholderTitleJa = firstText(aniZip?.titles.ja, anilist?.title.native, title);
  const placeholderTitleEn = firstText(aniZip?.titles.en, anilist?.title.english, aniZip?.titles['x-jat'], anilist?.title.romaji, title);
  // The title's description: the base provider's, else the other one's. Placeholders reuse it below.
  const description = firstText(primary?.overview, tvdb && tmdb ? tmdb.overview : null);

  // Status and total: AniList first; a title AniList lacks (or has no total for) falls back to the
  // offline catalog, then the size of a complete Jikan list. Only AniList's total may CUT a provider
  // list; a fallback total only bounds what may be added, so a wrong catalog count can never drop
  // real episodes.
  const status = anilist?.status ?? catalog?.status ?? null;
  const finished = status === 'FINISHED';
  const expected = resolveExpectedCount({
    anilistEpisodes: anilist?.episodes ?? null,
    finished,
    catalogEpisodes: catalog?.episodes ?? null,
    jikanCount: jikan?.complete && jikan.episodes.length > 0 ? Math.max(...jikan.episodes.map((episode) => episode.number)) : null
  });
  const expectedEpisodeCount = expected.count;
  const providerEpisodes: MergedEpisode[] = Config.episodes.fillFromProviders
    ? fillFromOtherProviders(
        baseEpisodes,
        imageCandidates.filter((_, index) => index !== primaryIndex),
        { upTo: expectedEpisodeCount ?? (row.airing ? row.episodeProgress : null) }
      )
    : baseEpisodes;
  const episodeCountBeforeCap = limitToAiredProgress(row, providerEpisodes);
  const capped = capToExpectedEpisodeCount(expected.source === 'anilist' ? expectedEpisodeCount : null, episodeCountBeforeCap);
  // 1) Jikan: filler/recap flags for everything it lists, plus blanks and missing numbers. This is
  //    what supplies the episodes of a title neither TVDB nor TMDB has any for. An airing show is
  //    only ever filled up to its feed's progress (jikanAdditionLimit), so it never runs ahead of it.
  const withJikan = applyJikan(capped, cached.jikan, {
    upTo: jikanAdditionLimit({ airing: row.airing, episodeProgress: row.episodeProgress, expectedCount: expectedEpisodeCount }),
    fillContent: Config.episodes.fillFromJikan
  });
  // 2) placeholders for whatever is still missing, FINISHED only and off unless enabled.
  const withPlaceholders = generatePlaceholders(withJikan, {
    enabled: Config.episodes.placeholders,
    status,
    format: anilist?.format ?? catalog?.type ?? row.type ?? null,
    expectedCount: expectedEpisodeCount,
    animeTitleJa: placeholderTitleJa,
    animeTitleEn: placeholderTitleEn,
    startDate: (anilist?.raw as { startDate?: unknown } | undefined)?.startDate ?? null,
    endDate: (anilist?.raw as { endDate?: unknown } | undefined)?.endDate ?? null
  });
  // 3) Last links of the chain, for every episode that still lacks them -- Jikan's and the generated
  //    placeholders have neither, TVDB/TMDB miss some images: the thumbnail falls back to the title's
  //    background (TVDB's, else TMDB's, imageSource 'series-background'); a placeholder carries the
  //    title's description. Real data is never replaced, and `synthetic`/`source` keep saying what is filler.
  //    If even the background is missing, NO_IMAGE_URL (when set) is the very last resort
  //    (imageSource 'no-image'); unset, those episodes keep `image: null`.
  const episodes = fillPlaceholderOverviews(
    fillMissingImagesWithNoImage(
      fillMissingImagesWithBackground(withPlaceholders, pickBackgroundImage([tvdb?.artworks, tmdb?.artworks])),
      Config.episodes.noImageUrl
    ),
    description
  );
  // Validation counts REAL episodes only: a list padded with placeholders must
  // still read as 'partial', otherwise the filler would hide the very gap it covers.
  const realEpisodeCount = episodes.filter((episode) => !episode.synthetic).length;
  const episodeCountStatus = expectedEpisodeCount === null
    ? 'unknown'
    : realEpisodeCount === expectedEpisodeCount
      ? 'match'
      : realEpisodeCount < expectedEpisodeCount
        ? 'partial'
        : 'provider-extra';
  const relatedSpecials = cached.segments
    .filter((segment) => ['OVA', 'ONA', 'SPECIAL'].includes(segment.format ?? ''))
    .map((segment) => ({
      anilistId: segment.anilistId,
      relationType: segment.relationType,
      format: segment.format,
      title: segment.title,
      startDate: segment.startDate,
      endDate: segment.endDate,
      episodeCount: segment.episodeEnd,
      confidence: segment.confidence
    }));
  const data = {
    ...buildMappingResponse(row),
    title,
    titles: aniZip?.titles ?? {},
    // The base provider's value, else the other one's, else ani.zip's poster, else the catalog's.
    description,
    image: firstText(primary?.image, tvdb && tmdb ? tmdb.image : null, fallbackImage, catalog?.picture),
    episodes,
    episodesSource: summariseEpisodesSource(episodes),
    episodeCount: row.airing ? (row.episodeProgress === null ? null : Math.min(expectedEpisodeCount ?? row.episodeProgress, row.episodeProgress)) : expectedEpisodeCount,
    specialCount: aniZip?.specialCount ?? null,
    artworks: uniqueArtworks([...(tvdb?.artworks ?? []), ...cached.tmdb.flatMap((entry) => entry.artworks ?? []), ...(aniZip?.artworks ?? [])]),
    anilist: anilist
      ? {
          id: anilist.id,
          malId: anilist.idMal,
          title: anilist.title,
          synonyms: anilist.synonyms,
          format: anilist.format,
          status: anilist.status,
          episodes: anilist.episodes,
          duration: anilist.duration,
          startDate: anilist.startDate,
          endDate: anilist.endDate,
          nextAiringEpisode: anilist.nextAiringEpisode,
          siteUrl: anilist.siteUrl,
          relations: anilist.relations,
          validation: { expectedEpisodeCount, expectedEpisodeCountSource: expected.source, indexedEpisodeCount: realEpisodeCount, generatedEpisodeCount: episodes.length - realEpisodeCount, episodeCountStatus }
        }
      : null,
    relatedSpecials,
    trailers: buildTrailers({
      anilist,
      tmdb: cached.tmdb,
      tvdb,
      tmdbSeason: singleTmdbSeason(row, imageCandidates[1].episodes)
    }),
    providers: {
      tvdb: tvdb ? { id: row.tvdbId, status: tvdb.status, cached: true } : null,
      tmdb: tmdb ? { id: tmdb.id, mediaType: tmdb.mediaType, status: tmdb.status, cached: true } : null,
      aniZip: aniZip ? { cached: true, url: aniZip.sourceUrl, episodeCount: aniZip.episodeCount, specialCount: aniZip.specialCount } : null,
      anilist: anilist ? { id: anilist.id, status: anilist.status, cached: true } : null,
      catalog: catalog ? { key: catalog.key, status: catalog.status, cached: true } : null,
      jikan: jikan ? { malId: row.malId, complete: jikan.complete, episodeCount: jikan.episodes.length, stale: jikan.stale ?? false } : null
    }
  };

  // `updated_at` moves on every re-merge; `changed_at` only when `data` really
  // changed (hash differs), which is what incremental readers poll on.
  const now = new Date();
  const dataHash = hashData(data);
  await db
    .insert(schema.anime)
    .values({ anidbId: row.anidbId, anilistId: row.anilistId, malId: row.malId, tvdbId: row.tvdbId, data, dataHash, updatedAt: now, changedAt: now })
    .onConflictDoUpdate({
      target: schema.anime.anidbId,
      set: {
        anilistId: row.anilistId,
        malId: row.malId,
        tvdbId: row.tvdbId,
        data,
        dataHash,
        updatedAt: now,
        // Qualified on purpose: unqualified names are ambiguous against `excluded` in ON CONFLICT.
        changedAt: sql.raw('CASE WHEN anime.data_hash IS DISTINCT FROM excluded.data_hash THEN excluded.changed_at ELSE anime.changed_at END')
      }
    });
}

/**
 * Re-merges every `mapping` row pointing at `tvdbId` into `anime.data`
 * (the /mappings response shape, richer version) using freshly-fetched
 * TVDB data. Processes the full set rather than assuming one row per
 * tvdb_id -- more than one AniDB entry can share a tvdb_id (e.g. Ghost in
 * the Shell's several cuts, see tvdb-targets.ts), and each needs its own
 * merged row since resolver output depends on the AniDB-side mapping
 * (mapping-list, offset), not just the TVDB id.
 *
 * `mappings.routes.ts` already prefers `anime.data` over the plain
 * `mapping` row when present, so once this runs for a title, GET
 * /mappings for it starts returning description/image/episodes with no
 * route change needed.
 */
export async function mergeTvdbIntoAnime(tvdbId: number, series: TvdbSeriesData): Promise<void> {
  const rows = await db.query.mapping.findMany({ where: eq(schema.mapping.tvdbId, tvdbId) });
  // `series` stays part of the signature for callers/tests and documents
  // which fresh payload triggered this remerge; the cache is the shared
  // source used to join TVDB and TMDB consistently.
  void series;
  await Promise.all(rows.map((row) => remergeAnime(row.anidbId, series)));
}

/** Re-merge every AniDB entry sharing a TMDB TV/movie record. */
export async function mergeTmdbIntoAnime(tmdbId: number, mediaType: 'tv' | 'movie'): Promise<void> {
  const where = mediaType === 'tv' ? eq(schema.mapping.tmdbTvId, tmdbId) : arrayContains(schema.mapping.tmdbMovieIds, [tmdbId]);
  const rows = await db.query.mapping.findMany({ where: or(where) });
  await Promise.all(rows.map((row) => remergeAnime(row.anidbId)));
}
