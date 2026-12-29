// Fills the pricing section from the catalogue: approved plans, listing only what is
// switched on. With none approved, or no answer, the section keeps its plain text.
import { planPrice } from '../src/crm/lib/plan-price.ts';

const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text) n.textContent = text; return n; };

try {
  const res = await fetch('/api/v1/catalogue/public');
  const plans = res.ok ? (await res.json()).data.plans.filter((p) => p.includes.length) : [];
  const grid = document.getElementById('pricing-plans');
  if (plans.length && grid) {
    for (const p of plans) {
      const price = planPrice(p.price);
      const card = el('div', 'price-card');
      card.append(el('div', 'tier', p.name), el('div', 'price custom', price.main), el('p', 'desc', [price.detail, p.audience].filter(Boolean).join('. ')));
      const list = el('ul');
      for (const f of p.includes) list.append(el('li', '', f.note ? `${f.name} (${f.note.toLowerCase()})` : f.name));
      card.append(list);
      grid.append(card);
    }
    grid.hidden = false;
    document.getElementById('pricing-title').textContent = 'Plans and prices';
    document.getElementById('pricing-note').textContent = 'Each plan lists only what works today.';
  }
} catch { /* the plain text already says what to do */ }
