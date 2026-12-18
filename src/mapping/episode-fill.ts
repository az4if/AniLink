import type { MergedEpisode } from './merge.js';

/**
 * Episode gap-filling. Everything here is pure (no DB, no network) so it is
 * unit-testable; merge.ts feeds it the cached provider data.
 *
 * Provider order for one episode record, first hit wins per field:
 *   1. TVDB: the primary list when it has episodes
 *   2. TMDB: the primary list when TVDB has none, otherwise it covers TVDB's blanks and
 *      missing numbers (provider-gapfill.ts)
 *   3. jikan-edge (MyAnimeList) for what is still blank or missing -- source: 'jikan'.
 *      Jikan has no episode images; the merge gives every imageless episode the title's
 *      background afterwards (fillMissingImagesWithBackground, imageSource: 'series-background'),
 *      and when there is no background either, NO_IMAGE_URL if set (imageSource: 'no-image').
 *   4. a generated placeholder, last resort, FINISHED only -- source: 'generated'
 *
 * ani.zip is not an episode source.
 *
 * Every episode that is not plain provider data says so, so a reader can always
 * tell real data from filler and replace it when better data arrives (the whole
 * document is rebuilt on every merge, so a later real episode simply wins).
 */

/** One episode as stored in jikan_cache (already normalised by the jikan client). */
export type JikanEpisode = {
  number: number;
  title: string | null;
  titleJapanese: string | null;
  /** ISO yyyy-mm-dd parsed from MAL's "Oct 20, 1999"; null when MAL has no date. */
  aired: string | null;
  /** Only present when a per-episode detail page was fetched (rate limited, so rare). */
  synopsis: string | null;
  filler: boolean;
  recap: boolean;
};

export type JikanData = {
  episodes: JikanEpisode[];
  /** false while pages are missing: a partial list never proves an episode is absent. */
  complete: boolean;
  /** jikan-edge answered from an expired copy (MyAnimeList was unreachable when it was read). */
  stale?: boolean;
};

export type EpisodeFillOptions = {
  /**
   * Highest episode number Jikan may ADD (see jikanAdditionLimit). null means nothing may be
   * added; blank fields of episodes that already exist can still be filled.
   */
  upTo: number | null;
  /** Fill blank fields and missing numbers from Jikan. Flags are always applied. */
  fillContent: boolean;
};

/**
 * How far Jikan may add episodes.
 *
 * - An airing title: only up to what its feed says has aired (`episodeProgress`), and never past a
 *   known total. With no progress at all nothing is added, so a show never runs ahead of its feed.
 * - Anything else: the confirmed total (AniList's, else the catalog's / a complete Jikan list for
 *   FINISHED titles), or null when there is none.
 */
export function jikanAdditionLimit(input: { airing: boolean; episodeProgress: number | null; expectedCount: number | null }): number | null {
  if (!input.airing) return input.expectedCount;
  if (input.episodeProgress === null) return null;
  return input.expectedCount === null ? input.episodeProgress : Math.min(input.episodeProgress, input.expectedCount);
}

const MONTHS: Record<string, number> = {
  jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12
};

/** MAL prints "Oct 20, 1999". Anything that is not a full date (year only, "Unknown", ...) is null, never a guess. */
export function parseMalDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const match = value.trim().match(/^([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),\s*(\d{4})$/);
  if (!match) return null;
  const month = MONTHS[match[1].toLowerCase()];
  const day = Number(match[2]);
  const year = Number(match[3]);
  if (!month || day < 1 || day > 31) return null;
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) return null;
  return date.toISOString().slice(0, 10);
}

function isBlank(value: string | null | undefined): boolean {
  return value === null || value === undefined || value.trim() === '';
}

/** TVDB/TMDB often carry "Episode 7" or "TBA" instead of a real title; for filling purposes that is blank. */
export function isPlaceholderTitle(title: string | null | undefined): boolean {
  if (isBlank(title)) return true;
  return /^(tba|tbd|episode\s*\d+)$/i.test(title!.trim());
}

/**
 * Applies jikan-edge data to the provider episodes.
 *
 * - filler/recap: set on every provider episode Jikan lists. `false` means
 *   "not marked on MAL", NOT "confirmed canon" (MAL gives no way to tell the
 *   two apart), so clients should only ever badge `true`. Episodes Jikan does
 *   not list stay `null`.
 * - fillContent: a blank title/overview/aired is filled from Jikan, and a
 *   number missing from the list (1..upTo) is added when Jikan has it. This is
 *   what covers a title for which neither TVDB nor TMDB has any episodes. An
 *   added episode has no image (Jikan has none); the merge fills it afterwards.
 */
