import { fillEpisodeImages, fillMissingImagesWithBackground, fillMissingImagesWithNoImage, pickBackgroundImage } from '../src/mapping/episode-images.js';
import type { Artwork } from '../src/mapping/artworks.js';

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

const ep = (number: number, image: string | null, extra: Record<string, unknown> = {}) => ({ number, image, ...extra });

console.log('fillEpisodeImages');

// primary's own image always wins and is attributed to the primary
{
  const out = fillEpisodeImages(
    { source: 'tvdb', episodes: [ep(1, 'tvdb-1')] },
    [{ source: 'tmdb', episodes: [ep(1, 'tmdb-1')] }]
  );
  check('primary image wins, tagged with the primary source', [out[0].image, out[0].imageSource], ['tvdb-1', 'tvdb']);
}

// missing primary image -> first fallback that has one, in the order given
{
  const out = fillEpisodeImages(
    { source: 'tvdb', episodes: [ep(1, null), ep(2, null), ep(3, null)] },
    [
      { source: 'tmdb', episodes: [ep(1, 'tmdb-1'), ep(2, null)] },
      { source: 'kitsu', episodes: [ep(1, 'kt-1'), ep(2, 'kt-2')] }
    ]
  );
  check('first fallback with an image wins', [out[0].image, out[0].imageSource], ['tmdb-1', 'tmdb']);
  check('falls through to the next fallback when the first has none', [out[1].image, out[1].imageSource], ['kt-2', 'kitsu']);
  check('nobody has one -> image and imageSource both null', [out[2].image, out[2].imageSource], [null, null]);
}

// empty / whitespace strings count as "no image"
{
  const out = fillEpisodeImages(
    { source: 'tvdb', episodes: [ep(1, ''), ep(2, '   ')] },
    [{ source: 'tmdb', episodes: [ep(1, 'tmdb-1')] }]
  );
  check('empty string is treated as missing and filled', [out[0].image, out[0].imageSource], ['tmdb-1', 'tmdb']);
  check('whitespace-only is treated as missing, nothing to fill -> null', [out[1].image, out[1].imageSource], [null, null]);
}

// only image/imageSource change -- the episode's identity fields are untouched
{
  const out = fillEpisodeImages(
    { source: 'tvdb', episodes: [ep(5, null, { title: 'Ballad of Fallen Angels', season: 1, tvdbEpisodeId: 219124 })] },
    [{ source: 'tmdb', episodes: [ep(5, 'tmdb-5', { title: 'WRONG TITLE', season: 9 })] }]
  );
  check(
    'fallback supplies only the image, never other fields',
    [out[0].title, out[0].season, out[0].tvdbEpisodeId, out[0].image],
    ['Ballad of Fallen Angels', 1, 219124, 'tmdb-5']
  );
}

// matching is by canonical number, not list position
{
  const out = fillEpisodeImages(
    { source: 'tmdb', episodes: [ep(2, null), ep(1, null)] },
    [{ source: 'tvdb', episodes: [ep(1, 'tvdb-1'), ep(2, 'tvdb-2')] }]
  );
  check('matches by episode number even when list order differs', out.map((e) => e.image), ['tvdb-2', 'tvdb-1']);
}

// a duplicate number in a fallback can't override the first image
{
  const out = fillEpisodeImages(
    { source: 'tvdb', episodes: [ep(1, null)] },
    [{ source: 'tmdb', episodes: [ep(1, 'first'), ep(1, 'second')] }]
  );
  check('duplicate canonical numbers: first image wins', out[0].image, 'first');
}

// no fallbacks / no episodes
{
  check('no fallbacks: missing image stays null with null source', fillEpisodeImages({ source: 'tvdb', episodes: [ep(1, null)] }, []).map((e) => [e.image, e.imageSource]), [[null, null]]);
  check('no episodes -> empty list', fillEpisodeImages({ source: 'tvdb', episodes: [] }, [{ source: 'tmdb', episodes: [ep(1, 'x')] }]), []);
}

// does not mutate its inputs
{
  const input = ep(1, null);
  fillEpisodeImages({ source: 'tvdb', episodes: [input] }, [{ source: 'tmdb', episodes: [ep(1, 'tmdb-1')] }]);
  check('input episode objects are not mutated', input, { number: 1, image: null });
}

