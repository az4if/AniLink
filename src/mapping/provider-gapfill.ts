import { isPlaceholderTitle, nearestProviderEpisode } from './episode-fill.js';
import type { EpisodeOrigin, MergedEpisode } from './merge.js';

/**
 * How the providers cover each other. Everything here is pure (no DB, no network)
 * so it is unit-testable; merge.ts feeds it the cached provider data and
 * provider-index.ts uses the two small predicates to decide what to fetch.
 *
 * Every provider's list is already expressed in the same canonical episode
 * numbers (the resolver translated TVDB/TMDB seasons back to AniDB numbers),
 * so "episode 7 of TVDB" and "episode 7 of TMDB" are the same episode.
 */

export type ProviderList = { source: 'tvdb' | 'tmdb'; episodes: MergedEpisode[] };

/**
 * The provider whose list is the base: the first (in the order given: TVDB, then
 * TMDB) that actually has episodes. When neither has any, Jikan takes over in
 * episode-fill.ts; ani.zip is never an episode source. A provider that is cached but empty -- a
 * TVDB record that has no regular episodes, say -- must not block the next one.
 */
export function pickPrimaryIndex(lists: ProviderList[]): number {
  const index = lists.findIndex((list) => list.episodes.length > 0);
  return index === -1 ? 0 : index;
}

function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === '';
}

function firstPerNumber(episodes: MergedEpisode[]): Map<number, MergedEpisode> {
  const byNumber = new Map<number, MergedEpisode>();
  for (const episode of episodes) if (!byNumber.has(episode.number)) byNumber.set(episode.number, episode);
  return byNumber;
}

type Lookup = { source: ProviderList['source']; byNumber: Map<number, MergedEpisode> };

function fillBlanks(episode: MergedEpisode, lookups: Lookup[]): MergedEpisode {
  let next = episode;
  const filled: NonNullable<MergedEpisode['filled']> = {};
  for (const { source, byNumber } of lookups) {
    const extra = byNumber.get(episode.number);
    if (!extra) continue;
    // First provider that has the field wins; once filled it is no longer blank.
    if (isPlaceholderTitle(next.title) && !isPlaceholderTitle(extra.title)) {
      next = { ...next, title: extra.title };
      filled.title = source;
    }
    if (isBlank(next.titleEn) && !isBlank(extra.titleEn)) {
      next = { ...next, titleEn: extra.titleEn };
      filled.titleEn = source;
    }
    if (isBlank(next.overview) && !isBlank(extra.overview)) {
      next = { ...next, overview: extra.overview };
      filled.overview = source;
    }
    if (isBlank(next.overviewEn) && !isBlank(extra.overviewEn)) {
      next = { ...next, overviewEn: extra.overviewEn };
      filled.overviewEn = source;
    }
    if (isBlank(next.aired) && !isBlank(extra.aired)) {
      next = { ...next, aired: extra.aired };
      filled.aired = source;
    }
  }
  return Object.keys(filled).length > 0 ? { ...next, filled } : next;
}

/**
 * Covers the holes of the primary list with the other providers' data.
 *
 * - A blank title ("TBA", "Episode 7" count as blank), overview or air date is taken
 *   from the first other provider that has it for the same episode; `filled` says which.
 * - A canonical number the primary lacks (1..upTo) is added from the first other provider
 *   that lists it, with `source` set to that provider. Its season/episode are NOT copied:
 *   another provider's season numbering is not this provider's, so they are derived from the
 *   nearest real episode of the primary exactly like the Jikan additions.
 *
 * `upTo` is the highest number that may be added (the confirmed total, or the aired-so-far
 * count of an airing show); null limits additions to the primary's own range, i.e. only
 * real holes inside it. Nothing the primary already has is ever replaced.
 */
export function fillFromOtherProviders(primary: MergedEpisode[], others: ProviderList[], options: { upTo: number | null }): MergedEpisode[] {
  const lookups: Lookup[] = others
    .filter((list) => list.episodes.length > 0)
    .map((list) => ({ source: list.source, byNumber: firstPerNumber(list.episodes) }));
  if (lookups.length === 0) return primary;

  const filled = primary.map((episode) => fillBlanks(episode, lookups));

  const have = new Set(primary.map((episode) => episode.number));
  const highest = primary.reduce((max, episode) => Math.max(max, episode.number), 0);
  const last = options.upTo ?? highest;
  const additions: MergedEpisode[] = [];
  for (let number = 1; number <= last; number++) {
    if (have.has(number)) continue;
    for (const { source, byNumber } of lookups) {
      const candidate = byNumber.get(number);
      if (!candidate) continue;
      const anchor = nearestProviderEpisode(primary, number);
      additions.push({
        ...candidate,
        season: anchor?.season ?? 1,
        episode: anchor ? number + (anchor.episode - anchor.number) : number,
        imageSource: candidate.image ? source : null,
        source
      });
      break;
    }
  }
  if (additions.length === 0) return filled;
  return [...filled, ...additions].sort((a, b) => a.number - b.number);
}

export type ExpectedCount = { count: number | null; source: 'anilist' | 'catalog' | 'jikan' | null };

function positive(value: number | null | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0;
}

/**
 * The episode total to hold the lists against. AniList is authoritative. When it has
 * no total (or no record at all) a FINISHED title falls back to the offline catalog,
 * then to the size of a COMPLETE Jikan list. An airing/unknown title has no total,
 * so nothing is invented.
 */
export function resolveExpectedCount(input: {
  anilistEpisodes: number | null;
  finished: boolean;
  catalogEpisodes: number | null;
  /** Highest episode number of a complete jikan-edge list; null when the list is missing or partial. */
  jikanCount: number | null;
}): ExpectedCount {
  if (positive(input.anilistEpisodes)) return { count: input.anilistEpisodes, source: 'anilist' };
  if (!input.finished) return { count: null, source: null };
  if (positive(input.catalogEpisodes)) return { count: input.catalogEpisodes, source: 'catalog' };
  if (positive(input.jikanCount)) return { count: input.jikanCount, source: 'jikan' };
  return { count: null, source: null };
}

/**
 * Whether a TVDB list is thin enough that TMDB should be fetched as well: no regular
 * episode at all, or fewer than the known total (AniList's, or the aired-so-far count
 * of an airing show). Unknown total + at least one episode = assume it is fine.
 */
export function providerLooksIncomplete(episodeCount: number, expected: number | null): boolean {
  return episodeCount === 0 || (expected !== null && episodeCount < expected);
}

export type { EpisodeOrigin };
