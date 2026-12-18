import { fillFromOtherProviders, pickPrimaryIndex, providerLooksIncomplete, resolveExpectedCount, type ProviderList } from '../src/mapping/provider-gapfill.js';
import { summariseEpisodesSource } from '../src/mapping/episode-fill.js';
import type { MergedEpisode } from '../src/mapping/merge.js';

let pass = 0;
let fail = 0;
function check(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    pass++;
    console.log(`  ok   ${label}`);
  } else {
    fail++;
    console.log(`  FAIL ${label}\n       expected: ${JSON.stringify(expected)}\n       actual:   ${JSON.stringify(actual)}`);
  }
}

const ep = (number: number, extra: Partial<MergedEpisode> = {}): MergedEpisode => ({
  number, season: 1, episode: number, absoluteNumber: null, title: `Title ${number}`, titleEn: null,
  overview: `Overview ${number}`, overviewEn: null, aired: `2020-01-${String(number).padStart(2, '0')}`, image: null, ...extra
});
const list = (source: ProviderList['source'], episodes: MergedEpisode[]): ProviderList => ({ source, episodes });
const numbers = (episodes: MergedEpisode[]) => episodes.map((e) => e.number);

console.log('primary provider');
check('an empty TVDB does not block TMDB: TMDB becomes the base', pickPrimaryIndex([list('tvdb', []), list('tmdb', [ep(1)])]), 1);
check('TVDB is the base when it has episodes, even if TMDB has more', pickPrimaryIndex([list('tvdb', [ep(1)]), list('tmdb', [ep(1), ep(2)])]), 0);
check('nothing anywhere -> index 0 (harmless, empty; Jikan takes over later)', pickPrimaryIndex([list('tvdb', []), list('tmdb', [])]), 0);

console.log('missing numbers');
let primary = [ep(1, { season: 2, episode: 1 }), ep(2, { season: 2, episode: 2 }), ep(4, { season: 2, episode: 4 })];
let out = fillFromOtherProviders(primary, [list('tmdb', [ep(1), ep(2), ep(3, { season: 9, episode: 77, image: 'http://t/3.jpg' }), ep(4)])], { upTo: null });
check('a hole inside the range is added from the next provider, tagged with it', numbers(out), [1, 2, 3, 4]);
check('the added episode takes season/episode from the nearest real episode, not from its own provider',
  { season: out[2].season, episode: out[2].episode, source: out[2].source, image: out[2].image, imageSource: out[2].imageSource },
  { season: 2, episode: 3, source: 'tmdb', image: 'http://t/3.jpg', imageSource: 'tmdb' });
check('the primary\'s own episodes are untouched', [out[0], out[1], out[3]].every((e, i) => e === primary[[0, 1, 2][i]] || JSON.stringify(e) === JSON.stringify(primary[[0, 1, 2][i]])), true);

primary = [ep(1), ep(2)];
const long = list('tmdb', [ep(1), ep(2), ep(3), ep(4), ep(5)]);
check('with no total, nothing is added past the primary\'s own range', numbers(fillFromOtherProviders(primary, [long], { upTo: null })), [1, 2]);
check('with a total, the tail is covered up to it and no further', numbers(fillFromOtherProviders(primary, [long], { upTo: 4 })), [1, 2, 3, 4]);
out = fillFromOtherProviders(primary, [list('tmdb', [ep(3, { title: 'from tmdb' }), ep(4, { title: 'tmdb 4' })])], { upTo: 4 });
check('TMDB covers what TVDB lacks', out.map((e) => [e.number, e.title, e.source ?? null]), [[1, 'Title 1', null], [2, 'Title 2', null], [3, 'from tmdb', 'tmdb'], [4, 'tmdb 4', 'tmdb']]);
check('another provider with no episodes changes nothing (same list back)', fillFromOtherProviders(primary, [list('tmdb', [])], { upTo: 9 }) === primary, true);

console.log('blank fields');
out = fillFromOtherProviders(
  [ep(2, { title: 'Episode 2', titleEn: null, overview: null, overviewEn: ' ', aired: null }), ep(3, { title: 'Own title' })],
  [
    list('tmdb', [ep(2, { title: 'Real title', titleEn: 'Real EN', overview: 'tmdb overview', overviewEn: 'tmdb EN overview', aired: '2020-05-05' }), ep(3, { title: 'tmdb 3' })])
  ],
  { upTo: null }
);
check('"Episode N" counts as blank; each field is taken from TMDB',
  { title: out[0].title, titleEn: out[0].titleEn, overview: out[0].overview, overviewEn: out[0].overviewEn, aired: out[0].aired, filled: out[0].filled },
  { title: 'Real title', titleEn: 'Real EN', overview: 'tmdb overview', overviewEn: 'tmdb EN overview', aired: '2020-05-05',
    filled: { title: 'tmdb', titleEn: 'tmdb', overview: 'tmdb', overviewEn: 'tmdb', aired: 'tmdb' } });
check('a real value is never replaced and the episode is not marked filled', { title: out[1].title, filled: out[1].filled ?? null }, { title: 'Own title', filled: null });

console.log('episode total');
check('AniList total wins', resolveExpectedCount({ anilistEpisodes: 12, finished: true, catalogEpisodes: 13, jikanCount: 14 }), { count: 12, source: 'anilist' });
check('finished, no AniList total -> catalog', resolveExpectedCount({ anilistEpisodes: null, finished: true, catalogEpisodes: 13, jikanCount: 14 }), { count: 13, source: 'catalog' });
check('then a complete Jikan list', resolveExpectedCount({ anilistEpisodes: null, finished: true, catalogEpisodes: null, jikanCount: 14 }), { count: 14, source: 'jikan' });
check('not finished -> nothing is invented', resolveExpectedCount({ anilistEpisodes: null, finished: false, catalogEpisodes: 13, jikanCount: 14 }), { count: null, source: null });
check('zero is "unknown", not a total', resolveExpectedCount({ anilistEpisodes: 0, finished: true, catalogEpisodes: 0, jikanCount: 0 }), { count: null, source: null });

console.log('when TMDB is fetched next to TVDB');
check('no regular episodes at all', providerLooksIncomplete(0, null), true);
check('fewer than the known total', providerLooksIncomplete(10, 12), true);
check('complete', providerLooksIncomplete(12, 12), false);
check('unknown total but has episodes: assumed fine', providerLooksIncomplete(5, null), false);

console.log('source summary');
check('an episode added from another provider makes the list "mixed"', summariseEpisodesSource([ep(1), ep(2, { source: 'tmdb' })]), 'mixed');
check('a field filled from another provider makes it "mixed"', summariseEpisodesSource([ep(1, { filled: { title: 'tmdb' } })]), 'mixed');
check('plain provider data stays "provider"', summariseEpisodesSource([ep(1), ep(2)]), 'provider');

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
