import type { Artwork } from './artworks.js';

/**
 * Where an episode's `image` came from.
 *
 * - `tvdb` / `tmdb`: a real episode thumbnail from that provider.
 * - `series-background`: NOT a thumbnail. An episode that no provider has a real
 *   still for (Jikan has no episode images at all, and TVDB/TMDB miss some)
 *   carries the title's background artwork instead (TVDB's, else TMDB's).
 *   Clients that want to treat it differently from a real still can key on this value.
 * - `no-image`: NOT a thumbnail either. The very last resort: an episode that still has
 *   nothing -- no real still and no series background (placeholders included) -- gets the
 *   deployment's NO_IMAGE_URL. Only produced when that env var is set.
 * - `anilist` / `kitsu` are reserved for sources that are not wired up yet
 *   (AniList `streamingEpisodes`, Kitsu `/anime/{id}/episodes`); nothing
 *   produces them today, so adding them later is not a response-shape change.
 *
 * ani.zip is deliberately not a source of episode data any more.
 */
export type EpisodeImageSource = 'tvdb' | 'tmdb' | 'anilist' | 'kitsu' | 'series-background' | 'no-image';

/** One provider's episode list, tagged with who it is. */
export type EpisodeImageCandidate<T extends EpisodeImageLike> = {
  source: EpisodeImageSource;
  episodes: T[];
};

type EpisodeImageLike = { number: number; image: string | null };

function hasImage(image: string | null | undefined): image is string {
  return typeof image === 'string' && image.trim() !== '';
}

/**
 * Gives every episode of the primary provider a thumbnail, falling back to the
 * other providers' thumbnail for the SAME canonical episode number when the
 * primary has none, and records where each thumbnail came from.
 *
 * - The primary's own image always wins; `imageSource` is then the primary.
 * - Otherwise the first fallback (in the order given) that has an image for
 *   that canonical number is used, and `imageSource` is that fallback.
 * - If nobody has one, `image` and `imageSource` are both `null`. We never
 *   invent a thumbnail -- clients decide whether to show the series poster.
 *
 * Only `image` and `imageSource` are touched; every other episode field is
 * passed through untouched, so this cannot change which episode a record is.
 * Matching is by canonical `number`, the same key `enrichEpisodes` already
 * uses to join ani.zip onto TVDB.
 */
export function fillEpisodeImages<T extends EpisodeImageLike>(
  primary: EpisodeImageCandidate<T>,
  fallbacks: EpisodeImageCandidate<EpisodeImageLike>[]
): Array<T & { imageSource: EpisodeImageSource | null }> {
  const lookups = fallbacks.map((fallback) => {
    const byNumber = new Map<number, string>();
    for (const episode of fallback.episodes) {
      // first image per number wins, so a duplicate number can't override it
      if (hasImage(episode.image) && !byNumber.has(episode.number)) {
        byNumber.set(episode.number, episode.image);
      }
    }
    return { source: fallback.source, byNumber };
  });

  return primary.episodes.map((episode) => {
    if (hasImage(episode.image)) {
      return { ...episode, imageSource: primary.source };
    }
    for (const lookup of lookups) {
      const image = lookup.byNumber.get(episode.number);
      if (image) return { ...episode, image, imageSource: lookup.source };
    }
    return { ...episode, image: null, imageSource: null };
  });
}

/** A banner strip (e.g. TVDB's 758x140) is far too wide to stand in for an episode still. */
const BANNER_RATIO = 2.4;

function isBanner(artwork: Artwork): boolean {
  return artwork.width !== null && artwork.height !== null && artwork.height > 0 && artwork.width / artwork.height > BANNER_RATIO;
}

/**
 * The title's background image, used as the thumbnail of episodes that only Jikan
 * supplied (Jikan has no episode images).
 *
 * `groups` are artwork lists in provider order -- TVDB first, then TMDB -- and the
 * FIRST group that has a usable background wins, so TVDB stays preferred exactly
 * like it is for episodes. Inside a group: real backdrops before banner strips,
 * then artwork without baked-in text, then the best provider score, then the
 * widest. ani.zip is not consulted. Returns null when nobody has one -- nothing
 * is invented, clients decide what to show.
 */
export function pickBackgroundImage(groups: Array<Artwork[] | null | undefined>): string | null {
  for (const group of groups) {
    const candidates = (group ?? []).filter((artwork) => artwork.type === 'background' && hasImage(artwork.url));
    if (candidates.length === 0) continue;
    const ranked = [...candidates].sort(
      (a, b) =>
        Number(isBanner(a)) - Number(isBanner(b)) ||
        Number(a.includesText === true) - Number(b.includesText === true) ||
        (b.score ?? -Infinity) - (a.score ?? -Infinity) ||
        (b.width ?? 0) - (a.width ?? 0)
    );
    return ranked[0].url;
  }
  return null;
}

type BackgroundFillable = { image: string | null; imageSource?: EpisodeImageSource | null };

/**
 * Last step of the thumbnail chain: every episode that still has no image gets the
 * title's background, labelled `series-background` so it is never mistaken for a real
 * still. Order overall: own provider -> the other provider -> background -> null.
 *
 * - Episodes that already have an image are returned as they are.
 * - Generated placeholders are covered too: they leave generatePlaceholders without an image.
 * - With no background, the list comes back unchanged (same array) -- nothing is invented.
 */
export function fillMissingImagesWithBackground<T extends BackgroundFillable>(episodes: T[], background: string | null): T[] {
  return fillMissingImages(episodes, background, 'series-background');
}

/**
 * The very last link of the thumbnail chain: every episode that STILL has no image (no real
 * still, and no series background to fall back on) gets `noImageUrl`, labelled `no-image`.
 * Order overall: own provider -> the other provider -> background -> NO_IMAGE_URL -> null.
 *
 * - Episodes that already have an image -- real or background -- are returned as they are.
 * - Generated placeholders are covered too.
 * - With no URL (NO_IMAGE_URL unset or blank) the list comes back unchanged (same array),
 *   so a deployment without the env var behaves exactly as before.
 */
export function fillMissingImagesWithNoImage<T extends BackgroundFillable>(episodes: T[], noImageUrl: string | null | undefined): T[] {
  return fillMissingImages(episodes, noImageUrl ?? null, 'no-image');
}

function fillMissingImages<T extends BackgroundFillable>(episodes: T[], url: string | null, source: 'series-background' | 'no-image'): T[] {
  if (!hasImage(url)) return episodes;
  const image = url.trim();
  return episodes.map((episode) => (hasImage(episode.image) ? episode : { ...episode, image, imageSource: source }));
}
