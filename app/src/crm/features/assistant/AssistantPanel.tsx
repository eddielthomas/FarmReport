// "Ask about this farm": a question in plain words, and the answers so far.
// The server decides who may ask and how often; this only shows it. docs/features/assistant.md
import * as React from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, apiGet, apiPost } from '@crm/lib/api';
import { useAuthStore, useHasRole } from '@crm/lib/auth-store';
import { useCapability } from '@crm/lib/catalogue';
import { Button } from '@crm/components/ui/button';
import { Textarea } from '@crm/components/ui/input';
import { EmptyNote } from '@crm/components/farm/Panel';

interface Entry {
  id: string; question: string; status: 'asking' | 'answered' | 'declined' | 'failed'; reason: string | null;
  answer: string | null; used: string[]; mine: boolean; asked_at: string;
}
interface Assistant { ready: boolean; per_day: number; left_today: number; questions: Entry[] }

const MAX_QUESTION = 500;   // the server checks it too
// What the server says it looked up, in the reader's words.
const LOOKED_AT: Record<string, string> = {
  greenness: 'greenness readings', alerts: 'alerts', forecast: 'the weather forecast', land: 'soil and land facts', reports: 'the list of reports',
};
const NO_ANSWER: Record<string, string> = {
  timeout: 'This took too long, so there is no answer. Ask again, or ask about one thing at a time.',
  busy: 'The answering service was busy, so there is no answer. Ask again in a few minutes.',
  too_much: 'This question needed more than one answer allows. Ask about one thing at a time.',
  no_data: "None of this farm's stored data answered this, so no answer is shown. Ask about greenness, alerts, the forecast, soil or reports.",
};
const REFUSED: Record<string, string> = {
  question_required: 'Type a question first.',
  question_too_short: 'Type a longer question.',
  question_too_long: `That question is too long. Keep it to ${MAX_QUESTION} characters.`,
  daily_limit_reached: 'Your account has used all of its questions for today. You can ask again tomorrow.',
  still_answering: 'Other questions from your account are still being answered. Ask again when they are done.',
  staff_cannot_ask: 'Report.Farm staff can read these answers but cannot ask on behalf of the customer.',
  assistant_not_set_up: "This isn't ready to use yet, so that question was not asked.",
  feature_not_available: 'Asking is switched off right now, so that question was not asked.',
  feature_not_in_plan: "Your plan doesn't include asking questions, so that question was not asked.",
};
const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
const list = (words: string[]) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`);

function Answer({ q }: { q: Entry }) {
  const used = q.used.map((k) => LOOKED_AT[k]).filter(Boolean);
  return (
    <li className="border-t border-[var(--border)] pt-3">
      <h3 className="text-[13px] font-semibold text-[var(--fg)]">{q.question}</h3>
      <p className="text-[12px] text-[var(--fg-muted)]">{q.mine ? 'You asked' : 'Someone in your account asked'} on {day(q.asked_at)}</p>
      {q.status === 'answered' ? (
        <>
          <p className="mt-1.5 max-w-[75ch] whitespace-pre-wrap break-words text-[13px] leading-relaxed text-[var(--fg)]">{q.answer}</p>
          <p className="mt-1.5 text-[12px] text-[var(--fg-muted)]">
            {used.length ? `Written from this farm's ${list(used)}.` : "No stored data for this farm was used for this answer."}
          </p>
        </>
      ) : (
        <p className="mt-1.5 max-w-[75ch] text-[13px] text-[var(--fg-muted)]">
          {q.status === 'asking' ? 'Waiting for the answer. Reload the page in a minute to see it.'
            : q.status === 'declined' ? 'The AI model declined to answer this question. Try asking it another way.'
            : NO_ANSWER[q.reason ?? ''] ?? 'Something went wrong on our side, so there is no answer. Ask again later.'}
        </p>
      )}
    </li>
  );
}

