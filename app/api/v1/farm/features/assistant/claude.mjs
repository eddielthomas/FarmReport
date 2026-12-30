// =============================================================================
// assistant/claude.mjs: one question, asked of Claude through Anthropic's Messages API.
// -----------------------------------------------------------------------------
// One chain of calls: the question goes out, the model asks for lookups, the server runs
// them and sends the results back, at most MAX_TOOL_ROUNDS times, all within one time
// limit. Plain fetch; no SDK is installed.
//
// What leaves the server: the fixed instructions, the date, the question as typed, and
// what the lookups returned. No key, question or farm data is ever written to our logs.
// =============================================================================

import { MAX_TOOL_ROUNDS, TOOL_KEY, buildRequest, failureOf, firstMessage, readReply, tokensOf, unsupported } from './rules.mjs';

class Failure extends Error {
  constructor(reason) { super(reason); this.reason = reason; }
}
const timedOut = (e) => e?.name === 'TimeoutError' || e?.name === 'AbortError';

async function send(cfg, messages, msLeft, fetchImpl) {
  if (msLeft <= 0) throw new Failure('timeout');
  const { url, headers, body } = buildRequest(cfg, messages);
  let r; let json = null;
  try {
    // redirect: 'error' so the key can never follow a redirect to another address.
    r = await fetchImpl(url, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(msLeft) });
    json = await r.json().catch((e) => { if (timedOut(e)) throw e; return null; });
  } catch (e) {
    if (!timedOut(e)) console.error('[assistant] could not reach the model service:', e?.cause?.code ?? e?.name ?? 'error');
    throw new Failure(timedOut(e) ? 'timeout' : 'busy');
  }
  if (!r.ok) {
    console.error('[assistant] the model service answered', r.status, typeof json?.error?.type === 'string' ? json.error.type.slice(0, 60) : '');
    throw new Failure(failureOf(r.status));
  }
  return json;
}

// runTool(name) → what the lookup found (any JSON), or null when there is no such lookup.
// → { status: 'answered' | 'declined' | 'failed', reason, answer, used, model, rounds, tokens }
//   reason: 'timeout' | 'busy' | 'unavailable' | 'too_much' | 'no_data' when failed, otherwise null
export async function converse({ cfg, question, today, zone = 'UTC', runTool, fetchImpl = fetch, clock = Date.now }) {
  const deadline = clock() + cfg.timeoutMs;
  const messages = [firstMessage(question, today, zone)];
  const given = [`${today}`];                    // what the model was told, for unsupported()
  const found = new Map();                       // a lookup asked for twice is run once
  const out = { status: 'failed', reason: 'unavailable', answer: null, used: [], model: null, rounds: 0, tokens: { input: 0, output: 0 } };
  const lookUp = (name) => {
    if (!found.has(name)) {
      found.set(name, Promise.resolve().then(() => runTool(name)).catch((e) => {
        console.error('[assistant] lookup failed:', name, e?.message ?? e);
        return undefined;
      }));
    }
    return found.get(name);
  };

  try {
    for (;;) {
      const reply = await send(cfg, messages, deadline - clock(), fetchImpl);
      const t = tokensOf(reply); out.tokens.input += t.input; out.tokens.output += t.output;
      if (typeof reply?.model === 'string') out.model = reply.model.slice(0, 100);
      const r = readReply(reply);
      // Numbers with no farm data behind them are not shown: they could only be made up.
      if (r.kind === 'answer') return unsupported(r.text, out.used, given) ? { ...out, reason: 'no_data' } : { ...out, status: 'answered', reason: null, answer: r.text };
      if (r.kind === 'refused') return { ...out, status: 'declined', reason: null };
      if (r.kind === 'cut_off') return { ...out, reason: 'too_much' };
      if (r.kind !== 'tools') return out;
      if (out.rounds >= MAX_TOOL_ROUNDS) return { ...out, reason: 'too_much' };
      out.rounds++;

      // Every call gets a result, in one message, in the order asked.
      const results = [];
      for (const { id, name } of r.calls) {
        const known = Object.hasOwn(TOOL_KEY, name);
        const data = known ? await lookUp(name) : null;
        if (!known || data === null) { results.push({ type: 'tool_result', tool_use_id: id, is_error: true, content: 'There is no such lookup.' }); continue; }
        if (data === undefined) { results.push({ type: 'tool_result', tool_use_id: id, is_error: true, content: 'This lookup failed: the data could not be read just now. Say that it is not available.' }); continue; }
        // "Looked at" lists only lookups that gave data, whatever the answer claims.
        if (data.available === true && !out.used.includes(TOOL_KEY[name])) out.used.push(TOOL_KEY[name]);
        const json = JSON.stringify(data); given.push(json);
        results.push({ type: 'tool_result', tool_use_id: id, content: json });
      }
      // The reply goes back exactly as it came: thinking blocks are only valid unchanged.
      messages.push({ role: 'assistant', content: reply.content }, { role: 'user', content: results });
    }
  } catch (e) {
    if (e instanceof Failure) return { ...out, reason: e.reason };
    console.error('[assistant] failed:', e?.message ?? e);
    return out;
  }
}
