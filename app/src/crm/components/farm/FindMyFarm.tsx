// =============================================================================
// FindMyFarm — the keystone onboarding affordance: locate a farm's parcel
// boundary automatically (via the AlphaGeo gateway relay) so the user doesn't
// have to hand-import GeoJSON.
// -----------------------------------------------------------------------------
// Two ways in:
//   • Type an address   → GET /farm/gw/parcel-by-address?q, then our own
//                          address lookup GET /farm/geo/search?q
//   • Drop a pin on the  → GET /farm/gw/parcel?lat&lon, then GET /farm/geo/reverse
//     satellite map        (or a square around the pin when lookup is not set up)
// A resolved parcel boundary is handed up via onParcel(boundary) — the SAME sink
// the manual BoundaryImport feeds, so review/create are untouched.
//
// Every lookup here (parcel, address, auto-trace) is the 'auto-trace' capability on
// the server (catalogue.mjs ROUTES), so the whole block shows only when it is usable.
//
// GRACEFUL BY DESIGN: when the gateway env is unset the relay returns a 503 and
// the client reports { configured:false }. We then collapse to a subtle note and
// let the manual import/paste path below carry onboarding — it is NEVER blocked.
//
// Style: tokens only (cobalt --accent, warm --surface/--fg-muted), frosted
// over-map controls, WebGL-failure fallback — matching BoundaryImport.
// =============================================================================

import * as React from 'react';
import maplibregl from 'maplibre-gl';
import 'maplibre-gl/dist/maplibre-gl.css';
import { MapPin, Search, Loader2, Check, Info, Crosshair, Wand2 } from 'lucide-react';
import { cn } from '@crm/lib/utils';
import { Button } from '@crm/components/ui/button';
import { Input } from '@crm/components/ui/input';
import {
  findParcelByPoint, findParcelByAddress, type Parcel,
} from '@crm/lib/gateway-parcel';
import { segmentFieldAtPoint, pickFieldForPin } from '@crm/lib/gateway-vision';
import { useCapability, useCatalogue } from '@crm/lib/catalogue';
import { acresText } from './farm-words';
import { OpenStreetMapCredit } from './Credits';
import { ESRI_ATTRIBUTION, fromOpenStreetMap } from './credit-words';

type Polygonal = GeoJSON.Polygon | GeoJSON.MultiPolygon;

// Keyless Esri satellite substrate — same source BoundaryImport's preview uses,
// so the "find" map and the "preview" map read as one surface. Rendered on a
// globe (maplibre v5 projection) with an atmosphere so onboarding opens on the
// whole planet, then flies down to the located farm.
const SATELLITE_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  projection: { type: 'globe' },
  sources: {
    'esri-imagery': {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      attribution: ESRI_ATTRIBUTION,
    },
  },
  sky: {
    'sky-color': '#0a1a3a',
    'sky-horizon-blend': 0.5,
    'horizon-color': '#3a5f8a',
    'horizon-fog-blend': 0.6,
    'fog-color': '#0B0A08',
    'fog-ground-blend': 0.4,
    'atmosphere-blend': ['interpolate', ['linear'], ['zoom'], 0, 1, 4, 0.5, 8, 0],
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#05060a' } },
    { id: 'esri-imagery', type: 'raster', source: 'esri-imagery' },
  ],
};

// Centroid of a (multi)polygon boundary — used to fly the globe to the farm.
function boundaryCenter(b: Polygonal): [number, number] {
  const rings = b.type === 'Polygon' ? [b.coordinates[0]] : b.coordinates.map((p) => p[0]);
  let x = 0, y = 0, n = 0;
  for (const ring of rings) for (const [lng, lat] of ring) { x += lng; y += lat; n++; }
  return n ? [x / n, y / n] : [0, 0];
}

type Status = 'idle' | 'searching' | 'found' | 'notfound' | 'lookupoff' | 'error';

export interface FindMyFarmProps {
  /** Called with the resolved parcel boundary — feeds the same state manual import sets. */
  onParcel: (boundary: Polygonal) => void;
  className?: string;
}