export function AssistantPanel({ farmId }: { farmId: string }) {
  const qc = useQueryClient();
  const key = ['farm', 'assistant', farmId];
  // Managers and owners, as the server requires. Staff read but do not ask.
  const staff = useAuthStore((s) => (s.user?.roles ?? []).includes('platform:admin'));
  const canAsk = useHasRole('report:generate') && !staff;
  const { usable, loading } = useCapability('assistant');  // usable is false while asking is paused
  const [text, setText] = React.useState('');
  const q = useQuery({ queryKey: key, queryFn: () => apiGet<Assistant>(`/farm/farms/${farmId}/assistant`) });
  const ask = useMutation({
    mutationFn: (question: string) => apiPost<Entry>(`/farm/farms/${farmId}/assistant`, { question }),
    onSuccess: (entry) => { if (entry.status === 'answered') setText(''); },   // keep the words when there was no answer, to ask again
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
  });

  if (q.isLoading || loading) return <EmptyNote>Loading…</EmptyNote>;
  if (q.isError || !q.data) return <p role="alert" className="text-[13px] text-[var(--risk-high)]">Couldn't load this. Reload the page to try again.</p>;
  const { ready, per_day, left_today, questions } = q.data;
  const open = ready && usable;
  const typed = text.trim();
  const refused = ask.error instanceof ApiError ? REFUSED[ask.error.message] : undefined;

  return (
    <div className="space-y-4">
      {!ready ? <EmptyNote>This isn't ready to use yet. We are still setting it up.</EmptyNote>
        : !usable ? <EmptyNote>Asking is paused for now. Earlier answers stay here.</EmptyNote>
        : staff ? <p className="text-[13px] text-[var(--fg-muted)]">Report.Farm staff can read these answers but cannot ask on the customer's behalf.</p>
        : !canAsk ? <p className="text-[13px] text-[var(--fg-muted)]">Managers and owners of your account can ask questions here. You can read the answers.</p>
        : (
          <form className="space-y-2" onSubmit={(e) => { e.preventDefault(); if (typed && !ask.isPending) ask.mutate(typed); }}>
            <label htmlFor={`ask-${farmId}`} className="block text-[13px] font-medium text-[var(--fg)]">Your question about this farm</label>
            <Textarea id={`ask-${farmId}`} rows={2} maxLength={MAX_QUESTION} value={text} disabled={ask.isPending || left_today === 0}
              placeholder="For example: Which zone lost the most greenness this month?" className="min-h-[64px]"
              onChange={(e) => setText(e.target.value)} />
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-[12px] tabular-nums text-[var(--fg-muted)]">
                {left_today === 0 ? `Your account has used all ${per_day} questions for today. You can ask again tomorrow.`
                  : `${left_today} of ${per_day} questions left today for your account.`}
              </p>
              <Button type="submit" disabled={ask.isPending || !typed || left_today === 0}>{ask.isPending ? 'Asking…' : 'Ask'}</Button>
            </div>
            {ask.isPending && <p role="status" className="text-[13px] text-[var(--fg-muted)]">Looking at this farm's data. This can take a minute or two.</p>}
            {ask.isError && <p role="alert" className="text-[13px] text-[var(--risk-high)]">{refused ?? "That question didn't go through. Check your connection and ask again."}</p>}
            {ask.isSuccess && <p role="status" className="text-[12px] text-[var(--fg-muted)]">{ask.data.status === 'answered' ? 'Answered. It is the first one below.' : 'There is no answer to that one. See below.'}</p>}
          </form>
        )}

      {open && (
        <p className="max-w-[75ch] text-[12px] text-[var(--fg-muted)]">
          Your question and the farm data needed to answer it are sent to Anthropic, whose Claude AI model writes the answer. That data includes zone names; the farm's name, people's names and email addresses are not sent.
          An AI-written answer can be wrong: check numbers on this farm's other tabs. It doesn't say why something changed, and gives no advice on products, rates or doses.
        </p>
      )}

      {questions.length === 0
        ? <EmptyNote>No questions yet.{open && canAsk && ' Ask about greenness, alerts, the forecast, soil or reports for this farm.'}</EmptyNote>
        : <ul className="space-y-3">{questions.map((entry) => <Answer key={entry.id} q={entry} />)}</ul>}
    </div>
  );
}
