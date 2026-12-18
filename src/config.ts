import 'dotenv/config';

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required env var: ${name}`);
  }
  return value;
}

/**
 * NO_IMAGE_URL: the image an episode gets when nothing else is available (no real still and
 * no series background). Unset/blank -> '' -> the feature is off and such episodes keep
 * `image: null`. Anything that is not an absolute http(s) URL is ignored with a warning, so a
 * typo can never put a broken value into every episode.
 */
function noImageUrlFromEnv(): string {
  const value = (process.env.NO_IMAGE_URL ?? '').trim();
  if (value === '') return '';
  if (!/^https?:\/\/\S+$/i.test(value)) {
    console.warn(`[config] NO_IMAGE_URL ignored: "${value}" is not an absolute http(s) URL`);
    return '';
  }
  return value;
}

export const Config = {
  databaseUrl: required('DATABASE_URL'),
  port: Number(process.env.PORT ?? 3000),
  publicUrl: process.env.PUBLIC_URL ?? '',
  // SELF_PING=true -> ping our own /health every 10 min so hosts that sleep
  // on idle (Render free, Hugging Face Spaces, ...) stay warm.
  selfPing: (process.env.SELF_PING ?? 'false').toLowerCase() === 'true',

  tvdb: {
    apiKey: process.env.TVDB_API_KEY ?? '',
    apiPin: process.env.TVDB_API_PIN ?? '',
    // Base URL for the TVDB v4 API itself. NOT the same thing as
    // TVDB_API_KEY (the long-lived credential from
    // thetvdb.com/api-information) and NOT the same thing as the Bearer
    // token the app exchanges that key for at runtime -- see the docstring
    // on getToken() in tvdb-client.ts.
    baseUrl: process.env.TVDB_API_URL ?? 'https://api4.thetvdb.com/v4'
  },

  tmdb: {
    // TMDB v4 Read Access Token. This is deliberately separate from TVDB;
    // an empty value simply skips TMDB enrichment rather than failing a run.
    apiKey: process.env.TMDB_API_KEY ?? '',
    baseUrl: process.env.TMDB_API_URL ?? 'https://api.themoviedb.org/3',
    imageBaseUrl: process.env.TMDB_IMAGE_URL ?? 'https://image.tmdb.org/t/p'
  },

  aniZip: {
    apiUrl: process.env.ANI_ZIP_API_URL ?? 'https://api.ani.zip'
  },

  anilist: {
    apiUrl: process.env.ANILIST_API_URL ?? 'https://graphql.anilist.co'
  },

  // jikan-edge: MyAnimeList episode lists (filler/recap flags and gap-fill data),
  // keyed by MAL id. A hosted Jikan-compatible Worker, not the original Jikan.
  jikan: {
    // trailing slashes are dropped so `${baseUrl}/path` is always well formed
    baseUrl: (process.env.JIKAN_API_URL?.trim() || 'https://jikan.lucashdo.com').replace(/\/+$/, ''),
    // JIKAN_ENABLED=false stops the job that fills jikan_cache (data already cached is still used).
    enabled: (process.env.JIKAN_ENABLED ?? 'true').toLowerCase() !== 'false',
    // Seconds between two titles. jikan-edge allows 60 requests/minute per IP, so
    // anything >= 1 is safe; the default leaves room for the multi-page titles.
    titleDelayMs: Number(process.env.JIKAN_INDEX_DELAY ?? 2) * 1000,
    // Seconds between the pages of ONE title (100 episodes per page).
    pageDelayMs: Number(process.env.JIKAN_PAGE_DELAY ?? 1.1) * 1000,
    // Pages fetched per title at most (100 episodes each). A longer list is stored
    // with complete=false instead of being silently cut.
    maxPages: Number(process.env.JIKAN_MAX_PAGES ?? 60)
  },

  episodes: {
    // Fill blank fields / missing numbers of FINISHED titles from the Jikan cache.
    // Harmless while the cache is empty.
    fillFromJikan: (process.env.EPISODES_FILL_FROM_JIKAN ?? 'true').toLowerCase() === 'true',
    // Cover blanks and missing numbers of the primary provider's list with the other
    // providers' data (TVDB <- TMDB <- ani.zip). See mapping/provider-gapfill.ts.
    fillFromProviders: (process.env.EPISODES_FILL_FROM_PROVIDERS ?? 'true').toLowerCase() === 'true',
    // Generate placeholder episodes (synthetic: true) for what no provider has.
    // Off by default: it changes the output of every finished title it applies to.
    placeholders: (process.env.GENERATE_PLACEHOLDER_EPISODES ?? 'false').toLowerCase() === 'true',
    // Last resort for an episode's thumbnail, after its own provider, the other provider and the
    // series background: this URL (imageSource 'no-image'). '' = not set = no image, as before.
    noImageUrl: noImageUrlFromEnv()
  },

  // Delay after each single "ask this provider for one anime's episode
  // data, get the response, index it" step, before moving to the next id.
  // Shared by the TVDB and TMDB per-id provider loops. See
  // sequential-runner.ts.
  indexDelayMs: Number(process.env.INDEX_DELAY ?? 5) * 1000,

  // All static-file mapping sources. Every one is overridable via env so a
  // fork/mirror URL can be swapped in without touching code.
  sources: {
    // A local, optional archive. Its importer understands common JSON
    // layouts and preserves every original entry in ani_zip_cache.
    aniZipPath: process.env.ANI_ZIP_PATH ?? `${process.cwd()}/ani.zip`,
    animeListMasterXmlUrl:
      process.env.ANIME_LIST_MASTER_XML_URL ??
      'https://raw.githubusercontent.com/Anime-Lists/anime-lists/refs/heads/master/anime-list-master.xml',

    // Fribb-format mapping JSON (anidb_id -> anilist/mal/kitsu/tvdb/tmdb/...).
    // Upstream Fribb/anime-lists repo.
    fribbJsonUrl:
      process.env.FRIBB_JSON_URL ??
      'https://raw.githubusercontent.com/Fribb/anime-lists/refs/heads/master/anime-list-full.json',

    // anime-and-manga/lists -- lean {idAL, idAniDB, idMal} triples, updated
    // daily. Used only as a freshness backfill for ids Fribb hasn't caught
    // up on yet (e.g. an anime that aired days ago) -- never overwrites an
    // id Fribb already supplied.
    animeJsonUrl: process.env.ANIME_JSON_URL ?? 'https://raw.githubusercontent.com/anime-and-manga/lists/main/anime.json',

    // Same repo's currently-airing snapshot -- gives "episodes aired so far"
    // and next-episode timing for the ~300 shows currently airing. See the
    // `airing`/`episodeProgress` column comments in schema.ts for what this
    // can and can't tell you.
    animeAiringJsonUrl:
      process.env.ANIME_AIRING_JSON_URL ?? 'https://raw.githubusercontent.com/anime-and-manga/lists/main/anime-airing.json',

    // cedya77/anime-offline-database -- maintained continuation of the
    // archived manami-project dataset. JSONL (one anime per line, streamed
    // so the ~60 MB file is never held in memory). A URL ending in .json is
    // read as the single-document `-minified.json` variant instead. The
    // .zst variants are NOT supported (Node's zstd support is too recent).
    aodUrl:
      process.env.AOD_URL ??
      'https://github.com/cedya77/anime-offline-database/releases/download/latest/anime-offline-database.jsonl'
  },

  // Safety nets around the remote sources (see sync-guard.ts, guarded-source.ts).
  sync: {
    // Refuse a source whose row count fell by more than this many percent
    // since its last successful run. Airing uses a looser built-in limit
    // because the number of airing shows swings with the season.
    maxDropPercent: Number(process.env.SYNC_MAX_DROP_PERCENT ?? 10),
    // true = ignore "unchanged" detection AND the size guard on every sync.
    // Meant for debugging; prefer POST ...?force=true for a one-off.
    forceRefresh: (process.env.FORCE_SOURCE_REFRESH ?? 'false').toLowerCase() === 'true'
  },

  // Unset or empty -> POST /indexer/* is open, no key required (see
  // requireAdmin in indexer.routes.ts). Set a real value before deploying
  // publicly.
  adminKey: process.env.ADMIN_KEY ?? '',

  // CORS. "*" (the default) allows any origin. Set to a comma-separated
  // allow-list -- e.g. "https://domainone.com,https://domaintwo.com" -- to
  // restrict browser access to those origins only. See src/index.ts for
  // how this is parsed and applied.
  corsOrigin: process.env.CORS_ORIGIN ?? '*',

  // Per-IP rate limit, applied to every route. 0 disables it (unlimited).
  // See src/helpers/rate-limit.ts.
  rateLimit: {
    limit: Number(process.env.RATE_LIMIT ?? 100),
    windowMs: Number(process.env.RATE_LIMIT_WINDOW_SEC ?? 60) * 1000
  },

  // Response compression (Brotli when the client accepts it, gzip otherwise).
  // COMPRESSION=false turns it off, e.g. when a reverse proxy/CDN in front
  // already compresses. See src/helpers/compress.ts.
  compression: {
    enabled: (process.env.COMPRESSION ?? 'true').toLowerCase() !== 'false',
    minBytes: Number(process.env.COMPRESSION_MIN_BYTES ?? 1024),
    brotliQuality: Number(process.env.BROTLI_QUALITY ?? 4)
  },

  // In-process scheduler. Off by default -- on a free-tier host that sleeps
  // when idle, an external pinger (cron-job.org) hitting POST /indexer/*
  // is more reliable than a timer inside a process that might not be
  // running when the timer fires. Turn this on for an always-on host
  // (paid Render, your own machine) if you'd rather not run an external
  // pinger. Either way, the same jobs go through the same priority queues.
  scheduler: {
    enabled: (process.env.ENABLE_SCHEDULER ?? 'false').toLowerCase() === 'true',
    // XML + Fribb + lists-main ids + lists-main airing, all refreshed together
    mappingSyncHours: Number(process.env.MAPPING_SYNC_HOURS ?? 3),
    // Unified pipeline timing.
    providerSyncHours: Number(process.env.PROVIDER_SYNC_HOURS ?? 6),
    providerFullSyncHours: Number(process.env.PROVIDER_FULL_SYNC_HOURS ?? 24 * 30),
    // anime-offline-database catalog refresh. It changes about weekly, and an
    // unchanged file costs one conditional request, so daily is plenty.
    catalogSyncHours: Number(process.env.CATALOG_SYNC_HOURS ?? 24),
    // jikan-edge episode lists (filler/recap flags, gap-fill). Incremental = titles
    // with no cache yet, an incomplete/stale one, or airing and older than a day.
    jikanSyncHours: Number(process.env.JIKAN_SYNC_HOURS ?? 12),
    jikanFullSyncHours: Number(process.env.JIKAN_FULL_SYNC_HOURS ?? 24 * 30)
  }
};
