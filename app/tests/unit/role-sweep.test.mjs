// Found by opening every page as every role (wave 20). The screens are .tsx files the unit
// runner cannot load, so these guard the shape of each fix in the source.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const src = (p) => readFile(new URL(`../../src/crm/${p}`, import.meta.url), 'utf8');

test('adding a farm asks for suppliers only when the account has the buyer portfolio', async () => {
  // Without it the server answers 402, which every trial, basic and pro owner saw in the console.
  const s = await src('pages/farm/OnboardingCopilot.tsx');
  assert.match(s, /const portfolio = useCapability\('buyer-portfolio'\);/);
  assert.match(s, /queryFn: \(\) => apiGet<SupplierRollup\[\]>\('\/farm\/portfolio\/suppliers'\),\s*enabled: canOnboard && portfolio\.usable,/);
  assert.match(s, /\{portfolio\.usable && <div className="space-y-1\.5">\s*<Label htmlFor="supplier"/, 'no empty supplier picker');
});

test('the billing page asks for invoices only for people the server shows them to', async () => {
  // A viewer or manager was told "Couldn't load your invoices. Reload the page" for a refusal.
  const s = await src('components/billing/BillingPanel.tsx');
  assert.match(s, /const seesInvoices = useHasAnyRole\('account:owner', 'sales:manage'\);/);
  assert.match(s, /apiGet<Invoice\[\]>\('\/billing\/invoices'\), enabled: seesInvoices \}\)/);
  assert.match(s, /\{!seesInvoices \? \(\s*<div[^>]*>An account owner can see the invoices\.<\/div>/);
  // The rule matches the server's gate in api/v1/index.mjs.
  const index = await readFile(new URL('../../api/v1/index.mjs', import.meta.url), 'utf8');
  assert.match(index, /const ownInvoices = path === '\/billing\/invoices' && \(req\.user\.roles \?\? \[\]\)\.includes\('account:owner'\);/);
  assert.match(index, /if \(!requireRole\(req, res, 'sales:manage'\)\) return true;/);
});
