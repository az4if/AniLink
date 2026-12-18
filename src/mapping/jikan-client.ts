import { Config } from '../config.js';
import { fetchWithHeaders } from '../helpers/fetch.js';
import { parseMalDate, type JikanData, type JikanEpisode } from './episode-fill.js';

/**
 * Client for jikan-edge's `GET /v1/anime/:malId/episodes?page=N`
 * (MyAnimeList's episode list, 100 episodes per page, envelope `{ data, meta }`).
 * jikan-edge answers 60 requests/minute per IP; a 429 carries `Retry-After`.
 */

export type JikanFetchOptions = {
  pageDelayMs?: number;
  maxPages?: number;
  /** Times a 429 is waited out and retried before giving up on the request. */
  maxRetries?: number;
};

export type JikanFetchResult = {
  data: JikanData;
  pageCount: number;
  /** true when jikan-edge answered from an expired copy because MyAnimeList was unreachable. */
  stale: boolean;
  /** MAL has no such id (404 on page 1). Stored as an empty, complete list so it is not re-asked every pass. */
  notFound: boolean;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

function textOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

/** jikan-edge sends MAL's own "Oct 20, 1999"; accept an ISO date too in case that ever changes. */
function airedDate(value: unknown): string | null {
  const text = textOrNull(value);
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) return text;
  return parseMalDate(text);
}

export function normalizeJikanEpisode(raw: unknown): JikanEpisode | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  const number = typeof value.number === 'number' ? value.number : Number(value.number);
  if (!Number.isInteger(number) || number <= 0) return null;
  return {
    number,
    title: textOrNull(value.title),
    titleJapanese: textOrNull(value.titleJapanese),
    aired: airedDate(value.aired),
    // The list page has no synopsis; only the per-episode page does, and that is one request per episode.
    synopsis: textOrNull(value.synopsis),
    filler: value.filler === true,
    recap: value.recap === true
  };
}

/** Normalised, de-duplicated (first wins) and sorted by episode number. */
export function normalizeJikanEpisodes(rows: unknown[]): JikanEpisode[] {
  const byNumber = new Map<number, JikanEpisode>();
  for (const row of rows) {
    const episode = normalizeJikanEpisode(row);
    if (episode && !byNumber.has(episode.number)) byNumber.set(episode.number, episode);
  }
  return [...byNumber.values()].sort((a, b) => a.number - b.number);
}

type PageResult =
  | { kind: 'ok'; episodes: unknown[]; hasNextPage: boolean; stale: boolean }
  | { kind: 'not-found' };

async function fetchPage(malId: number, page: number, maxRetries: number): Promise<PageResult> {
  const url = `${Config.jikan.baseUrl}/v1/anime/${malId}/episodes?page=${page}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetchWithHeaders(url);
    if (res.status === 404) return { kind: 'not-found' };
    if (res.status === 429 && attempt < maxRetries) {
      const retryAfter = Number(res.headers.get('retry-after'));
      // Bounded: a missing/garbage header waits 10 s, a huge one never blocks the queue for minutes.
      const waitMs = Math.min(Math.max(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 10, 1), 60) * 1000;
      await sleep(waitMs);
      continue;
    }
    if (!res.ok) throw new Error(`jikan GET /v1/anime/${malId}/episodes?page=${page} failed: HTTP ${res.status}`);

    const body = (await res.json()) as { data?: unknown; meta?: { stale?: unknown; pagination?: { hasNextPage?: unknown } } };
    if (!body || !Array.isArray(body.data)) throw new Error(`jikan GET /v1/anime/${malId}/episodes?page=${page} returned no data array`);
    return {
      kind: 'ok',
      episodes: body.data,
      hasNextPage: body.meta?.pagination?.hasNextPage === true,
      stale: body.meta?.stale === true
    };
  }
}

/**
 * Fetches every page of one title's episode list.
 *
 * - Failure on page 1 throws (nothing is known, the caller leaves the cache alone).
 * - Failure on a later page returns what was read with `complete: false`: a partial
 *   list must never be mistaken for the whole show (see JikanData).
 * - Reaching `maxPages` while MAL still has more also returns `complete: false`.
 * - A title with no episode information is a valid, complete, empty list.
 */
export async function fetchJikanEpisodes(malId: number, options: JikanFetchOptions = {}): Promise<JikanFetchResult> {
  const pageDelayMs = options.pageDelayMs ?? Config.jikan.pageDelayMs;
  const maxPages = Math.max(1, Math.trunc(options.maxPages ?? Config.jikan.maxPages));
  const maxRetries = options.maxRetries ?? 3;

  const rows: unknown[] = [];
  let stale = false;
  let pageCount = 0;
  let complete = false;

  for (let page = 1; page <= maxPages; page++) {
    let result: PageResult;
    try {
      result = await fetchPage(malId, page, maxRetries);
    } catch (error) {
      if (page === 1) throw error;
      console.error(`[jikan] mal_id=${malId} stopped at page ${page}:`, error instanceof Error ? error.message : error);
      break;
    }

    if (result.kind === 'not-found') {
      if (page === 1) return { data: { episodes: [], complete: true }, pageCount: 0, stale: false, notFound: true };
      break; // a vanished later page: keep what we have, flagged incomplete
    }

    pageCount++;
    rows.push(...result.episodes);
    stale ||= result.stale;
    if (!result.hasNextPage) {
      complete = true;
      break;
    }
    if (page < maxPages) await sleep(pageDelayMs);
  }

  return { data: { episodes: normalizeJikanEpisodes(rows), complete }, pageCount, stale, notFound: false };
}