export function FindMyFarm({ onParcel, className }: FindMyFarmProps) {
  const lookup = useCapability('auto-trace');
  // A catalogue that failed to load says nothing about the account: say that, not "not available".
  const catalogueFailed = useCatalogue().isError;
  const [address, setAddress] = React.useState('');
  const [status, setStatus] = React.useState<Status>('idle');
  // null until we learn the gateway isn't wired up; once false we collapse to a note.
  const [configured, setConfigured] = React.useState(true);
  const [found, setFound] = React.useState<Parcel | null>(null);
  // Where to fly the globe: a located parcel's centroid (or a dropped pin).
  const [focus, setFocus] = React.useState<{ lng: number; lat: number; zoom: number } | null>(null);
  // Last located point (dropped pin or resolved address) — the AI auto-trace anchor.
  const [lastPoint, setLastPoint] = React.useState<{ lat: number; lon: number } | null>(null);

  // Handle a GatewayResult uniformly for both entry points.
  const consume = React.useCallback((
    res: { configured: true; parcel: Parcel | null; addressLookupOff?: boolean } | { configured: false },
  ) => {
    if (!res.configured) {
      setConfigured(false);
      setStatus('idle');
      return;
    }
    if (res.addressLookupOff) {
      setStatus('lookupoff');
      setFound(null);
      return;
    }
    if (!res.parcel) {
      setStatus('notfound');
      setFound(null);
      return;
    }
    setFound(res.parcel);
    setStatus('found');
    const [lng, lat] = boundaryCenter(res.parcel.boundary);
    setFocus({ lng, lat, zoom: 14 });
    setLastPoint({ lat, lon: lng });
    onParcel(res.parcel.boundary);
  }, [onParcel]);

  const runAddress = React.useCallback(async () => {
    const q = address.trim();
    if (!q) return;
    setStatus('searching');
    try {
      consume(await findParcelByAddress(q));
    } catch {
      setStatus('error');
    }
  }, [address, consume]);

  const runPoint = React.useCallback(async (lat: number, lon: number) => {
    setLastPoint({ lat, lon });
    setStatus('searching');
    try {
      consume(await findParcelByPoint(lat, lon));
    } catch {
      setStatus('error');
    }
  }, [consume]);

  if (lookup.loading) return null;
  // Not switched on for this customer, or gateway not wired up (env unset): a subtle, non-blocking note.
  if (!lookup.usable || !configured) {
    return (
      <div
        className={cn(
          'flex items-start gap-2 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-sunken)]/50 px-3.5 py-2.5 text-[12px] text-[var(--fg-muted)]',
          className,
        )}
      >
        <Info className="mt-0.5 size-3.5 shrink-0 text-[var(--fg-subtle)]" />
        <span>
          {lookup.usable
            ? "Finding your farm automatically isn't connected yet. Draw or import your boundary below."
            : catalogueFailed
              ? "Couldn't check whether finding your farm is available. Draw or import your boundary below."
              : "Finding your farm automatically isn't available on your account yet. Draw or import your boundary below."}
        </span>
      </div>
    );
  }

  const busy = status === 'searching';

  return (
    <div
      className={cn(
        'rounded-[var(--radius-xl)] border border-[var(--border)] bg-[var(--surface-sunken)]/40 p-4 space-y-3',
        className,
      )}
    >
      <div className="flex items-center gap-2 text-[12px] font-semibold uppercase tracking-[var(--tracking-wide)] text-[var(--fg-muted)]">
        <Crosshair className="size-3.5 text-[var(--accent)]" /> Find my farm
      </div>
      <p className="text-[12px] text-[var(--fg-muted)]">
        Type your farm address, or drop a pin on the map — we'll pull the parcel boundary for you.
        You can fine-tune it below afterward.
      </p>

      {/* Address lookup */}
      <div className="flex items-center gap-2">
        <Input
          value={address}
          onChange={(e) => setAddress(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); void runAddress(); } }}
          placeholder="e.g. 1200 County Road 14, Fresno, CA"
          className="h-9 flex-1 text-[13px]"
          disabled={busy}
        />
        <Button type="button" variant="accent" size="sm" onClick={() => void runAddress()} disabled={busy || !address.trim()}>
          {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Search className="size-3.5" />} Find
        </Button>
      </div>

      {/* Drop-a-pin globe */}
      <PinMap onPick={(lat, lon) => void runPoint(lat, lon)} busy={busy} focus={focus} />

      {/* Result / status line */}
      {status === 'found' && found && (
        <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[color-mix(in_oklch,var(--risk-healthy)_40%,transparent)] bg-[color-mix(in_oklch,var(--risk-healthy-fill)_12%,transparent)] px-3 py-2 text-[12px] text-[var(--fg)]">
          <Check className="mt-0.5 size-3.5 shrink-0 text-[var(--risk-healthy)]" />
          <span>
            {found.approximate ? 'Located your farm' : 'Found your parcel'}
            {found.address ? <> — <span className="font-medium">{found.address}</span></> : ''}
            {acresText(found.areaHa) != null && <> · <span className="tabular-nums">{acresText(found.areaHa)}</span></>}.
            {found.approximate
              ? <> {' '}This is an <span className="font-medium">approximate</span> outline — drag its corners below to trace your exact boundary.</>
              : <> {' '}Not right? Adjust below or import manually.</>}
          </span>
        </div>
      )}
      {status === 'found' && fromOpenStreetMap(found) && <OpenStreetMapCredit className="-mt-1 px-1" />}
      {status === 'notfound' && (
        <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)]/60 px-3 py-2 text-[12px] text-[var(--fg-muted)]">
          <Info className="mt-0.5 size-3.5 shrink-0 text-[var(--fg-subtle)]" />
          <span>No parcel found there. Try a more specific address, drop the pin on the field, or import the boundary below.</span>
        </div>
      )}
      {status === 'lookupoff' && (
        <div className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)]/60 px-3 py-2 text-[12px] text-[var(--fg-muted)]">
          <Info className="mt-0.5 size-3.5 shrink-0 text-[var(--fg-subtle)]" />
          <span>Address search isn't set up on this server yet. Drop a pin on your field in the map, or draw or import your boundary below.</span>
        </div>
      )}
      {status === 'error' && (
        <div role="alert" className="flex items-start gap-2 rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--surface-sunken)]/60 px-3 py-2 text-[12px] text-[var(--fg-muted)]">
          <Info className="mt-0.5 size-3.5 shrink-0 text-[var(--fg-subtle)]" />
          <span>Finding your farm didn't work this time. Try again, or draw or import your boundary below.</span>
        </div>
      )}

      {/* AI auto-trace — SAM2 field segmentation at the located point (gateway
          /api/vision/segment, tier T3). Drops the traced polygon into the editor
          to fine-tune. Degrades to "coming soon" until the endpoint deploys. */}
      <AutoTrace point={lastPoint} onParcel={onParcel} onFocus={setFocus} />
    </div>
  );
}

