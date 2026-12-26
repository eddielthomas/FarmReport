// =============================================================================
// studio-roles.ts — who may change Twin Studio twins and builds.
// -----------------------------------------------------------------------------
// The same rule as the server's "setup" (api/v1/farm/features.mjs): platform staff, or
// someone with farm:onboard (owners and managers). Viewers see the studio but change
// nothing. Pure, so tests can check it without a browser (tests/unit/studio-layout.test.mjs).
// =============================================================================

export function rolesCanEditStudio(roles: readonly string[] | null | undefined): boolean {
  const r = roles ?? [];
  return r.includes('platform:admin') || r.includes('farm:onboard');
}
