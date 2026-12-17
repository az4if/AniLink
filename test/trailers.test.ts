import { buildTrailers } from '../src/mapping/trailers.js';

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

const video = (key: string, type = 'Trailer', official = true) => ({ key, site: 'YouTube', type, official, name: key, iso_639_1: 'en' });
const tv = {
  mediaType: 'tv',
  raw: { videos: { results: [video('series1')] } },
  seasonVideos: { 3: [video('teaser', 'Teaser'), video('clip', 'Clip'), video('season3')] }
};
const tvdb = {
  raw: {
    trailers: [
      { url: 'https://youtu.be/series1', language: 'eng' }, // same video as TMDB
      { url: 'https://www.youtube.com/watch?v=tvdbOnly', language: 'jpn' },
      { url: 'javascript:alert(1)' },
      { url: 'not a url' }
    ]
  }
};
const anilist = { trailer: { id: 'own', site: 'youtube', thumbnail: 'https://img.example/own.jpg' } };
const summary = (list: ReturnType<typeof buildTrailers>) => list.map((t) => `${t.scope}:${t.source}:${t.id}`);

check('orders entry > season > series, drops clips, unsafe links and duplicates',
  summary(buildTrailers({ anilist, tmdb: [tv], tvdb, tmdbSeason: 3 })),
  ['entry:anilist:own', 'season:tmdb:season3', 'season:tmdb:teaser', 'series:tmdb:series1', 'series:tvdb:tvdbOnly']);

check('unknown season: no season trailers',
  summary(buildTrailers({ anilist: null, tmdb: [tv], tvdb: null, tmdbSeason: null })),
  ['series:tmdb:series1']);

check('a TMDB movie counts as this title',
  summary(buildTrailers({ anilist: null, tmdb: [{ mediaType: 'movie', raw: { videos: { results: [video('film')] } } }], tvdb: null, tmdbSeason: null })),
  ['entry:tmdb:film']);

check('old cache rows without trailer fields give an empty list',
  buildTrailers({ anilist: {}, tmdb: [{ mediaType: 'tv', raw: {} }], tvdb: {}, tmdbSeason: 1 }),
  []);

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) process.exit(1);