console.log('pickBackgroundImage');
{
  const art = (url: string, extra: Partial<Artwork> = {}): Artwork => ({
    url, thumbnail: null, width: 1920, height: 1080, language: null, type: 'background', source: 'tvdb', providerType: null, score: null, includesText: false, ...extra
  });
  check('TVDB wins over TMDB when it has a background', pickBackgroundImage([[art('tvdb-bg')], [art('tmdb-bg', { source: 'tmdb' })]]), 'tvdb-bg');
  check('TMDB is used when TVDB has none', pickBackgroundImage([[art('tvdb-poster', { type: 'poster' })], [art('tmdb-bg', { source: 'tmdb' })]]), 'tmdb-bg');
  check('missing / undefined groups are skipped', pickBackgroundImage([undefined, null, [art('tmdb-bg')]]), 'tmdb-bg');
  check('only posters/logos -> null, nothing is invented', pickBackgroundImage([[art('p', { type: 'poster' }), art('l', { type: 'logo' })], []]), null);
  check('blank urls are ignored', pickBackgroundImage([[art('  ')], [art('ok')]]), 'ok');
  check('a banner strip loses to a real backdrop', pickBackgroundImage([[art('banner', { width: 758, height: 140, score: 99 }), art('backdrop', { score: 1 })]]), 'backdrop');
  check('textless beats artwork with baked-in text', pickBackgroundImage([[art('texty', { includesText: true, score: 99 }), art('clean', { score: 1 })]]), 'clean');
  check('then the higher score', pickBackgroundImage([[art('low', { score: 1 }), art('high', { score: 9 })]]), 'high');
  check('then the wider one', pickBackgroundImage([[art('small', { width: 1280, height: 720 }), art('big')]]), 'big');
  check('a banner is still better than nothing', pickBackgroundImage([[art('banner', { width: 758, height: 140 })]]), 'banner');
  check('does not reorder its input', (() => { const group = [art('a', { score: 1 }), art('b', { score: 5 })]; pickBackgroundImage([group]); return group.map((x) => x.url); })(), ['a', 'b']);
}

console.log('fillMissingImagesWithBackground');
{
  const bg = 'https://img/bg.jpg';
  const input = [
    { number: 1, image: 'tvdb-1' as string | null, imageSource: 'tvdb' as const },
    { number: 2, image: null as string | null, imageSource: null },
    { number: 3, image: '   ' as string | null, imageSource: null },
    { number: 4, image: null as string | null, imageSource: null, synthetic: true }
  ];
  const out = fillMissingImagesWithBackground(input, bg);
  check('an episode with a real image is untouched', [out[0].image, out[0].imageSource], ['tvdb-1', 'tvdb']);
  check('an imageless episode gets the background, labelled as such', [out[1].image, out[1].imageSource], [bg, 'series-background']);
  check('a whitespace-only image counts as missing', [out[2].image, out[2].imageSource], [bg, 'series-background']);
  check('generated placeholders are covered too', [out[3].image, out[3].imageSource], [bg, 'series-background']);
  check('no background -> same list back, nothing invented', fillMissingImagesWithBackground(input, null) === input, true);
  check('blank background is no background', fillMissingImagesWithBackground(input, '  ') === input, true);
  check('does not mutate its input', [input[1].image, input[1].imageSource], [null, null]);
  const jikanAdded = fillMissingImagesWithBackground([{ number: 5, image: null as string | null, imageSource: null, source: 'jikan' }], bg);
  check('an episode that came from Jikan is covered too', [jikanAdded[0].image, jikanAdded[0].imageSource], [bg, 'series-background']);
}

console.log('fillMissingImagesWithNoImage');
{
  const bg = 'https://img/bg.jpg';
  const noImage = 'https://no-image.example/NO_IMAGE_1080p.webp';
  const input = [
    { number: 1, image: 'tvdb-1' as string | null, imageSource: 'tvdb' as const },
    { number: 2, image: bg as string | null, imageSource: 'series-background' as const },
    { number: 3, image: null as string | null, imageSource: null },
    { number: 4, image: '  ' as string | null, imageSource: null },
    { number: 5, image: null as string | null, imageSource: null, synthetic: true }
  ];
  const out = fillMissingImagesWithNoImage(input, noImage);
  check('a real still is untouched', [out[0].image, out[0].imageSource], ['tvdb-1', 'tvdb']);
  check('a series background is untouched', [out[1].image, out[1].imageSource], [bg, 'series-background']);
  check('an imageless episode gets the no-image url, labelled as such', [out[2].image, out[2].imageSource], [noImage, 'no-image']);
  check('a whitespace-only image counts as missing', [out[3].image, out[3].imageSource], [noImage, 'no-image']);
  check('generated placeholders are covered too', [out[4].image, out[4].imageSource], [noImage, 'no-image']);
  check('other fields pass through', out[4].synthetic, true);
  check('url unset (undefined) -> same list back', fillMissingImagesWithNoImage(input, undefined) === input, true);
  check('url null -> same list back', fillMissingImagesWithNoImage(input, null) === input, true);
  check('url empty -> same list back, image stays null', fillMissingImagesWithNoImage(input, '') === input, true);
  check('url blank -> same list back', fillMissingImagesWithNoImage(input, '   ') === input, true);
  check('does not mutate its input', [input[2].image, input[2].imageSource], [null, null]);
  check('surrounding whitespace in the url is trimmed', fillMissingImagesWithNoImage([{ number: 1, image: null as string | null }], `  ${noImage}  `)[0].image, noImage);

  // the full chain, in order: background first, no-image only for what is still empty
  const chained = fillMissingImagesWithNoImage(fillMissingImagesWithBackground(input, bg), noImage);
  check('chain with a background: nothing is left for no-image', chained.map((e) => e.imageSource), ['tvdb', 'series-background', 'series-background', 'series-background', 'series-background']);
  const noBg = fillMissingImagesWithNoImage(fillMissingImagesWithBackground(input, null), noImage);
  check('chain without a background: the imageless ones get no-image', noBg.map((e) => e.imageSource), ['tvdb', 'series-background', 'no-image', 'no-image', 'no-image']);
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail > 0) process.exit(1);
