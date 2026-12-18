import {
  applyJikan,
  estimateAiredDate,
  fillPlaceholderOverviews,
  jikanAdditionLimit,
  generatePlaceholders,
  isPlaceholderTitle,
  parseMalDate,
  summariseEpisodesSource,
  type JikanData,
  type JikanEpisode
} from '../src/mapping/episode-fill.js';
import type { MergedEpisode } from '../src/mapping/merge.js';

let pass = 0;
let fail = 0;

function check(label: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    pass++;
    console.log(`  ok   ${label}`);
  } else {
    fail++;
    console.log(`  FAIL ${label}`);
    console.log(`       expected: ${JSON.stringify(expected)}`);
    console.log(`       actual:   ${JSON.stringify(actual)}`);
  }
}

function ep(number: number, extra: Partial<MergedEpisode> = {}): MergedEpisode {
  return {
    number, season: 1, episode: number, absoluteNumber: null,
    title: `Real ${number}`, titleEn: null, overview: 'plot', overviewEn: null, aired: '2020-01-01', image: null,
    ...extra
  };
}

function jk(number: number, extra: Partial<JikanEpisode> = {}): JikanEpisode {
  return { number, title: `MAL ${number}`, titleJapanese: null, aired: `2019-03-${String(number).padStart(2, '0')}`, synopsis: null, filler: false, recap: false, ...extra };
}

const jikan = (episodes: JikanEpisode[], complete = true): JikanData => ({ episodes, complete });
const numbers = (episodes: MergedEpisode[]) => episodes.map((e) => e.number);

console.log('parseMalDate');
check('full date', parseMalDate('Oct 20, 1999'), '1999-10-20');
check('single digit day', parseMalDate('Dec 8, 1999'), '1999-12-08');
check('impossible date', parseMalDate('Feb 30, 2000'), null);
check('year only', parseMalDate('2000'), null);
check('null', parseMalDate(null), null);

console.log('isPlaceholderTitle');
check('Episode 7', isPlaceholderTitle('Episode 7'), true);
check('TBA', isPlaceholderTitle(' tba '), true);
check('null', isPlaceholderTitle(null), true);
check('real title', isPlaceholderTitle('The Wait is Over!'), false);

console.log('applyJikan: flags');
{
  const out = applyJikan([ep(1), ep(2), ep(3)], jikan([jk(1), jk(2, { filler: true }), jk(9, { recap: true })]), { upTo: 3, fillContent: false });
  check('flags set where Jikan lists the episode', out.map((e) => [e.filler, e.recap]), [[false, false], [true, false], [null, null]]);
  check('content untouched without fillContent', out.map((e) => e.title), ['Real 1', 'Real 2', 'Real 3']);
  check('no episodes added without fillContent', numbers(out), [1, 2, 3]);
  check('no jikan data returns the same list', applyJikan([ep(1)], null, { upTo: 1, fillContent: true }).length, 1);
}

console.log('applyJikan: fill');
{
  const providers = [ep(1, { title: 'Episode 1', aired: null, overview: null }), ep(2), ep(5, { season: 2, episode: 3 })];
  const out = applyJikan(providers, jikan([jk(1, { synopsis: 'mal plot', titleJapanese: 'ja1' }), jk(2), jk(3), jk(4), jk(6)]), { upTo: 5, fillContent: true });
  check('placeholder title, blank date and overview filled', [out[0].title, out[0].aired, out[0].overview], ['MAL 1', '2019-03-01', 'mal plot']);
  check('filled fields are recorded', out[0].filled, { title: 'jikan', aired: 'jikan', overview: 'jikan' });
  check('japanese title kept', out[0].titles, { ja: 'ja1' });
  check('a real title is never overwritten', [out[1].title, out[1].filled ?? null], ['Real 2', null]);
  check('missing numbers added up to the expected total only', numbers(out), [1, 2, 3, 4, 5]);
  check('added episode is tagged jikan', out[2].source, 'jikan');
  // nearest real neighbour for 3 and 4 is episode 2 (season 1, offset 0)
  check('added episode copies season/offset of the nearest real episode', [out[2].season, out[2].episode], [1, 3]);
  check('numbers Jikan lacks stay missing', out.find((e) => e.number === 5)?.title, 'Real 5');
  const noTotal = applyJikan([ep(1)], jikan([jk(1), jk(2)]), { upTo: null, fillContent: true });
  check('no limit, nothing is added', numbers(noTotal), [1]);
  const only = applyJikan([], jikan([jk(1), jk(2)]), { upTo: 2, fillContent: true });
  check('completely missing list (TVDB and TMDB both empty) is built from Jikan', [numbers(only), only[0].season, only[0].episode], [[1, 2], 1, 1]);
}

