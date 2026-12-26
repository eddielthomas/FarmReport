// The contact form's farm codes, its captcha rule, the contact and welcome emails, and
// the public files machines read (docs/core/copy-contact.md).
import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// Loading the contact handler builds a database pool. These settings point nowhere;
// none of the paths tested here reach the database.
Object.assign(process.env, { PGHOST: '127.0.0.1', PGPORT: '9', PGUSER: 'nobody', PGDATABASE: 'nowhere_test' });
const C = await import('../../api/v1/contact.mjs');
const T = await import('../../api/v1/email/templates.mjs');

const APP = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (p) => readFileSync(join(APP, p), 'utf8');

// ---- form codes -------------------------------------------------------------------

test('farm codes are accepted as they are', () => {
  for (const code of Object.keys(C.OPERATION_TYPES)) assert.equal(C.farmCode('industry', code), code);
  for (const code of Object.keys(C.INTERESTS)) assert.equal(C.farmCode('mission_line', code), code);
  assert.equal(C.farmCode('industry', '  Row_Crops '), 'row_crops');
});

test('the old codes the form used to send are filed under the farm code they stood for', () => {
  const ops = { water: 'row_crops', oil_gas: 'orchard_vineyard', power: 'livestock_mixed', defense: 'buyer',
    insurance: 'ag_insurance', asset_finance: 'ag_lending', other: 'other' };
  for (const [old, code] of Object.entries(ops)) assert.equal(C.farmCode('industry', old), code, old);
  const asks = { leak_loss: 'crop_health', asset_recovery: 'field_change', infra_risk: 'yield_risk',
    physical_ai: 'farm_map', integration: 'integration', ops: 'reports' };
  for (const [old, code] of Object.entries(asks)) assert.equal(C.farmCode('mission_line', old), code, old);
});

test('anything else is refused, and the two lists are not mixed up', () => {
  for (const v of ['', 'nope', 'toString', '__proto__', 'constructor', null, undefined, 5, {}]) {
    assert.equal(C.farmCode('industry', v), null, String(v));
    assert.equal(C.farmCode('mission_line', v), null, String(v));
  }
  assert.equal(C.farmCode('industry', 'crop_health'), null);
  assert.equal(C.farmCode('mission_line', 'row_crops'), null);
  assert.equal(C.farmCode('constructor', 'other'), null);
});

test('every code has a readable label, and old codes read as farm labels', () => {
  for (const [code, label] of Object.entries({ ...C.OPERATION_TYPES, ...C.INTERESTS })) {
    assert.ok(label && !label.includes('_'), code);
  }
  assert.equal(C.choiceLabel('mission_line', 'leak_loss'), 'Crop health');
  assert.equal(C.choiceLabel('industry', 'defense'), 'Agribusiness or buyer');
  assert.equal(C.choiceLabel('industry', ''), 'Not given');
  assert.equal(C.choiceLabel('industry', 'something_else'), 'something_else');
  const all = Object.values({ ...C.OPERATION_TYPES, ...C.INTERESTS }).join(' ').toLowerCase();
  for (const word of ['leak', 'water', 'defense', 'physical ai', 'oil', 'power', 'twin']) assert.ok(!all.includes(word), word);
});

// ---- captcha ------------------------------------------------------------------------

test('the captcha is skipped only in development without a secret', () => {
  assert.equal(C.captchaPlan({ TURNSTILE_SECRET_KEY: 's', NODE_ENV: 'production' }), 'verify');
  assert.equal(C.captchaPlan({ TURNSTILE_SECRET_KEY: 's', NODE_ENV: 'development' }), 'verify');
  assert.equal(C.captchaPlan({ NODE_ENV: 'development' }), 'skip');
  for (const NODE_ENV of ['production', 'test', 'staging', '', undefined]) {
    assert.equal(C.captchaPlan({ NODE_ENV }), 'refuse', String(NODE_ENV));
    assert.equal(C.captchaPlan({ NODE_ENV, TURNSTILE_SECRET_KEY: '' }), 'refuse', String(NODE_ENV));
  }
});

