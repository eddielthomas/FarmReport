// billing/plans.mjs: which Stripe Price each plan sells through, from the environment.
// What a plan costs and includes lives in platform.plan_version, not here.
const PRICE_ENV = { starter: 'STRIPE_PRICE_STARTER', growth: 'STRIPE_PRICE_GROWTH' };

export const priceIdFor = (planKey) => (PRICE_ENV[planKey] && process.env[PRICE_ENV[planKey]]) || null;

export const planKeyForPrice = (priceId) =>
  (priceId ? Object.keys(PRICE_ENV).find((k) => process.env[PRICE_ENV[k]] === priceId) ?? null : null);