type TraceState = 'idle' | 'tracing' | 'unavailable' | 'empty' | 'error';

/** AI field auto-trace. Runs SAM2/YOLO segmentation at the located point and
 *  drops the pin-containing field polygon into the boundary editor (T3 — the user
 *  confirms/nudges it). Enabled once a point is known (pin or resolved address).
 *  If the gateway vision endpoint isn't deployed yet (404) it reports an honest
 *  "coming soon" and the manual path below still carries onboarding. */
function AutoTrace({
  point, onParcel, onFocus,
}: {
  point: { lat: number; lon: number } | null;
  onParcel: (b: Polygonal) => void;
  onFocus: (f: { lng: number; lat: number; zoom: number }) => void;
}) {
  const [state, setState] = React.useState<TraceState>('idle');

  const run = React.useCallback(async () => {
    if (!point) return;
    setState('tracing');
    try {
      const res = await segmentFieldAtPoint(point.lat, point.lon);
      if (!res.available) { setState('unavailable'); return; }
      const field = pickFieldForPin(res.objects, point.lon, point.lat);
      if (!field) { setState('empty'); return; }
      onParcel(field.polygon);
      onFocus({ lng: point.lon, lat: point.lat, zoom: 15 });
      setState('idle');
    } catch {
      setState('error');
    }
  }, [point, onParcel, onFocus]);

  const busy = state === 'tracing';
  return (
    <div className="space-y-1.5">
      <button
        type="button"
        onClick={() => void run()}
        disabled={!point || busy}
        title={point
          ? "Trace this field's outline from satellite imagery, then adjust it below."
          : 'Drop a pin or find an address first, then trace the field.'}
        className="flex w-full items-center justify-center gap-1.5 rounded-[var(--radius-md)] border border-[color-mix(in_oklch,var(--accent)_40%,transparent)] bg-[color-mix(in_oklch,var(--accent)_10%,transparent)] px-3 py-2 text-[12px] font-medium text-[var(--fg)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin text-[var(--accent)]" /> : <Wand2 className="size-3.5 text-[var(--accent)]" />}
        {busy ? 'Tracing your field…' : 'Trace the field outline'}
      </button>
      {state === 'unavailable' && (
        <div className="flex items-start gap-2 px-1 text-[11px] text-[var(--fg-subtle)]">
          <Info className="mt-0.5 size-3 shrink-0" />
          <span>Automatic tracing isn't working right now. Draw or import your boundary below.</span>
        </div>
      )}
      {state === 'empty' && (
        <div className="flex items-start gap-2 px-1 text-[11px] text-[var(--fg-subtle)]">
          <Info className="mt-0.5 size-3 shrink-0" />
          <span>No clear field detected here. Drop the pin inside the field, or draw the boundary below.</span>
        </div>
      )}
      {state === 'error' && (
        <div role="alert" className="flex items-start gap-2 px-1 text-[11px] text-[var(--fg-subtle)]">
          <Info className="mt-0.5 size-3 shrink-0" />
          <span>Tracing the field didn't work this time. Try again, or draw or import your boundary below.</span>
        </div>
      )}
    </div>
  );
}