function fakeCall(body) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.headers = { 'content-type': 'application/json', 'user-agent': 'unit' };
  req.socket = { remoteAddress: '127.0.0.1' };
  const res = { status: 0, body: '', headers: {},
    setHeader(k, v) { this.headers[k] = v; }, writeHead(s, h) { this.status = s; Object.assign(this.headers, h); },
    end(b) { this.body = String(b ?? ''); } };
  return { req, res };
}
const goodForm = {
  first_name: 'Ann', last_name: 'Bee', email: 'ann@bee-farms.example', company: 'Bee Farms',
  industry: 'row_crops', mission_line: 'crop_health', message: 'Two hundred acres of corn near Ames, Iowa.',
  consent_privacy: true, turnstile_token: 'anything',
};

test('a field that is not text is refused with 400 before anything else happens', async () => {
  for (const [over, error] of [
    [{ industry: ['row_crops'] }, 'industry_invalid'], [{ mission_line: { toString: 1 } }, 'mission_line_invalid'],
    [{ last_name: 7 }, 'last_name_invalid'], [{ 'cf-turnstile-response': {} }, 'cf_turnstile_response_invalid'],
  ]) {
    const { req, res } = fakeCall({ ...goodForm, ...over });
    await C.submit(req, res);
    assert.equal(res.status, 400, JSON.stringify(over));
    assert.equal(JSON.parse(res.body).error, error);
  }
  assert.equal(C.badTextField({ first_name: 'Ann', industry: undefined, role: null }), null);
});

test('the address comes from x-forwarded-for only behind a trusted proxy (the hop our proxy added), and only if it is an address', () => {
  const req = (xff, sock = '10.0.0.9') => ({ headers: xff === undefined ? {} : { 'x-forwarded-for': xff }, socket: { remoteAddress: sock } });
  assert.equal(C.clientIp(req('203.0.113.7'), {}), '10.0.0.9');
  assert.equal(C.clientIp(req('203.0.113.7'), { TRUST_PROXY: '0' }), '10.0.0.9');
  assert.equal(C.clientIp(req('203.0.113.7, 10.0.0.1'), { TRUST_PROXY: '1' }), '10.0.0.1');
  assert.equal(C.clientIp(req('not-an-ip'), { TRUST_PROXY: '1' }), '10.0.0.9');
  assert.equal(C.clientIp(req(undefined, 'garbage'), {}), null);
  assert.equal(C.clientIp(req('::1'), { TRUST_PROXY: '1' }), '::1');
});

