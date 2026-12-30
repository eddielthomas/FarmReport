// What the public pages may not say, and small readers for checking them.
// Pure: no files, no network. Used by tests/unit/copy-pages.test.mjs.
// Notes and the questions only the owner can answer: docs/core/copy-pages.md.
//
// A rule names something the product does not do today (or a fact nobody has
// confirmed). A match is allowed only when "not", "no", "don't"… comes within a
// few words before it, so "We are not SOC 2 audited" passes, while "SOC 2 underway"
// and "SOC 2 certified, with nothing left to chance" do not.

export const RULES = Object.freeze([
  ['radar', /\bradar\b|\bSAR\b|Sentinel-1|through cloud/i, 'only optical Sentinel-2 is built'],
  ['soil-moisture', /soil[- ]moisture|moisture (signal|proxies|proxy)/i, 'no soil-moisture measurement'],
  ['water-detection', /waterlog|standing water|flood|irrigation (outage|anomal|failure|gap)|stuck pivot|\bponds?\b|\bcanals?\b|water loss|seepage/i, 'no water mapping is built'],
  ['yield-money', /yield[- ](forecast|at[- ]risk|outlook|shortfall|estimate|verification)|forecasts? (yield|the yield)|revenue[- ]at[- ]risk|action ROI|what it costs|what it's (worth|likely to cost)|financial (number|impact|exposure)|\$ at risk|in dollars/i, 'no yield or money estimate'],
  ['disease', /disease (likelihood|risk|pressure|model|cluster|score)|pest (risk|pressure|zones?|scouting)|disease (&|and) pest/i, 'no disease or pest model'],
  ['sms', /\bSMS\b|text message/i, 'alerts go by email and webhook only'],
  ['land-change', /land[- ](use|cover)[- ]?(change|shift|monitoring|evidence|detection|awareness)|deforestation|encroachment|clearing|new (structures|buildings)|earthworks/i, 'no land-change detection'],
  ['learning', /continuously learning|keeps? (sharpening|improving)|sharpens?|feed(s)? back so|accuracy keeps/i, 'nothing learns from feedback'],
  ['ai', /\bAI\b|machine learning|\bML\b/, 'no AI findings'],
  ['evi', /\bEVI\b/, 'only NDVI is measured'],
  ['standards', /\bSTAC\b|\bCOG\b|GeoParquet|\bZarr\b|\bOGC\b|ISOBUS|ISOXML|\bADAPT\b|SensorThings|\bMQTT\b|LoRaWAN|Modbus|OpenAPI|GeoPackage|Esri|QGIS/, 'integration not built'],
  ['public-api', /\/api\/v1\/findings|X-Tenant-Id|REST API|API token|Bearer/i, 'no customer API'],
  ['support-hours', /24\s*\/\s*7|on-call|around the clock|business day/i, 'support hours not decided'],
  ['self-hosting', /self-(hosted|managed)|on-prem|your own cloud|your cloud|co-located|customer-managed keys|own infrastructure/i, 'hosted service only'],
  ['certification', /SOC ?2|ISO ?27001|ISO 31000|GDPR|CCPA|\bGRI\b|SASB|Scope 3|GLOBALG\.?A\.?P|SAI FSA|certified|compliant|compliance program/i, 'no audit or certification'],
  ['residency', /data[- ]residency|residency region/i, 'no residency choice'],
  ['encryption', /encrypt/i, 'not confirmed'],
  ['diligence', /diligence pack|SBOM|under NDA/i, 'no such pack'],
  ['signed-records', /immutable|signed (audit|evidence|report|time-stamps|and queryable)|audit trail on every|every (query|observation)/i, 'not built'],
  ['sso', /single sign-on|\bSSO\b|per-field permission/i, 'not built'],
  ['twin', /autonomous|digital twin|machinery|field sensors|optional sensors?/i, 'not built'],
  ['rwr', /underground|water utilit|\bleak|pipeline|quarter-trillion|command center|work orders?|\bcrews?\b|\bSLA\b|dispatch|case board|operations desk/i, 'left over from the water-utility product'],
  ['confidence', /confidence (score|level|indicator|ranking)|confidence-scored|likely cause|likelihood/i, 'no confidence model'],
  ['verified', /findings (are )?verified|verified, then|checked before they become/i, 'findings are not checked by a person'],
  ['landsat', /Landsat/i, 'only Sentinel-2 is read'],
  ['commercial-imagery', /commercial (imagery|SAR|VHR|tasking)|tasking|on escalation/i, 'sharp images are not built'],
  ['insurer', /parametric|post-event|pre-bind|loss adjustment/i, 'no insurer product'],
  ['company-facts', /founded (in )?20\d\d|Founded 20\d\d|\bInc\.|incorporated|founders\b|group of operators|founding team/i, 'company facts not confirmed'],
  ['customers', /launch partners|customers running|\bpilots?\b|in active rollout|\btrusted\b|\b(used|relied on|chosen) by (leading|top|major|over|more than|hundreds|thousands|\d|growers|farmers|farms|customers|brands|teams|companies)|\b\d[\d,.]*\s*[km]?\+?\s*(growers|farmers|farms|customers|acres|hectares|users|suppliers|brands)\b/i, 'no customers, pilots or usage figures confirmed'],
  ['hiring', /\bhiring\b|job posting/i, 'no open roles confirmed'],
  ['status', /All services operational/i, 'no live status'],
  ['accuracy', /accura(te|cy)|precision|\d+\s?% (right|correct)/i, 'no measured accuracy'],
  ['price', /\$\s?[\d,]+(\.\d+)?\s*(\/|per|an|a)\s*(month|mo|year|yr|acre|hectare|ha)\b|from \$\s?\d|\bStarter\b|Enterprise plan|Growth plan/i, 'prices come from the catalogue only'],
  // Built in code but not approved by the owner for the public site (review, 2026-12-20).
  ['unapproved', /Drought Monitor|\bNOAA\b|morning view|fingerprint|audit log|tried again|retried|from a CSV or GeoJSON|five weeks|a week and about a month/i, 'built, but not approved for the public site'],
  // A partial list of who receives field locations reads as a full one.
  ['data-flows', /\bwe send\b|\bis sent to\b|\bare sent to\b/i, 'which data flows to publish is an owner question'],
]);

const NEGATION = /\b(not|no|don't|doesn't|cannot|can't|never|isn't|aren't|won't|nor|nothing|none)\b/i;
const NEAR = 8; // how many words before a match a negation may sit

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rarr: '→', middot: '·', mdash: '—', ndash: '–' };
export function decode(s) {
  return String(s)
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&([a-z]+);/gi, (m, n) => (Object.hasOwn(ENTITIES, n.toLowerCase()) ? ENTITIES[n.toLowerCase()] : m));
}

