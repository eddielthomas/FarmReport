// A stand-in for Anthropic's Messages API (POST /v1/messages), for the assistant's tests.
// It keeps every request it was sent, and answers from a script:
//
//   fake.next(wants('get_alerts'), says('No open alerts.'))   the next replies, in order
//   fake.status = 529                                         every call fails with this status
//   fake.delayMs = 3000                                       every reply comes this late
//
// With nothing scripted it behaves like a sensible model: it asks for every lookup once,
// then answers with the names of the lookups that gave data.
import http from 'node:http';

let n = 0;
const message = (model, stop_reason, content) => ({ id: `msg_fake_${++n}`, type: 'message', role: 'assistant', model, content, stop_reason, stop_sequence: null,
  usage: { input_tokens: 1200, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 150 } });

// Replies for the script. Each is a function of the request body.
export const wants = (...names) => (body) => message(body.model, 'tool_use', [
  { type: 'thinking', thinking: '', signature: 'fake-signature' },
  ...names.map((name) => ({ type: 'tool_use', id: `toolu_fake_${++n}`, name, input: {} })),
]);
export const says = (text) => (body) => message(body.model, 'end_turn', [{ type: 'text', text }]);
export const refuses = () => (body) => ({ ...message(body.model, 'refusal', []), stop_details: { type: 'refusal', category: null, explanation: null } });

// The tool results in the newest message of a request, parsed: [{ id, error, data }].
export const resultsIn = (body) => (body.messages.at(-1)?.content ?? []).filter((b) => b?.type === 'tool_result')
  .map((b) => { let data = b.content; try { data = JSON.parse(b.content); } catch { /* a plain sentence */ } return { id: b.tool_use_id, error: !!b.is_error, data }; });

// port 0: any free port. fake.base says where it listens.
export async function startFakeAnthropic(port = 0) {
  const fake = { base: null, calls: [], script: [], status: null, delayMs: 0,
    next(...replies) { fake.script.push(...replies); },
    reset() { fake.calls.length = 0; fake.script.length = 0; fake.status = null; fake.delayMs = 0; } };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', async () => {
      const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
      let body = null; try { body = JSON.parse(raw); } catch { /* recorded as it came */ }
      fake.calls.push({ method: req.method, url: req.url, headers: req.headers, body, raw });
      // Decided on arrival, so a late reply never takes what was scripted for a later call.
      const answer = () => {
        if (req.method !== 'POST' || req.url !== '/v1/messages') return [404, { type: 'error', error: { type: 'not_found_error', message: 'no such path' } }];
        if (fake.status) return [fake.status, { type: 'error', error: { type: fake.status === 401 ? 'authentication_error' : 'overloaded_error', message: 'the stand-in was told to fail' } }];
        const scripted = fake.script.shift();
        if (scripted) return [200, scripted(body)];
        const results = resultsIn(body);
        if (!results.length) return [200, wants(...body.tools.map((t) => t.name))(body)];
        const asked = body.messages.at(-2).content.filter((b) => b.type === 'tool_use');
        const gave = results.filter((r) => !r.error && r.data?.available === true).map((r) => asked.find((b) => b.id === r.id)?.name);
        return [200, says(`A stand-in answer, from: ${gave.join(', ') || 'nothing'}.`)(body)];
      };
      const [status, reply] = answer();
      if (fake.delayMs) await new Promise((r) => { setTimeout(r, fake.delayMs); });
      send(status, reply);
    });
  });
  await new Promise((r) => { server.listen(port, '127.0.0.1', r); });
  fake.base = `http://127.0.0.1:${server.address().port}`;
  fake.close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return fake;
}
