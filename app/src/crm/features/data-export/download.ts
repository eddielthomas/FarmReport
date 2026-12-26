// Fetches one export file and hands it to the browser to save.
// lib/api.ts reads JSON only, so this sends the same request headers itself.
import { ApiError } from '@crm/lib/api';
import { useAuthStore } from '@crm/lib/auth-store';
import { useTenantStore } from '@crm/lib/tenant-store';

/**
 * What one file in a download holds. `cut` means the limit stopped it before the end and
 * more parts follow. `part` and `first` (the number of its first row, from 1) say where a
 * part of a large file starts; older answers may not have them.
 */
export interface Held { file: string; included: number; total: number; cut: boolean; part?: number; first?: number }
export interface Saved { name: string; contents: Held[] }

/** The person's own satellite builds, for anyone in the account (server feature.mjs). */
export const MINE = 'mine/scan-jobs.csv';

const isHeld = (x: unknown): x is Held => {
  const h = x as Held | null;
  return !!h && typeof h.file === 'string' && Number.isFinite(h.included) && Number.isFinite(h.total) && typeof h.cut === 'boolean'
    && (h.part === undefined || Number.isInteger(h.part)) && (h.first === undefined || Number.isInteger(h.first));
};

// An expired site pass is not a sign-out: go back through the site gate and return here,
// the way lib/api.ts does for every other request.
function toAccessGate() {
  const here = window.location.pathname + window.location.search;
  if (!window.location.pathname.endsWith('/access.html')) window.location.replace(`/access.html?next=${encodeURIComponent(here)}`);
}

/** Throws ApiError with the server's reason when the file is refused. `part` counts from 1.
 *  `file` is a file name, everything.zip, or MINE. */
export async function saveFile(file: string, part = 1): Promise<Saved> {
  const headers = new Headers({ 'x-report-farm': '1' });
  const token = useAuthStore.getState().token;
  if (token) headers.set('authorization', `Bearer ${token}`);
  const account = useTenantStore.getState().currentTenantId;
  if (account) headers.set('x-tenant-id', account);

  const query = part > 1 ? `?part=${part}` : '';
  const path = file === MINE ? MINE : encodeURIComponent(file);
  const res = await fetch(`/api/v1/farm/data-export/${path}${query}`, { headers });
  if (!res.ok) {
    let reason = `http_${res.status}`;
    try { reason = ((await res.json()) as { error?: string }).error ?? reason; } catch { /* not JSON */ }
    if (res.status === 401 && reason === 'access_gate_required') toAccessGate();
    throw new ApiError(reason, res.status);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? file.split('/').pop() ?? file;
  let contents: Held[] = [];
  try {
    const told: unknown = JSON.parse(res.headers.get('x-export-contents') ?? '[]');
    if (Array.isArray(told)) contents = told.filter(isHeld);
  } catch { /* the file is still good; we just cannot say how much it holds */ }

  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { name, contents };
}
