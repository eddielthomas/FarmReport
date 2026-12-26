// "What is at stake": the acres of the alert's zone times a value per acre the customer
// typed in. Their own figure, and not a forecast of loss. With no figure, no amount.
import * as React from 'react';
import { Button } from '@crm/components/ui/button';
import { acresText, day, dollars, person, type Card } from './types';

type Scope = 'zone' | 'farm';
const muted = 'text-[12px] text-[var(--fg-muted)]';
const field = 'block h-9 w-full rounded-[var(--radius-md)] border border-[var(--border-strong)] bg-[var(--surface)] px-2 text-[13px] tabular-nums sm:w-44';

export function StakeLine({ card, zoneName, canAct, busy, onSave, onEditing }: {
  card: Card; zoneName: string | null; canAct: boolean; busy: boolean;
  /** Told whether the value form is open, so a cut-short card list keeps this card shown. */
  onEditing?: (open: boolean) => void;
  /** `done` is called once the change is saved. */
  onSave: (body: { zone_id: string | null; value_per_acre: number | null }, words: string, done: () => void) => void;
}) {
  const zone = zoneName ?? 'this zone';
  const [form, setForm] = React.useState<{ scope: Scope; value: string; removing: boolean } | null>(null);
  const open = () => { const scope: Scope = card.stake?.from ?? 'zone'; setForm({ scope, value: card.figures[scope]?.toString() ?? '', removing: false }); };
  const close = () => setForm(null);
  const editing = form !== null;
  React.useEffect(() => { onEditing?.(editing); }, [onEditing, editing]);

  if (card.no_stake === 'whole_farm') return <p className={muted}>This alert is about the whole farm, not one zone, so no dollar figure is shown.</p>;
  if (card.no_stake === 'zone_gone') return <p className={muted}>The zone this alert was about has been removed, so no dollar figure is shown.</p>;
  if (card.no_stake === 'no_acres') return <p className={muted}>We could not measure this zone's acres, so no dollar figure is shown.</p>;

  const s = card.stake;
  const amount = Number(form?.value);
  const valid = !!form && form.value.trim() !== '' && Number.isFinite(amount) && amount > 0 && amount <= 1_000_000;
  const id = `action-card-value-${card.alert_id}`;
  return (
    <section className="space-y-1.5">
      <h4 className="text-[12px] font-semibold">What is at stake</h4>
      {s ? (
        <>
          <p className="text-[13px]"><span className="font-semibold tabular-nums">{dollars(s.usd)}</span> in {zone}</p>
          <p className={`max-w-[75ch] tabular-nums ${muted}`}>
            {acresText(s.acres)} × {dollars(s.usd_per_acre)} an acre. The value per acre is your own figure for {s.from === 'zone' ? 'this zone' : 'this farm'}
            {s.entered_at && `, entered by ${person(s.entered_by)} on ${day(s.entered_at)}`}. The acres come from the zone's outline.
            This is what is at stake in this zone by your own figure, not a forecast of what you will lose: we cannot say what waiting will cost.
          </p>
        </>
      ) : canAct ? (
        <p className={muted}>We cannot say what waiting will cost. To see what is at stake here, add what an acre of {zone} is worth to you.</p>
      ) : (
        <p className={muted}>No value per acre has been entered for {zone}, so no dollar figure is shown. A manager or owner can add one.</p>
      )}
      {canAct && !form && <Button size="sm" variant="outline" disabled={busy} onClick={open}>{s ? 'Change the value per acre' : 'Add a value per acre'}</Button>}
      {form && (
        <form className="space-y-2.5 pt-1" onSubmit={(e) => { e.preventDefault(); if (valid) onSave({ zone_id: form.scope === 'zone' ? card.zone_id : null, value_per_acre: amount }, 'Value per acre saved.', close); }}>
          <fieldset className="space-y-1 text-[13px]">
            <legend className="mb-1 text-[12px]">Use this figure for</legend>
            {(['zone', 'farm'] as const).map((scope) => (
              <label key={scope} className="flex items-start gap-2">
                <input type="radio" name={`${id}-scope`} className="mt-0.5 size-4 shrink-0" checked={form.scope === scope}
                  onChange={() => setForm({ scope, value: card.figures[scope]?.toString() ?? '', removing: false })} />
                {scope === 'zone' ? `${zone} only` : 'Every zone on this farm that has no figure of its own'}
              </label>
            ))}
          </fieldset>
          <div>
            <label htmlFor={id} className="block text-[12px]">Value per acre, in dollars</label>
            <input id={id} type="number" inputMode="decimal" required min="0.01" max="1000000" step="0.01" className={`mt-1 ${field}`} value={form.value}
              onChange={(e) => setForm({ ...form, value: e.target.value })} />
            <p className={`mt-1 ${muted}`}>Your own figure, for example what you expect an acre to bring in this season. We do not check it or change it.</p>
          </div>
          {form.removing ? (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px]">Remove the figure for {form.scope === 'zone' ? zone : 'this farm'}?</span>
              <Button size="sm" type="button" variant="outline" disabled={busy}
                onClick={() => onSave({ zone_id: form.scope === 'zone' ? card.zone_id : null, value_per_acre: null }, 'Value per acre removed.', close)}>Remove the figure</Button>
              <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => setForm({ ...form, removing: false })}>Keep it</Button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <Button size="sm" type="submit" disabled={busy || !valid}>{busy ? 'Saving…' : 'Save'}</Button>
              <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={close}>Cancel</Button>
              {card.figures[form.scope] !== null && <Button size="sm" type="button" variant="ghost" disabled={busy} onClick={() => setForm({ ...form, removing: true })}>Remove this figure</Button>}
            </div>
          )}
        </form>
      )}
    </section>
  );
}
