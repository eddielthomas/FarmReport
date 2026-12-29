// The public pages say only what the product does today (docs/core/copy-pages.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  claimsIn, readableText, idsIn, hrefsIn, scriptsIn, jsonLd, faqShown, faqData, squash,
} from '../../marketing/copy-rules.mjs';

const APP = fileURLToPath(new URL('../../', import.meta.url));
const read = (f) => readFileSync(APP + f, 'utf8');
const PAGES = ['index.html', 'solutions.html', 'industries.html', 'platform.html', 'company.html'];
const html = Object.fromEntries(PAGES.map((p) => [p, read(p)]));

// ── the rules themselves ─────────────────────────────────────────────

test('a claim the product cannot back is found', () => {
  const cases = [
    ['Radar sees through cloud and night.', 'radar'],
    ['SAR-based soil-moisture proxies, field by field.', 'soil-moisture'],
    ['Revenue-at-risk quantified per zone.', 'yield-money'],
    ['Disease likelihood ranked by field.', 'disease'],
    ['Alerts by webhook, email and SMS.', 'sms'],
    ['A SOC 2 program is underway.', 'certification'],
    ['24/7 operations desk with live case board.', 'support-hours'],
    ['Deploy self-managed on your own infrastructure.', 'self-hosting'],
    ['Report.Farm was founded in 2024 by a group of operators.', 'company-facts'],
    ['NDVI · EVI tracked vs baseline.', 'evi'],
    ['Underground failures are a quarter-trillion-dollar blind spot.', 'rwr'],
    ['Starter from $1,800 / year.', 'price'],
    // A "no" elsewhere in the sentence does not excuse the claim (review, 2026-12-20).
    ['Alerts by SMS, no setup needed.', 'sms'],
    ['Radar sees through cloud, so no pass is missed.', 'radar'],
    ['SOC 2 certified, with nothing left to chance.', 'certification'],
    ['Yield forecasts for every field, no sensors required.', 'yield-money'],
    ['Trusted by 300 growers across 1.2M acres.', 'customers'],
    ['Used by leading food brands.', 'customers'],
    ['The same trusted platform, whatever you farm.', 'customers'],
    ['From $0.50 an acre.', 'price'],
    // Built, but never approved by the owner for the public site.
    ["Drought from the U.S. Drought Monitor and NOAA's outlook.", 'unapproved'],
    ['A morning view (being tested).', 'unapproved'],
    ['Sealed with a fingerprint that shows it has not changed.', 'unapproved'],
    ['Changes in the account are recorded in an audit log.', 'unapproved'],
    ['Each delivery is signed, and tried again if it fails.', 'unapproved'],
    ['Add suppliers and their farms from a CSV or GeoJSON file.', 'unapproved'],
    ['Measured against how the zone looked in the five weeks before.', 'unapproved'],
    // A partial list of who receives field locations reads as the full list.
    ['To fetch weather we send the National Weather Service a position.', 'data-flows'],
  ];
  for (const [text, rule] of cases) {
    const found = claimsIn(text).map((c) => c.rule);
    assert.ok(found.includes(rule), `${rule} in "${text}" (found ${found.join(', ')})`);
  }
});

test('a sentence that says what we do not do is allowed', () => {
  for (const text of [
    'We are not SOC 2 audited.',
    "We don't forecast yield or put a dollar figure on risk.",
    'It cannot tell you why greenness fell: ripening, harvest, pests and disease can look the same.',
    'No sensors to install.',
    'We do not read radar or measure soil moisture.',
  ]) assert.deepEqual(claimsIn(text), [], text);
});

test('true sentences about what is built pass', () => {
  for (const text of [
    'Report.Farm reads free Sentinel-2 satellite images of the fields you draw.',
    'You get an email when a zone drops on two clear passes in a row.',
    'For US farms: soil type, slope and ten years of USDA crop history for each field.',
    'Account owners can have alerts and reports sent to their own systems as signed webhooks.',
  ]) assert.deepEqual(claimsIn(text), [], text);
});