// -----------------------------------------------------------------------------
// PinMap — a satellite canvas where a click drops a pin and reports lat/lon.
// Degrades to a static note when WebGL is unavailable (same posture as
// GeometryPreview), so onboarding never hard-crashes on a headless/VM browser.
// -----------------------------------------------------------------------------

function PinMap({ onPick, busy, focus }: { onPick: (lat: number, lon: number) => void; busy: boolean; focus: { lng: number; lat: number; zoom: number } | null }) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const mapRef = React.useRef<maplibregl.Map | null>(null);
  const markerRef = React.useRef<maplibregl.Marker | null>(null);
  const onPickRef = React.useRef(onPick);
  onPickRef.current = onPick;
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;
    let map: maplibregl.Map;
    try {
      // Open on the whole planet — a slow-spinning satellite globe floating in space.
      map = new maplibregl.Map({
        container: el, style: SATELLITE_STYLE, center: [-30, 12], zoom: 0.15,
        attributionControl: {}, maxPitch: 0, renderWorldCopies: false,
      });
    } catch (e) {
      console.warn('[FindMyFarm] map init failed; hiding pin drop', e);
      setFailed(true);
      return;
    }
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'top-right');
    mapRef.current = map;
    map.on('error', (ev) => { console.warn('[FindMyFarm] map error', ev?.error ?? ev); });
    // Belt-and-suspenders: ensure globe even if the style projection is dropped.
    map.on('style.load', () => { try { map.setProjection({ type: 'globe' }); } catch { /* pre-v5 core has no globe */ } });
    // A brief, bounded intro spin so the planet feels alive — then it settles.
    // (Perpetual spin churns the globe's GPU readback path and spams warnings.)
    let spin = true;
    const SPIN_MS = 7000;
    const startedAt = (typeof performance !== 'undefined' ? performance.now() : 0);
    const stopSpin = () => { spin = false; };
    map.on('mousedown', stopSpin); map.on('touchstart', stopSpin); map.on('wheel', stopSpin);
    const tick = () => {
      if (!mapRef.current) return;
      const elapsed = (typeof performance !== 'undefined' ? performance.now() : 0) - startedAt;
      if (spin && elapsed < SPIN_MS) {
        if (!map.isMoving()) { const c = map.getCenter(); map.easeTo({ center: [c.lng + 0.6, c.lat], duration: 400, easing: (t) => t }); }
        rafId = requestAnimationFrame(tick);
      }
    };
    let rafId = requestAnimationFrame(tick);
    map.on('click', (e) => {
      spin = false;
      const { lat, lng } = e.lngLat;
      if (!markerRef.current) {
        markerRef.current = new maplibregl.Marker({ color: '#4C7EFF' }).setLngLat([lng, lat]).addTo(map);
      } else {
        markerRef.current.setLngLat([lng, lat]);
      }
      onPickRef.current(lat, lng);
    });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(() => map.resize()) : null;
    ro?.observe(el);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      try { map.remove(); } catch { /* ignore */ }
      mapRef.current = null;
      markerRef.current = null;
    };
  }, []);

  // Fly the globe to a located farm and drop/settle the pin there.
  React.useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    if (!markerRef.current) markerRef.current = new maplibregl.Marker({ color: '#4C7EFF' }).setLngLat([focus.lng, focus.lat]).addTo(map);
    else markerRef.current.setLngLat([focus.lng, focus.lat]);
    map.flyTo({ center: [focus.lng, focus.lat], zoom: focus.zoom, duration: 2600, essential: true });
  }, [focus]);

  if (failed) {
    return (
      <div className="flex items-center justify-center gap-2 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-sunken)] px-4 py-6 text-center text-[12px] text-[var(--fg-muted)]">
        <MapPin className="size-4 text-[var(--fg-subtle)]" />
        Pin-drop map unavailable in this browser — use the address search above or import below.
      </div>
    );
  }

  return (
    <div className="relative">
      <div
        ref={containerRef}
        className="relative h-[440px] w-full overflow-hidden rounded-[var(--radius-lg)] border border-[var(--border)] bg-[#05060a]"
        aria-label="Drop a pin to find your farm"
      />
      <div className="pointer-events-none absolute left-2.5 top-2.5 inline-flex items-center gap-1.5 rounded-[var(--radius-full)] bg-[color-mix(in_oklch,var(--bg)_70%,transparent)] px-2.5 py-1 text-[11px] font-medium text-[var(--fg)] backdrop-blur-sm">
        <MapPin className="size-3 text-[var(--accent)]" />
        {busy ? 'Locating…' : 'Click the map to drop a pin on your farm'}
      </div>
    </div>
  );
}