export function applyJikan(episodes: MergedEpisode[], jikan: JikanData | null, options: EpisodeFillOptions): MergedEpisode[] {
  if (!jikan || jikan.episodes.length === 0) return episodes;
  const byNumber = new Map<number, JikanEpisode>();
  for (const episode of jikan.episodes) if (!byNumber.has(episode.number)) byNumber.set(episode.number, episode);

  const out: MergedEpisode[] = episodes.map((episode) => {
    const extra = byNumber.get(episode.number);
    if (!extra) return { ...episode, filler: episode.filler ?? null, recap: episode.recap ?? null };
    const next: MergedEpisode = { ...episode, filler: extra.filler, recap: extra.recap };
    if (!options.fillContent) return next;

    const filled: NonNullable<MergedEpisode['filled']> = {};
    if (isPlaceholderTitle(next.title) && !isBlank(extra.title)) {
      next.title = extra.title;
      filled.title = 'jikan';
    }
    if (isBlank(next.aired) && extra.aired) {
      next.aired = extra.aired;
      filled.aired = 'jikan';
    }
    if (isBlank(next.overview) && !isBlank(extra.synopsis)) {
      next.overview = extra.synopsis;
      filled.overview = 'jikan';
    }
    if (extra.titleJapanese && !next.titles?.ja) next.titles = { ...(next.titles ?? {}), ja: extra.titleJapanese };
    if (Object.keys(filled).length > 0) next.filled = filled;
    return next;
  });

  if (!options.fillContent || options.upTo === null) return out;

  const have = new Set(out.map((episode) => episode.number));
  const additions: MergedEpisode[] = [];
  for (let number = 1; number <= options.upTo; number++) {
    if (have.has(number)) continue;
    const extra = byNumber.get(number);
    if (!extra) continue;
    const anchor = nearestProviderEpisode(out, number);
    additions.push({
      number,
      // Same TVDB season as the closest real neighbour, with the same offset
      // between canonical and in-season numbering. With no neighbour at all,
      // season 1 / same number is the only coherent default.
      season: anchor?.season ?? 1,
      episode: anchor ? number + (anchor.episode - anchor.number) : number,
      absoluteNumber: null,
      title: extra.title,
      titleEn: null,
      overview: extra.synopsis,
      overviewEn: null,
      aired: extra.aired,
      image: null,
      imageSource: null,
      titles: extra.titleJapanese ? { ja: extra.titleJapanese } : undefined,
      filler: extra.filler,
      recap: extra.recap,
      source: 'jikan'
    });
  }
  return [...out, ...additions].sort((a, b) => a.number - b.number);
}

/** The closest REAL episode of the primary provider: anything added from elsewhere has numbering of its own. */
export function nearestProviderEpisode(episodes: MergedEpisode[], number: number): MergedEpisode | null {
  let best: MergedEpisode | null = null;
  for (const episode of episodes) {
    if (episode.source) continue;
    if (!best || Math.abs(episode.number - number) < Math.abs(best.number - number)) best = episode;
  }
  return best;
}

/** What the placeholder generator needs to know about the title. */
export type PlaceholderContext = {
  enabled: boolean;
  /** AniList status; only 'FINISHED' ever gets placeholders. */
  status: string | null;
  /** AniList format: TV, TV_SHORT, MOVIE, ONA, OVA, SPECIAL, ... */
  format: string | null;
  expectedCount: number | null;
  /** The anime's Japanese name: goes into the placeholder's `title`. null/absent leaves it name-less. */
  animeTitleJa?: string | null;
  /** The anime's English name: goes into the placeholder's `titleEn`. null/absent leaves it name-less. */
  animeTitleEn?: string | null;
  /** AniList's raw fuzzy dates ({ year, month, day }); a partial date is never turned into a day. */
  startDate: unknown;
  endDate: unknown;
};

type FuzzyDate = { year: number; month: number; day: number };

function fullDate(value: unknown): FuzzyDate | null {
  if (!value || typeof value !== 'object') return null;
  const { year, month, day } = value as Record<string, unknown>;
  if (typeof year !== 'number' || typeof month !== 'number' || typeof day !== 'number') return null;
  return { year, month, day };
}

const DAY_MS = 86_400_000;