test('readable text includes meta descriptions, alt text and JSON-LD, not scripts or styles', () => {
  const page = `<head><meta name="description" content="Radar &amp; more" /><style>.a{content:'SMS'}</style>
<script type="application/ld+json">{"x":{"y":["SOC 2 underway"]}}</script></head>
<body><p>Hello <b>there</b></p><img alt="EVI map"><script>const s = 'SMS';</script></body>`;
  const t = readableText(page);
  assert.match(t, /Radar & more/);
  assert.match(t, /SOC 2 underway/);
  assert.match(t, /EVI map/);
  assert.match(t, /Hello there/);
  assert.doesNotMatch(t, /SMS/);
});

test('the FAQ readers agree on a matching page and differ on a stale one', () => {
  const page = (a) => `<script type="application/ld+json">{"@graph":[{"@type":"FAQPage","mainEntity":[
{"@type":"Question","name":"Q one?","acceptedAnswer":{"@type":"Answer","text":"${a}"}}]}]}</script>
<details>\n<summary>Q one?</summary>\n<div class="answer">Answer &amp; more.</div>\n</details>`;
  assert.deepEqual(faqShown(page('Answer & more.')), faqData(page('Answer & more.')));
  assert.notDeepEqual(faqShown(page('Old answer.')), faqData(page('Old answer.')));
});

// ── the pages ────────────────────────────────────────────────────────