console.log('applyJikan: episodes only Jikan has (no TVDB/TMDB episodes)');
{
  const only = applyJikan([], jikan([jk(1), jk(2), jk(3)]), { upTo: 3, fillContent: true });
  check('Jikan-only episodes are added tagged jikan, with no image of their own', only.map((e) => [e.source, e.image, e.imageSource]), [['jikan', null, null], ['jikan', null, null], ['jikan', null, null]]);
  const mixed = applyJikan([ep(1, { image: 'tvdb-1', imageSource: 'tvdb' })], jikan([jk(1), jk(2)]), { upTo: 2, fillContent: true });
  check('a real provider episode keeps its own thumbnail', [mixed[0].image, mixed[0].imageSource], ['tvdb-1', 'tvdb']);
  const bounded = applyJikan([], jikan([jk(1), jk(2), jk(3), jk(4)]), { upTo: 2, fillContent: true });
  check('nothing is added past the limit', numbers(bounded), [1, 2]);
  const off = applyJikan([], jikan([jk(1), jk(2)]), { upTo: 2, fillContent: false });
  check('fillContent off: no episodes are added', numbers(off), []);
}

console.log('jikanAdditionLimit');
{
  check('finished/other title: the confirmed total', jikanAdditionLimit({ airing: false, episodeProgress: null, expectedCount: 24 }), 24);
  check('no total -> nothing may be added', jikanAdditionLimit({ airing: false, episodeProgress: null, expectedCount: null }), null);
  check('airing: only what the feed says has aired', jikanAdditionLimit({ airing: true, episodeProgress: 5, expectedCount: null }), 5);
  check('airing never goes past the total either', jikanAdditionLimit({ airing: true, episodeProgress: 30, expectedCount: 12 }), 12);
  check('airing with a known total still stops at the feed', jikanAdditionLimit({ airing: true, episodeProgress: 5, expectedCount: 12 }), 5);
  check('airing with no feed progress: nothing is added', jikanAdditionLimit({ airing: true, episodeProgress: null, expectedCount: 12 }), null);
}

console.log('estimateAiredDate');
{
  const start = { year: 2020, month: 4, day: 4 };
  check('TV is weekly from the start', [1, 2, 3].map((n) => estimateAiredDate(n, 12, 'TV', start, null)), ['2020-04-04', '2020-04-11', '2020-04-18']);
  check('ONA with only a start is all at once', estimateAiredDate(5, 8, 'ONA', start, null), '2020-04-04');
  check('start == end is all at once', estimateAiredDate(3, 6, 'TV', start, start), '2020-04-04');
  check('spread evenly between start and end', [1, 2, 3].map((n) => estimateAiredDate(n, 3, 'TV', start, { year: 2020, month: 4, day: 18 })), ['2020-04-04', '2020-04-11', '2020-04-18']);
  check('partial start date is never turned into a day', estimateAiredDate(1, 12, 'TV', { year: 2020, month: null, day: null }, null), null);
  check('no start date', estimateAiredDate(1, 12, 'TV', null, null), null);
}

