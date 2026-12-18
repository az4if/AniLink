import { fetchJikanEpisodes, normalizeJikanEpisodes } from '../src/mapping/jikan-client.js';
import { selectJikanTargets, AIRING_REFRESH_MS } from '../src/mapping/jikan-index.js';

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

const ep = (number: number, extra: Record<string, unknown> = {}) => ({
  number, title: `Ep ${number}`, titleJapanese: null, url: `https://myanimelist.net/x/${number}`,
  aired: 'Oct 20, 1999', score: 4.2, forumReplies: 3, filler: false, recap: false, ...extra
});
const page = (data: unknown[], hasNextPage: boolean, stale = false) => ({ data, meta: { cached: true, stale, pagination: { page: 1, limit: 100, count: data.length, total: null, hasNextPage } } });
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });

const originalFetch = globalThis.fetch;
const urls: string[] = [];
function mock(handler: (url: string, call: number) => Response) {
  urls.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    return handler(url, urls.length);
  }) as typeof fetch;
}
const fast = { pageDelayMs: 0 };

try {
  console.log('normalisation');
  check('keeps flags, parses the MAL date, drops junk rows, sorts, de-duplicates', normalizeJikanEpisodes([
    ep(2, { filler: true, aired: 'Oct 27, 1999' }), ep(1, { recap: true, titleJapanese: ' ジェット ' }), { number: 0 }, null, ep(2, { title: 'dup' }),
    ep(3, { aired: '1999' }), ep(4, { aired: '2001-02-03', title: '  ' })
  ]), [
    { number: 1, title: 'Ep 1', titleJapanese: 'ジェット', aired: '1999-10-20', synopsis: null, filler: false, recap: true },
    { number: 2, title: 'Ep 2', titleJapanese: null, aired: '1999-10-27', synopsis: null, filler: true, recap: false },
    { number: 3, title: 'Ep 3', titleJapanese: null, aired: null, synopsis: null, filler: false, recap: false },
    { number: 4, title: null, titleJapanese: null, aired: '2001-02-03', synopsis: null, filler: false, recap: false }
  ]);

  console.log('paging');
  mock((url) => json(url.endsWith('page=1') ? page([ep(1), ep(2)], true) : url.endsWith('page=2') ? page([ep(3)], false) : page([], false)));
  let result = await fetchJikanEpisodes(1, fast);
  check('follows hasNextPage and stops at the last page', { urls, count: result.data.episodes.length, complete: result.data.complete, pages: result.pageCount }, {
    urls: ['https://jikan.lucashdo.com/v1/anime/1/episodes?page=1', 'https://jikan.lucashdo.com/v1/anime/1/episodes?page=2'], count: 3, complete: true, pages: 2
  });

  mock(() => json(page([ep(1)], true)));
  result = await fetchJikanEpisodes(2, { ...fast, maxPages: 2 });
  check('hitting maxPages with more to read is incomplete', { pages: result.pageCount, complete: result.data.complete }, { pages: 2, complete: false });

  mock((url) => (url.endsWith('page=1') ? json(page([ep(1)], true)) : json({ error: { code: 'UPSTREAM' } }, 502)));
  result = await fetchJikanEpisodes(3, fast);
  check('a failing later page keeps page 1 but is incomplete', { count: result.data.episodes.length, complete: result.data.complete }, { count: 1, complete: false });

  mock(() => json({ error: { code: 'UPSTREAM' } }, 502));
  let threw = false;
  try { await fetchJikanEpisodes(4, fast); } catch { threw = true; }
  check('a failing first page throws (cache left alone)', threw, true);

  console.log('special answers');
  mock(() => json(page([], false)));
  result = await fetchJikanEpisodes(5, fast);
  check('no episode information = empty, complete list', { count: result.data.episodes.length, complete: result.data.complete, notFound: result.notFound }, { count: 0, complete: true, notFound: false });

  mock(() => json({ error: { code: 'NOT_FOUND' } }, 404));
  result = await fetchJikanEpisodes(99999999, fast);
  check('404 on page 1 = unknown MAL id, stored empty and complete', { count: result.data.episodes.length, complete: result.data.complete, notFound: result.notFound }, { count: 0, complete: true, notFound: true });

  mock(() => json(page([ep(1)], false, true)));
  result = await fetchJikanEpisodes(6, fast);
  check('meta.stale is passed on', result.stale, true);

  mock((_url, call) => (call === 1 ? json({ error: { code: 'RATE_LIMITED' } }, 429, { 'Retry-After': '0' }) : json(page([ep(1)], false))));
  const started = Date.now();
  result = await fetchJikanEpisodes(7, fast);
  check('a 429 is waited out (Retry-After, at least 1 s) and retried', { requests: urls.length, count: result.data.episodes.length, waited: Date.now() - started >= 900 }, { requests: 2, count: 1, waited: true });

  mock(() => json({ error: { code: 'RATE_LIMITED' } }, 429, { 'Retry-After': '1' }));
  threw = false;
  try { await fetchJikanEpisodes(8, { ...fast, maxRetries: 1 }); } catch { threw = true; }
  check('a 429 that never clears gives up after maxRetries', { threw, requests: urls.length }, { threw: true, requests: 2 });

  mock(() => json({ data: 'nope' }));
  threw = false;
  try { await fetchJikanEpisodes(9, fast); } catch { threw = true; }
  check('a body without a data array is an error, not an empty list', threw, true);

  console.log('target selection');
  const now = Date.UTC(2026, 11, 18, 12);
  const fresh = new Date(now - 60 * 60 * 1000);
  const old = new Date(now - AIRING_REFRESH_MS - 1000);
  const mappings = [
    { malId: 10, airing: false }, // never fetched
    { malId: 11, airing: false }, // fetched, complete
    { malId: 12, airing: false }, // incomplete
    { malId: 13, airing: false }, // stale
    { malId: 14, airing: true },  // airing, read an hour ago
    { malId: 15, airing: true },  // airing, read two days ago
    { malId: 15, airing: false }, // same MAL id from another AniDB entry
    { malId: null, airing: true }, // no MAL id
    { malId: 16, airing: false }, { malId: 16, airing: true } // shared id: airing if any is
  ];
  const cached = [
    { malId: 11, complete: true, stale: false, fetchedAt: old },
    { malId: 12, complete: false, stale: false, fetchedAt: fresh },
    { malId: 13, complete: true, stale: true, fetchedAt: fresh },
    { malId: 14, complete: true, stale: false, fetchedAt: fresh },
    { malId: 15, complete: true, stale: false, fetchedAt: old },
    { malId: 16, complete: true, stale: false, fetchedAt: old }
  ];
  check('incremental: new, incomplete, stale and day-old airing only', selectJikanTargets(mappings, cached, 'incremental', now).map((t) => t.malId), [10, 12, 13, 15, 16]);
  check('full: every distinct MAL id once, sorted', selectJikanTargets(mappings, cached, 'full', now).map((t) => t.malId), [10, 11, 12, 13, 14, 15, 16]);
} finally {
  globalThis.fetch = originalFetch;
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