for (const p of PAGES) {
  test(`${p}: every sentence is one the product can back today`, () => {
    const found = claimsIn(readableText(html[p]));
    assert.deepEqual(found, [], found.map((c) => `${c.rule}: ${c.sentence}`).join('\n'));
  });

  test(`${p}: structured data parses and holds no offers, jobs or legal name`, () => {
    const text = JSON.stringify(jsonLd(html[p]));
    for (const banned of ['"Offer"', '"offers"', '"JobPosting"', '"legalName"', '"foundingDate"', 'SearchAction']) {
      assert.ok(!text.includes(banned), `${p} has ${banned}`);
    }
  });

  test(`${p}: loads its scripts and styles, and no leftover videos or dashboard links`, () => {
    const page = html[p];
    for (const s of ['./marketing/site.js', './marketing/reveal.js']) assert.ok(scriptsIn(page).includes(s), `${p} loads ${s}`);
    for (const src of scriptsIn(page)) assert.ok(existsSync(APP + src.replace(/^\.?\//, '')), `${p}: ${src} exists`);
    // A root path ("/fonts/fonts.css") may also be a file Vite serves from public/.
    const served = (href) => existsSync(APP + href.replace(/^\.?\//, '')) || (href.startsWith('/') && existsSync(APP + 'public' + href));
    for (const m of page.matchAll(/<link rel="stylesheet" href="(\.?\/[^"]+)"/g)) assert.ok(served(m[1]), `${p}: ${m[1]} exists`);
    assert.doesNotMatch(page, /<video\b/);
    assert.doesNotMatch(page, /marketing-videos\.js/);
    assert.doesNotMatch(page, /dashboard\.html/);
  });

  test(`${p}: the share image exists`, () => {
    for (const m of html[p].matchAll(/<meta (?:property|name)="(?:og|twitter):image" content="https:\/\/report\.farm\/([^"]+)"/g)) {
      assert.ok(existsSync(APP + 'public/' + m[1]), `${p}: public/${m[1]}`);
    }
  });
}

test('pricing on the home page is filled only by the catalogue script', () => {
  assert.ok(scriptsIn(html['index.html']).includes('./marketing/pricing.js'));
  for (const id of ['pricing-title', 'pricing-note', 'pricing-plans']) assert.ok(idsIn(html['index.html']).has(id), id);
  assert.match(html['index.html'], /Prices are on the way\./);
});

test('no page hints that missing features are on the way ("not yet" about forecasts)', () => {
  for (const p of PAGES) {
    for (const s of readableText(html[p]).split(/(?<=[.!?])\s+/)) {
      if (/forecast|dollar|revenue/i.test(s)) assert.doesNotMatch(s, /\byet\b/i, `${p}: ${s}`);
    }
    assert.doesNotMatch(readableText(html[p]), /Not yet\. We don't forecast/, p);
  }
});

test('the company privacy card names no outside services and points to the owner', () => {
  const card = /<h3>Privacy<\/h3><p>([\s\S]*?)<\/p>/.exec(html['company.html']);
  assert.ok(card, 'privacy card present');
  for (const name of ['National Weather Service', 'USDA', 'USGS', 'FEMA', 'NOAA', 'Drought Monitor', 'Element84', 'Earth Search', 'AWS']) {
    assert.ok(!card[1].includes(name), `privacy card names ${name}`);
  }
  assert.match(card[1], /not published here yet/);
});

test('the water-use estimate says it needs the crop and stage chosen', () => {
  for (const p of ['index.html', 'solutions.html']) {
    for (const s of readableText(html[p]).split(/(?<=[.!?])\s+/)) {
      if (/how much water/i.test(s)) assert.match(s, /choose (the|its) crop/i, `${p}: ${s}`);
    }
  }
});

test('the home FAQ and its structured data say the same thing', () => {
  const shown = faqShown(html['index.html']);
  assert.ok(shown.length >= 4);
  assert.deepEqual(shown, faqData(html['index.html']));
});

// "/page.html#x", "https://report.farm/page.html#x" and "./page.html#x" are the same link.
const normalHref = (href) => href.replace(/^https?:\/\/(www\.)?report\.farm\//, './').replace(/^\/(?!\/)/, './');

test('links are compared in one form, whether written relative, rooted or absolute', () => {
  for (const h of ['/solutions.html#x', 'https://report.farm/solutions.html#x', './solutions.html#x']) {
    assert.equal(normalHref(h), './solutions.html#x', h);
  }
  assert.equal(normalHref('#top'), '#top');
});

test('every link into these pages lands on something that exists', () => {
  const sources = { 'api/v1/email/template.mjs': read('api/v1/email/template.mjs') };
  for (const f of readdirSync(APP)) if (f.endsWith('.html')) sources[f] = read(f);
  for (const f of readdirSync(APP + 'public')) if (/\.(txt|xml)$/.test(f)) sources['public/' + f] = read('public/' + f);
  const ids = Object.fromEntries(PAGES.map((p) => [p, idsIn(html[p])]));
  const broken = [];
  for (const [from, text] of Object.entries(sources)) {
    const hrefs = /\.html$/.test(from)
      ? hrefsIn(text)
      : [...text.matchAll(/(?:https?:\/\/(?:www\.)?report\.farm\/|\.\/|\/)([a-z-]+\.html#[\w-]+)/g)].map((m) => './' + m[1]);
    for (const href of hrefs.map(normalHref)) {
      const m = /^(?:\.\/)?([a-z-]+\.html)?#([\w-]+)$/.exec(href);
      if (!m) continue;
      const target = m[1] ?? from;
      if (!Object.hasOwn(ids, target)) continue;
      if (!ids[target].has(m[2])) broken.push(`${from} → ${href}`);
    }
  }
  assert.deepEqual(broken, []);
});

test('links between pages point at files that exist', () => {
  for (const p of PAGES) {
    for (const href of hrefsIn(html[p])) {
      const m = /^\.\/([\w.-]+\.html)/.exec(href);
      if (m) assert.ok(existsSync(APP + m[1]), `${p} → ${href}`);
    }
  }
});

test('squash reads entities and spacing the way a browser shows them', () => {
  assert.equal(squash('  A &amp;\n  B &rarr; C  '), 'A & B → C');
});
