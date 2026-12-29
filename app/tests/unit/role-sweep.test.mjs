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

test('a sign-in with no farm access is told so, not asked to reload', async () => {
  // Someone given only ops:manage starts on the farm console; every farm call answers 403.
  const { farmsLoadError, NO_FARM_ACCESS, FARMS_FAILED } = await import('../../src/crm/lib/farm-access.ts');
  assert.equal(farmsLoadError({ status: 403, message: 'missing_permission:farm.profile.read' }), NO_FARM_ACCESS);
  assert.doesNotMatch(NO_FARM_ACCESS, /reload/i);
  for (const e of [{ status: 500 }, { status: 0 }, new Error('Failed to fetch'), null, undefined]) assert.equal(farmsLoadError(e), FARMS_FAILED);
  for (const p of ['pages/farm/MyFarms.tsx', 'pages/farm/PortfolioDashboard.tsx']) {
    const s = await src(p);
    assert.match(s, /import \{ farmsLoadError \} from '@crm\/lib\/farm-access';/, p);
    assert.match(s, /\{farmsLoadError\((q|farms)\.error\)\}/, p);
    assert.doesNotMatch(s, /Couldn't load your farms\. Reload/, p);
  }
});