test('outside development a missing secret refuses the form, before anything is saved', async () => {
  const keep = { NODE_ENV: process.env.NODE_ENV, TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY };
  process.env.NODE_ENV = 'production'; delete process.env.TURNSTILE_SECRET_KEY;
  try {
    const { req, res } = fakeCall(goodForm);
    await C.submit(req, res);   // the database settings point nowhere: a save would throw or 500
    assert.equal(res.status, 503);
    assert.equal(JSON.parse(res.body).error, 'captcha_unavailable');
  } finally {
    for (const [k, v] of Object.entries(keep)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

test('an unknown answer is refused with the field it belongs to', async () => {
  for (const [field, error] of [['industry', 'industry_invalid'], ['mission_line', 'mission_line_invalid']]) {
    const { req, res } = fakeCall({ ...goodForm, [field]: 'water_utility' });
    await C.submit(req, res);
    assert.equal(res.status, 400);
    assert.equal(JSON.parse(res.body).error, error);
  }
  const { req, res } = fakeCall({ ...goodForm, industry: '' });
  await C.submit(req, res);
  assert.equal(JSON.parse(res.body).error, 'industry_required');
});

// ---- emails -------------------------------------------------------------------------

const banned = [/leak/i, /24\s*\/\s*7/, /on-call/i, /mission/i, /SLA/, /specialist/i, /1 business day/i, /one business day/i];

test('the visitor email shows the farm label and one reply time, and nothing about 24/7', () => {
  const t = T.contactConfirmation({ first_name: 'Ann', mission_line: C.choiceLabel('mission_line', 'leak_loss'), message: 'Corn near Ames.' });
  assert.match(t.text, /You asked about: Crop health/);
  assert.match(t.text, /5 business days/);
  for (const re of banned) assert.doesNotMatch(t.subject + t.text + t.html, re, String(re));
});

test('the visitor email repeats nothing the visitor wrote but their first name', () => {
  // It goes to an address nobody has checked, so it must not carry text to a stranger.
  const t = T.contactConfirmation({ first_name: 'Ann\r\nBcc: x', mission_line: 'Crop health', message: 'BUY CHEAP PILLS at spam.example' });
  assert.doesNotMatch(t.text + t.html, /PILLS|spam\.example/);
  assert.doesNotMatch(t.subject + t.text.split('\n').find((l) => l.includes('Thank you')), /\r/);
});

test('the internal email subject stays on one line whatever the visitor typed', () => {
  const t = T.contactInternal({ first_name: 'Ann', last_name: 'B\r\nBcc: victim@example.com', email: 'a@x.example',
    company: 'Bee\nFarms', industry: 'Row crops', mission_line: 'Crop health', message: 'hi', newsletter: false });
  assert.doesNotMatch(t.subject, /[\r\n]/);
  assert.match(t.subject, /^\[Contact\] Ann B +Bcc: victim@example\.com · Bee Farms · Crop health$/);
});

test('the internal email shows both farm labels', () => {
  const t = T.contactInternal({ first_name: 'Ann', last_name: 'Bee', email: 'ann@x.example', company: 'Bee Farms',
    industry: C.choiceLabel('industry', 'water'), mission_line: C.choiceLabel('mission_line', 'infra_risk'),
    message: 'hello', newsletter: false, ip: '1.2.3.4', user_agent: 'x' });
  assert.equal(t.subject, '[Contact] Ann Bee · Bee Farms · Yield and risk');
  assert.match(t.text, /Operation type: Row crops/);
  assert.match(t.text, /Asked about: Yield and risk/);
  for (const re of [/leak/i, /water/i, /mission/i]) assert.doesNotMatch(t.subject + t.text, re, String(re));
});

test('an empty answer reads as not given, never as a crash', () => {
  const t = T.contactConfirmation({ first_name: 'Ann', mission_line: '', message: '' });
  assert.match(t.text, /You asked about: Not given/);
});

test('the welcome email describes the farm product, not the old screens', () => {
  const t = T.welcome({ first_name: 'Ann', tenant_name: 'Bee Farms' });
  assert.match(t.text, /first farm/);
  // No new claims either: nothing about crop health readings or how long they take.
  for (const re of [/right rail/i, /coach-mark/i, /AI summary/i, /portfolio map/i, /GeoTIFF/i, /customer portal/i, /in seconds/i, /live/i,
    /crop health/i, /few weeks/i, /satellite/i, /each clear pass/i]) {
    assert.doesNotMatch(t.text, re, String(re));
  }
});

// ---- pages and the files machines read ----------------------------------------------

const claims = [/RWR/, /rwrsentinel/i, /AlphaGeo/i, /24\s*\/\s*7/, /SOC\s*2/i, /ISO 27001/i, /mission desk/i];

test('the contact form sends only codes the server accepts', () => {
  const html = read('contact.html');
  const select = (id) => [...html.match(new RegExp(`<select id="${id}"[\\s\\S]*?</select>`))[0].matchAll(/value="([^"]*)"/g)].map((m) => m[1]);
  assert.deepEqual(select('industry').filter(Boolean), Object.keys(C.OPERATION_TYPES));
  assert.deepEqual(select('missionLine').filter(Boolean), Object.keys(C.INTERESTS));
  assert.deepEqual(select('timeline').filter(Boolean), ['within_30', '1_3_mo', '3_6_mo', 'exploring']);
});

test('the contact page makes no claim it cannot keep', () => {
  const html = read('contact.html');
  for (const re of [...claims, /seepage/i, /flood/i, /water loss/i, /on-call/i, /one business day/i, /1 business day/i, /leak/i, /physical/i]) {
    assert.doesNotMatch(html, re, String(re));
  }
  assert.match(html, /5 business days/);
});

test('the contact page adds no capability claims: no bullet lists of features, no too-late framing', () => {
  const html = read('contact.html');
  const audience = html.match(/<div class="aud-grid"[\s\S]*?<\/section>/)[0];
  assert.doesNotMatch(audience, /<li>/);
  for (const re of [/two clear satellite passes/i, /share by link/i, /supplier farms in one view/i, /readings come from/i,
    /pests and diseases/i, /finding out too late/i, /farm plan/i, /Crop health from satellite images, alerts/i]) {
    assert.doesNotMatch(html, re, String(re));
  }
});

// access.html: where the gate sends people afterwards. The rule is read out of the page.
function loadSafeNext() {
  const html = read('access.html');
  const src = html.match(/\/\/ ---- safeNext:[^\n]*\n([\s\S]*?)\/\/ ---- end safeNext ----/)[1];
  return new Function(`${src}; return safeNext;`)();
}

test('the access page follows ?next= only to this site', () => {
  const safeNext = loadSafeNext();
  const O = 'https://report.farm';
  const go = (v) => safeNext(v, O);
  // How a browser would read where it lands (it drops tabs and line breaks first).
  const lands = (v) => new URL(v.replace(/[\t\n\r]/g, ''), `${O}/access.html`).origin;
  for (const v of ['/\t/evil.example', '/\n/evil.example', '/\r\n/evil.example', '//evil.example', '/\\evil.example',
    '/%5C/evil.example', 'javascript:alert(1)', 'https://evil.example/', ' /x', '/ /evil.example', '/.//evil.example',
    '/x/..//evil.example', '', null, undefined]) {
    const out = go(v);
    assert.equal(lands(out), O, `${JSON.stringify(v)} -> ${out}`);
    assert.ok(out === './login.html' || out.startsWith(O + '/'), `${JSON.stringify(v)} -> ${out}`);
  }
  assert.equal(go('/dashboard.html?tab=farms#top'), O + '/dashboard.html?tab=farms#top');
  assert.equal(go('/operations.html'), O + '/operations.html');
  // From the query string, as the page reads it.
  for (const q of ['?next=/%09/evil.example', '?next=/%0A/evil.example', '?next=/%0D%0A/evil.example', '?next=/%5Cevil.example']) {
    const v = new URLSearchParams(q).get('next');
    assert.equal(go(v), './login.html', q);
  }
});

test('the register and access pages are Report.Farm pages without badges', () => {
  for (const page of ['register.html', 'access.html']) {
    const html = read(page);
    for (const re of [...claims, /NDA/, /AG-X/]) assert.doesNotMatch(html, re, `${page} ${re}`);
    assert.match(html, /Report\.Farm/);
  }
});

test('llms files carry no prices, accuracy figures, unbuilt scans or old claims', () => {
  for (const f of ['public/llms.txt', 'public/llms-full.txt']) {
    const txt = read(f);
    for (const re of [...claims, /\$\s*\d/, /\d\s*%/, /true positive/i, /false positive/i, /Sentinel-1/i, /\bSAR\b/, /InSAR/i,
      /thermal/i, /Planet\b/, /Maxar/i, /PyTorch/i, /physical ai/i, /GDPR-compliant/i, /SLA/]) {
      assert.doesNotMatch(txt, re, `${f} ${re}`);
    }
    assert.match(txt, /none of it is switched on for customers in general yet/, f);
    assert.match(txt, /not yet publicly released/, f);
  }
});

test('the sitemaps list only pages that exist, without fragments', () => {
  for (const f of ['public/sitemap.xml', 'public/sitemap-images.xml']) {
    const xml = read(f);
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
    assert.ok(locs.length > 0, f);
    for (const loc of locs) {
      assert.ok(loc.startsWith('https://report.farm/'), loc);
      assert.ok(!loc.includes('#'), loc);
      const path = loc.slice('https://report.farm/'.length) || 'index.html';
      assert.ok(existsSync(join(APP, path)) || existsSync(join(APP, 'public', path)), `${f} lists ${loc}, which does not exist`);
    }
    for (const re of [/Mission-grade/i, /physical AI/i, /24\/7/, /NDA/, /one business day/i]) assert.doesNotMatch(xml, re, `${f} ${re}`);
  }
});

test('the social images carry no RWR branding', () => {
  const dir = join(APP, 'public', 'og');
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.svg'))) {
    const svg = readFileSync(join(dir, f), 'utf8');
    for (const re of [/RWR/, /rwrsentinel/i, /SENTINEL/, /SAR/, /leak/i, /defense/i, /Resilient Water/i, /24\/7/]) {
      assert.doesNotMatch(svg, re, `${f} ${re}`);
    }
    assert.match(svg, /Report\.Farm/, f);
  }
});
