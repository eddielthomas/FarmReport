// =============================================================================
// DashboardShell — top-level layout for the ops map dashboard.
// -----------------------------------------------------------------------------
// Grid: 36px topnav · main viewport · 180px bottom (collapsible) · 20px status
// Sidebars are 215px / 235px on desktop, slide-out drawers below Tailwind's lg
// (1024px), where the grid drops to one column and the bottom row is hidden.
// =============================================================================

import { useEffect, useState } from 'react';
import { Menu, ChevronDown, Bell, Settings, User, Radio, Wifi } from 'lucide-react';
import { CoachmarkTour } from '@crm/components/ui/coachmark';
import type { CoachmarkStep } from '@crm/components/ui/coachmark';
import { MapViewport } from './panels/MapViewport';
import { LeftPanel }   from './panels/LeftPanel';
import { RightPanel }  from './panels/RightPanel';
import { BottomPanel } from './panels/BottomPanel';
import { StatusBar }   from './panels/StatusBar';
import { TopNav }      from './panels/TopNav';
import { useDashboardStore } from './store';

const DASHBOARD_TOUR_STEPS: CoachmarkStep[] = [
  { target: 'dash.topnav',  title: 'Mission control top bar',   body: 'Tenant, surface, alerts, user — every cross-surface jump lives here.', accent: 'var(--signal-cyan)' },
  { target: 'dash.left',    title: 'Mission + layers',          body: 'Toggle data layers (SAR, leaks, customer GIS overlays) and switch missions. On mobile, swipe in from the left edge.', accent: 'var(--signal-blue)' },
  { target: 'dash.map',     title: 'Live operational map',      body: 'Pan, zoom, click detections. Customer-uploaded pipes / electrical / blueprints render here.', accent: 'var(--signal-green)' },
  { target: 'dash.right',   title: 'Detection feed + intel',    body: 'Real-time alerts, asset metadata, AI summaries. Click any item to fly the camera there.', accent: 'var(--signal-amber)' },
  { target: 'dash.bottom',  title: 'Time + telemetry',          body: 'Scrub the timeline, watch weather, system intelligence. Collapse with the chevron when you need space.', accent: 'var(--signal-magenta)' },
];

export function DashboardShell() {
  const leftOpen   = useDashboardStore((s) => s.leftDrawerOpen);
  const rightOpen  = useDashboardStore((s) => s.rightDrawerOpen);
  const bottomCol  = useDashboardStore((s) => s.bottomCollapsed);
  const setLeft    = useDashboardStore((s) => s.setLeftDrawerOpen);
  const setRight   = useDashboardStore((s) => s.setRightDrawerOpen);

  // Auto-close drawers when crossing back to desktop width.
  useEffect(() => {
    function onResize() {
      if (window.innerWidth >= 1024) { setLeft(false); setRight(false); }
    }
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [setLeft, setRight]);

  return (
    <div
      // Grid sizes live in the <style> below, not inline, so its media queries can change them.
      className={`dashboard-app${bottomCol ? ' bottom-collapsed' : ''} grid w-screen h-screen overflow-hidden bg-[var(--rwr-bg)] text-[var(--rwr-t1)]`}
    >
      <TopNav />
      <LeftPanel  open={leftOpen}  onClose={() => setLeft(false)} />
      <MapViewport />
      <RightPanel open={rightOpen} onClose={() => setRight(false)} />
      <BottomPanel />
      <StatusBar />

      {(leftOpen || rightOpen) && (
        <div
          className="fixed inset-x-0 z-[150] bg-black/55 backdrop-blur-sm lg:hidden"
          style={{ top: 36, bottom: 20 }}
          onClick={() => { setLeft(false); setRight(false); }}
        />
      )}

      <CoachmarkTour tourId="dashboard.v1" steps={DASHBOARD_TOUR_STEPS} />

      {/* Grid sizes. Below lg (1024px, where LeftPanel / RightPanel become fixed drawers
          and BottomPanel hides) the grid is one column and the bottom row is empty, so
          the map gets the whole width. The status bar keeps row 4. */}
      <style>{`
        .dashboard-app { grid-template-columns: 215px 1fr 235px; grid-template-rows: 36px 1fr 180px 20px; }
        .dashboard-app.bottom-collapsed { grid-template-rows: 36px 1fr 26px 20px; }
        @media (max-width: 1400px) { .dashboard-app { grid-template-columns: 190px 1fr 215px; } }
        @media (max-width: 1180px) { .dashboard-app { grid-template-columns: 170px 1fr 195px; } }
        @media (max-width: 1023.98px) {
          .dashboard-app, .dashboard-app.bottom-collapsed { grid-template-columns: 1fr; grid-template-rows: 36px 1fr 0 20px; }
        }
      `}</style>
    </div>
  );
}
