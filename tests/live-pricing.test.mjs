import test from 'node:test';
import assert from 'node:assert/strict';
import { apartments } from '../public/js/apartments.js';
import { parseCatalog, parseListingText, scrapeRents } from '../server/rents.mjs';
import { placePage, startingRent } from '../public/js/explore-view.js';

const place = id => apartments.find(item => item.id === id);

test('each listing points to an HTTPS pricing source', () => {
  for (const item of apartments) {
    assert.ok(item.kind, item.id);
    assert.equal(new URL(item.website).protocol, 'https:');
  }
});

test('studio, range, duplicate mobile markup and call-only rows stay separate', () => {
  const rows = parseCatalog('<h2>S1</h2>Studio / 1 Bath 483 Sq. Ft. Call for details' +
    '<h2>S1</h2>Studio / 1 Bath 483 Sq. Ft. Total Monthly Leasing Price Starting at <b>$2,298.78</b> Base rent $2,293' +
    '<h2>A</h2>1&nbsp;Bed 1 Bath 836-to 848 Sq. Ft. Rent: $2,850 &ndash; $3,000' +
    '<h2>B</h2>2 Bed 2 Bath 930 Sq Ft Deposit $1,200. Call for details <script>Starting at $2,000</script>');
  assert.deepEqual(rows.map(x => [x.beds, x.sqft, x.low, x.high]), [
    [0, 483, 2298.78, 2298.78], [1, 836, 2850, 3000], [2, 930, null, null],
  ]);
});

test('deposit and move-in special cannot replace the area or monthly rent', () => {
  const [row] = parseCatalog('<h4>Aspire</h4>Beds / Baths 1 bd / 1 ba Rent Total Monthly Leasing Price From $2,495 Calculate Deposit $500 Sq. Ft 700 $1500 Off');
  assert.equal(row.sqft, 700);
  assert.equal(row.low, 2495);
});

test('unit-level quotes preserve the unit number and the range', () => {
  const rows = parseListingText('Unit # C105 1 Bed, 1 Bath 678 SqFt Segovia Total Leasing Price $2,779 - $3,309 Calculate Unit # C309 1 Bed, 1 Bath 678 SqFt Segovia Total Monthly Leasing Price $2,809', place('arrive-mv'));
  assert.equal(rows.length, 2);
  assert.match(rows[0].name, /C105/);
  assert.equal(rows[0].high, 3309);
  assert.equal(startingRent({ plans: rows }), 2779);
});

test('property-specific formats read per-plan prices only', () => {
  for (const [id, text, low] of [
    ['bay', 'Design EA Premier Starting at $2,419 405 Sq. Ft.', 2419],
    ['instrata', 'S1 0 Bedroom | 1.0 Bathroom Starting at: $2519 Sqft: 562', 2519],
    ['avino', 'View Floorplan A1 1 bed 1 bath 678 sq. ft. $3,257.02 - $3,342.02 /mo', 3257.02],
    ['del-mar-ridge', 'Shared pricing starts at $1,755 $3,458 15 mo 1 Bed / 1 Bath 894 sq.ft.', 3458],
  ]) assert.equal(parseListingText(text, place(id))[0].low, low);
});

test('provider failure falls back to published cards and respects browser checks', async t => {
  const html = '<h2>Plan A</h2>1 Bed 1 Bath 900 Sq Ft $3,000 / mo';
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(html));
  const result = await scrapeRents(place('terrace'));
  assert.equal(startingRent(result), 3000);
  assert.match(placePage(place('terrace'), result, null), /data-rent="3000"/);
  fetch.mock.mockImplementation(async () => new Response('Just a moment ' + html));
  await assert.rejects(scrapeRents(place('terrace')), /browser check/);
});

test('unpriced plans do not claim to have a current price', () => {
  const data = { priceUnavailable: true, plans: parseCatalog('<h2>B</h2>2 Bed 2 Bath Call for details') };
  const html = placePage(place('blue'), data, null);
  assert.match(html, /Contact the property for current pricing/);
  assert.doesNotMatch(html, /Prices from|data-rent=/);
});