console.log('generatePlaceholders');
{
  const base = { enabled: true, status: 'FINISHED', format: 'TV', expectedCount: 4, startDate: { year: 2020, month: 4, day: 4 }, endDate: null };
  const out = generatePlaceholders([ep(1), ep(3)], base);
  check('fills only the missing numbers', numbers(out), [1, 2, 3, 4]);
  check('placeholder shape', [out[1].title, out[1].synthetic, out[1].source, out[1].image, out[1].overview], ['Episode 2', true, 'generated', null, null]);
  check('estimated date is flagged', [out[1].aired, out[1].airedEstimated], ['2020-04-11', true]);
  check('real episodes untouched', [out[0].title, out[2].title, out[0].synthetic ?? null], ['Real 1', 'Real 3', null]);
  check('disabled by default config', generatePlaceholders([ep(1)], { ...base, enabled: false }).length, 1);
  check('airing titles never get placeholders', generatePlaceholders([ep(1)], { ...base, status: 'RELEASING' }).length, 1);
  check('unknown total, nothing generated', generatePlaceholders([ep(1)], { ...base, expectedCount: null }).length, 1);
  const noDate = generatePlaceholders([], { ...base, startDate: { year: 2020, month: null, day: null }, expectedCount: 2 });
  check('partial start date, no date and no estimate flag', noDate.map((e) => [e.aired, e.airedEstimated ?? null]), [[null, null], [null, null]]);
  const movie = generatePlaceholders([], { ...base, format: 'MOVIE', expectedCount: 1 });
  check('movie gets one entry on the release date', [numbers(movie), movie[0].title, movie[0].aired], [[1], null, '2020-04-04']);
  const named = { ...base, animeTitleJa: 'もののけ姫', animeTitleEn: 'Princess Mononoke' };
  const series = generatePlaceholders([ep(1)], { ...named, expectedCount: 3 });
  check('non-movie: title is Japanese, titleEn is English', series.slice(1).map((e) => [e.title, e.titleEn]), [['Episode 2 - もののけ姫', 'Episode 2 - Princess Mononoke'], ['Episode 3 - もののけ姫', 'Episode 3 - Princess Mononoke']]);
  check('real episodes keep their own title', series[0].title, 'Real 1');
  const namedMovie = generatePlaceholders([], { ...named, format: 'MOVIE', expectedCount: 1 });
  check('movie: "Movie: <name>" in both languages', [namedMovie[0].title, namedMovie[0].titleEn], ['Movie: もののけ姫', 'Movie: Princess Mononoke']);
  const onlyEn = generatePlaceholders([], { ...base, animeTitleEn: 'Frieren', expectedCount: 1 });
  check('a missing Japanese name leaves title name-less, titleEn still named', [onlyEn[0].title, onlyEn[0].titleEn], ['Episode 1', 'Episode 1 - Frieren']);
  check('blank name is the same as no name', [generatePlaceholders([], { ...base, animeTitleJa: '  ', expectedCount: 1 })[0].title, generatePlaceholders([], { ...base, animeTitleJa: null, animeTitleEn: null, format: 'MOVIE', expectedCount: 1 })[0].titleEn], ['Episode 1', null]);
  const bigMovie = generatePlaceholders([], { ...base, format: 'MOVIE', expectedCount: 3 });
  check('a movie is a single entry whatever the total says', numbers(bigMovie), [1]);
}

console.log('fillPlaceholderOverviews');
{
  const desc = 'Title description.';
  const mixed = [ep(1), ep(2, { overview: null, synthetic: true, source: 'generated' }), ep(3, { overview: null }), ep(4, { overview: 'own', synthetic: true })];
  const out = fillPlaceholderOverviews(mixed, desc);
  check('a placeholder with no overview gets the title description', out[1].overview, desc);
  check('it stays flagged as filler', [out[1].synthetic, out[1].source], [true, 'generated']);
  check('a real episode is never given it, even with a blank overview', [out[0].overview, out[2].overview], ['plot', null]);
  check('an overview a placeholder already has is kept', out[3].overview, 'own');
  check('no description -> same list back', fillPlaceholderOverviews(mixed, null) === mixed && fillPlaceholderOverviews(mixed, '  ') === mixed, true);
  check('does not mutate its input', mixed[1].overview, null);
}

console.log('summariseEpisodesSource');
{
  check('empty', summariseEpisodesSource([]), 'none');
  check('plain provider', summariseEpisodesSource([ep(1), ep(2)]), 'provider');
  check('jikan-filled field is mixed', summariseEpisodesSource([ep(1, { filled: { title: 'jikan' } }), ep(2)]), 'mixed');
  check('jikan episode is mixed', summariseEpisodesSource([ep(1), ep(2, { source: 'jikan' })]), 'mixed');
  check('placeholder among real is mixed', summariseEpisodesSource([ep(1), ep(2, { synthetic: true })]), 'mixed');
  check('all placeholders', summariseEpisodesSource([ep(1, { synthetic: true }), ep(2, { synthetic: true })]), 'generated');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
