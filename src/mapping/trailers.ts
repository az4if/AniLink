/**
 * Collects trailer links from the provider payloads already in cache.
 *
 * `scope` says how precisely a trailer belongs to this title:
 *   entry  -- AniList's own trailer, or the TMDB movie mapped to this title
 *   season -- the TMDB season this title's episodes live in
 *   series -- the whole TMDB/TVDB series; on a later season this may well be
 *             the season 1 trailer, so clients should treat it as a fallback
 * The list is sorted in that order, so `trailers[0]` is the best one.
 */
export type TrailerScope = 'entry' | 'season' | 'series';

export type Trailer = {
  source: 'anilist' | 'tmdb' | 'tvdb';
  scope: TrailerScope;
  site: string; // youtube | vimeo | dailymotion | the link's hostname
  id: string | null;
  url: string;
  thumbnail: string | null;
  name: string | null;
  type: string | null; // Trailer | Teaser (TMDB only)
  language: string | null; // as the provider writes it: "en" (TMDB), "eng" (TVDB)
};

type Json = Record<string, any>;

const SCOPE_ORDER: Record<TrailerScope, number> = { entry: 0, season: 1, series: 2 };

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

const WATCH_URL: Record<string, (id: string) => string> = {
  youtube: (id) => `https://www.youtube.com/watch?v=${id}`,
  vimeo: (id) => `https://vimeo.com/${id}`,
  dailymotion: (id) => `https://www.dailymotion.com/video/${id}`
};

function youtubeThumbnail(id: string): string {
  return `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;
}

/** Builds a trailer from a provider's (site, video id) pair. Unknown sites are dropped: there is no URL to build. */
function fromId(site: unknown, rawId: unknown): Pick<Trailer, 'site' | 'id' | 'url' | 'thumbnail'> | null {
  const name = text(site)?.toLowerCase();
  const id = text(rawId);
  if (!name || !id || !Object.hasOwn(WATCH_URL, name)) return null;
  const safeId = encodeURIComponent(id);
  return { site: name, id, url: WATCH_URL[name](safeId), thumbnail: name === 'youtube' ? youtubeThumbnail(safeId) : null };
}

/** Builds a trailer from a full link (TVDB). Only http(s) links are exposed. */
function fromUrl(value: unknown): Pick<Trailer, 'site' | 'id' | 'url' | 'thumbnail'> | null {
  const raw = text(value);
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.replace(/^(www|m)\./, '');
  let youtubeId: string | null = null;
  if (host === 'youtu.be') youtubeId = url.pathname.split('/')[1] || null;
  else if (host === 'youtube.com') youtubeId = url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|v)\/([^/]+)/)?.[1] ?? null;
  if (youtubeId && /^[\w-]+$/.test(youtubeId)) return fromId('youtube', youtubeId);
  return { site: host, id: null, url: url.toString(), thumbnail: null };
}

function fromAniList(anilist: Json | null): Trailer[] {
  const link = fromId(anilist?.trailer?.site, anilist?.trailer?.id);
  if (!link) return [];
  return [{ source: 'anilist', scope: 'entry', ...link, thumbnail: text(anilist!.trailer.thumbnail) ?? link.thumbnail, name: null, type: null, language: null }];
}

/** TMDB `videos.results`, trailers and teasers only; trailers and official uploads first. */
function fromTmdbVideos(videos: unknown, scope: TrailerScope): Trailer[] {
  const list: Json[] = Array.isArray(videos) ? videos : [];
  const rank = (v: Json) => (v.type === 'Trailer' ? 0 : 2) + (v.official ? 0 : 1);
  return list
    .filter((v) => v?.type === 'Trailer' || v?.type === 'Teaser')
    .sort((a, b) => rank(a) - rank(b))
    .flatMap((v): Trailer[] => {
      const link = fromId(v.site, v.key);
      return link ? [{ source: 'tmdb', scope, ...link, name: text(v.name), type: v.type, language: text(v.iso_639_1) }] : [];
    });
}

function fromTvdb(tvdb: Json | null): Trailer[] {
  const list: Json[] = Array.isArray(tvdb?.raw?.trailers) ? tvdb.raw.trailers : [];
  return list.flatMap((t): Trailer[] => {
    const link = fromUrl(t?.url);
    return link ? [{ source: 'tvdb', scope: 'series', ...link, name: text(t.name), type: null, language: text(t.language) }] : [];
  });
}

export function buildTrailers(input: {
  anilist: Json | null;
  tmdb: Json[]; // every cached TMDB record for this title
  tvdb: Json | null;
  /** TMDB season this title's episodes are in; null when unknown or spread over several. */
  tmdbSeason: number | null;
}): Trailer[] {
  const all: Trailer[] = [...fromAniList(input.anilist)];
  for (const record of input.tmdb) {
    if (record.mediaType === 'movie') {
      all.push(...fromTmdbVideos(record.raw?.videos?.results, 'entry'));
      continue;
    }
    if (input.tmdbSeason !== null) all.push(...fromTmdbVideos(record.seasonVideos?.[input.tmdbSeason], 'season'));
    all.push(...fromTmdbVideos(record.raw?.videos?.results, 'series'));
  }
  all.push(...fromTvdb(input.tvdb));

  // Sort is stable, so source order is kept within a scope; the same video
  // listed twice keeps its most specific entry.
  all.sort((a, b) => SCOPE_ORDER[a.scope] - SCOPE_ORDER[b.scope]);
  const seen = new Set<string>();
  return all.filter((trailer) => {
    const key = trailer.id ? `${trailer.site}:${trailer.id}` : trailer.url;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