export const squash = (s) => decode(s).replace(/\s+/g, ' ').trim();

// The words a visitor or a search engine reads: the visible text, the meta
// descriptions and titles, image alt text, and every string inside JSON-LD.
export function readableText(html) {
  const parts = [];
  for (const m of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    const walk = (v) => {
      if (typeof v === 'string') { if (!/^https?:\/\//.test(v)) parts.push(v); } // addresses are not claims
      else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === 'object') Object.values(v).forEach(walk);
    };
    walk(JSON.parse(m[1]));
  }
  for (const m of html.matchAll(/<meta [^>]*content="([^"]*)"/g)) parts.push(m[1]);
  for (const m of html.matchAll(/\balt="([^"]*)"/g)) parts.push(m[1]);
  const body = html
    .replace(/<script[\s\S]*?<\/script>/g, ' ')
    .replace(/<style[\s\S]*?<\/style>/g, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/li|\/h\d|\/summary|\/td|\/th)[^>]*>/gi, '. ')
    .replace(/<[^>]+>/g, ' ');
  parts.push(body);
  return parts.map(squash).join('. ');
}

export const sentences = (text) => text.split(/(?<=[.!?])\s+|\s+[·|]\s+|\.\s*\./).map((s) => s.trim()).filter(Boolean);

// Every sentence that makes a claim the product cannot back today.
export function claimsIn(text) {
  const found = [];
  for (const s of sentences(text)) {
    if (/\?\.?$/.test(s)) continue; // a question asserts nothing
    for (const [rule, re] of RULES) {
      const all = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
      for (const m of s.matchAll(all)) {
        const before = s.slice(0, m.index).split(/\s+/).slice(-NEAR).join(' ');
        if (!NEGATION.test(before)) { found.push({ rule, sentence: s }); break; }
      }
    }
  }
  return found;
}

export const idsIn = (html) => new Set([...html.matchAll(/\sid="([^"]+)"/g)].map((m) => m[1]));
export const hrefsIn = (html) => [...html.matchAll(/\shref="([^"]*)"/g)].map((m) => decode(m[1]));
export const scriptsIn = (html) => [...html.matchAll(/<script\b[^>]*\ssrc="([^"]+)"/g)].map((m) => m[1]);

export function jsonLd(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));
}

// The visible FAQ: <details><summary>Q</summary><div class="answer">A</div></details>.
export function faqShown(html) {
  return [...html.matchAll(/<details>\s*<summary>([\s\S]*?)<\/summary>\s*<div class="answer">([\s\S]*?)<\/div>\s*<\/details>/g)]
    .map((m) => ({ q: squash(m[1].replace(/<[^>]+>/g, '')), a: squash(m[2].replace(/<[^>]+>/g, '')) }));
}

// The FAQ as search engines read it, from FAQPage JSON-LD.
export function faqData(html) {
  const out = [];
  const visit = (v) => {
    if (!v || typeof v !== 'object') return;
    if (Array.isArray(v)) return v.forEach(visit);
    if (v['@type'] === 'FAQPage') for (const q of v.mainEntity ?? []) out.push({ q: squash(q.name), a: squash(q.acceptedAnswer?.text ?? '') });
    else Object.values(v).forEach(visit);
  };
  jsonLd(html).forEach(visit);
  return out;
}