function toUtc(date: FuzzyDate): number {
  return Date.UTC(date.year, date.month - 1, date.day);
}

function iso(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * Best guess for when episode `number` of `total` aired. Returns null when the
 * start date is not a full date (partial dates are never invented into a day).
 *
 * - start == end: everything released that day.
 * - start < end: spread evenly between the two (right for weekly shows too).
 * - only a start: TV is weekly from it; every other format is all at once.
 */
export function estimateAiredDate(number: number, total: number, format: string | null, startRaw: unknown, endRaw: unknown): string | null {
  const start = fullDate(startRaw);
  if (!start) return null;
  const startMs = toUtc(start);
  const end = fullDate(endRaw);
  if (end) {
    const endMs = toUtc(end);
    if (endMs <= startMs || total <= 1) return iso(startMs);
    const position = (number - 1) / (total - 1);
    return iso(startMs + Math.round(((endMs - startMs) * position) / DAY_MS) * DAY_MS);
  }
  if (format === 'TV' || format === 'TV_SHORT') return iso(startMs + (number - 1) * 7 * DAY_MS);
  return iso(startMs);
}

/**
 * Last resort for a FINISHED title: invents a placeholder for every number up to
 * AniList's total that no provider could supply. They leave here with no image and no
 * description (and carry a generated title, see below); the merge then gives them the title's background (fillMissingImagesWithBackground)
 * and description (fillPlaceholderOverviews). They stay flagged `synthetic`, and an estimated
 * date is flagged `airedEstimated`.
 */
export function generatePlaceholders(episodes: MergedEpisode[], context: PlaceholderContext): MergedEpisode[] {
  if (!context.enabled || context.status !== 'FINISHED') return episodes;
  const total = context.expectedCount;
  if (total === null || total < 1) return episodes;

  const have = new Set(episodes.map((episode) => episode.number));
  const isMovie = context.format === 'MOVIE';
  const nameJa = context.animeTitleJa?.trim() || null;
  const nameEn = context.animeTitleEn?.trim() || null;
  // Movie: "Movie: <name>"; anything else: "Episode <n> - <name>". Without a name: no title / "Episode <n>".
  const label = (number: number, name: string | null): string | null =>
    isMovie ? (name ? `Movie: ${name}` : null) : name ? `Episode ${number} - ${name}` : `Episode ${number}`;
  const additions: MergedEpisode[] = [];
  const last = isMovie ? 1 : total;
  for (let number = 1; number <= last; number++) {
    if (have.has(number)) continue;
    const aired = isMovie
      ? estimateAiredDate(1, 1, context.format, context.startDate, null)
      : estimateAiredDate(number, total, context.format, context.startDate, context.endDate);
    const anchor = nearestProviderEpisode(episodes, number);
    additions.push({
      number,
      season: anchor?.season ?? 1,
      episode: anchor ? number + (anchor.episode - anchor.number) : number,
      absoluteNumber: null,
      title: label(number, nameJa),
      titleEn: label(number, nameEn),
      overview: null,
      overviewEn: null,
      aired,
      image: null,
      imageSource: null,
      filler: null,
      recap: null,
      source: 'generated',
      synthetic: true,
      ...(aired ? { airedEstimated: true } : {})
    });
  }
  if (additions.length === 0) return episodes;
  return [...episodes, ...additions].sort((a, b) => a.number - b.number);
}

/**
 * A generated placeholder has no description of its own, so it carries the title's.
 * Only `synthetic` episodes are touched, and only when their overview is blank; real
 * episodes (even ones with a blank overview) are never given the title's description.
 * With no title description the list comes back unchanged (same array).
 */
export function fillPlaceholderOverviews(episodes: MergedEpisode[], description: string | null): MergedEpisode[] {
  if (isBlank(description)) return episodes;
  return episodes.map((episode) => (episode.synthetic && isBlank(episode.overview) ? { ...episode, overview: description } : episode));
}

export type EpisodesSource = 'none' | 'provider' | 'mixed' | 'generated';

/** One word for how trustworthy the list as a whole is. */
export function summariseEpisodesSource(episodes: MergedEpisode[]): EpisodesSource {
  if (episodes.length === 0) return 'none';
  const generated = episodes.filter((episode) => episode.synthetic).length;
  if (generated === episodes.length) return 'generated';
  const patched = episodes.filter((episode) => episode.synthetic || episode.source || episode.filled).length;
  return patched > 0 ? 'mixed' : 'provider';
}
