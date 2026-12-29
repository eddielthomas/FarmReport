// What to say when the farm list cannot be read. A 403 is not a passing fault: the person's
// sign-in has no farm access in this account (for example someone given only ops:manage, whose
// start page is still the farm console), so "reload the page" would never help.
// No imports: the unit tests load this file directly.

export const NO_FARM_ACCESS = "This sign-in doesn't include the farms in this account. Ask an account owner to add you to the team.";
export const FARMS_FAILED = "Couldn't load your farms. Reload the page to try again.";

export function farmsLoadError(e: unknown): string {
  const status = (e as { status?: unknown } | null)?.status;
  return status === 403 ? NO_FARM_ACCESS : FARMS_FAILED;
}
