'use client';

import { useEffect, useState, type ReactNode } from 'react';
import Button from '@cloudscape-design/components/button';
import ContentLayout from '@cloudscape-design/components/content-layout';
import ExpandableSection from '@cloudscape-design/components/expandable-section';
import Header from '@cloudscape-design/components/header';
import SpaceBetween from '@cloudscape-design/components/space-between';
import { colorBackgroundLayoutMain, shadowContainerActive } from '@cloudscape-design/design-tokens';
import { useIsPhone } from '@/frontend/lib/device';
import styles from './cost-explorer-layout.module.css';

const PARAMETERS_PANEL_ID = 'cost-report-parameters';
export const COST_REPORT_ID = 'cost-report';

/**
 * The width at which the parameters panel is a real sidebar column. Below it
 * the panel would otherwise land beneath the charts, far past the fold, so it
 * becomes a right-hand slide-over instead — the same drawer pattern the
 * console uses for side panels, on the right-hand edge.
 */
const SIDEBAR_QUERY = '(min-width: 1280px)';

/**
 * True where the panel is a sidebar column rather than a drawer.
 *
 * Guarded rather than called directly: matchMedia is absent in jsdom and in
 * older browsers, and an unguarded call there takes the whole dashboard down
 * with a TypeError. Falling back to the sidebar is the safe answer — it
 * renders inline, needs no scrim, and matches the pre-drawer behaviour.
 */
function isSidebarLayout(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  return window.matchMedia(SIDEBAR_QUERY).matches;
}

export function useRefreshCooldown(until: string | null): boolean {
  const [now, setNow] = useState(() => Date.now());
  const timestamp = until ? Date.parse(until) : Number.NaN;
  const active = Number.isFinite(timestamp) && timestamp > now;

  useEffect(() => {
    if (!active) return;
    const delay = Math.min(timestamp - Date.now() + 25, 2_147_483_647);
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(25, delay));
    return () => window.clearTimeout(timer);
  }, [active, timestamp]);

  return active;
}

interface CostReportProps {
  title: string;
  description: string;
  actions?: ReactNode;
  notices?: ReactNode;
  parameters: ReactNode;
  report: ReactNode;
}

export function CostReportLayout({
  title, description, actions, notices, parameters, report,
}: CostReportProps) {
  const phone = useIsPhone();
  /**
   * Open by default only where it is a sidebar. As a drawer it overlays the
   * report, so opening it unasked would bury the numbers the page exists for.
   *
   * Reading layout in an initialiser is safe here: this component mounts only
   * after the capabilities gate resolves, which is always client-side, so it
   * never renders during prerender or hydration.
   */
  const [parametersVisible, setParametersVisible] = useState(isSidebarLayout);

  // Escape closes the drawer, matching the navigation drawer's behaviour. It
  // must not collapse the sidebar at xl, where nothing is overlaid.
  useEffect(() => {
    if (!parametersVisible) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || isSidebarLayout()) return;
      setParametersVisible(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [parametersVisible]);

  const panelStyle = parametersVisible
    ? { background: colorBackgroundLayoutMain, boxShadow: shadowContainerActive }
    : { background: colorBackgroundLayoutMain };

  const headerActions = (
    <SpaceBetween direction="horizontal" size="xs" alignItems="start">
      {actions}
      {phone ? null : <Button
        iconName={parametersVisible ? 'angle-right-double' : 'angle-left-double'}
        ariaExpanded={parametersVisible}
        ariaControls={PARAMETERS_PANEL_ID}
        onClick={() => setParametersVisible((visible) => !visible)}
      >
        {parametersVisible ? 'Hide report parameters' : 'Show report parameters'}
      </Button>}
    </SpaceBetween>
  );

  return (
    <div>
      <ContentLayout header={<Header variant="h1" description={description} actions={headerActions}>{title}</Header>}>
        <SpaceBetween size="l">
          {notices}
          {phone ? (
            <SpaceBetween size="l">
              <ExpandableSection variant="container" headerText="Report parameters" defaultExpanded={false}>
                {parameters}
              </ExpandableSection>
              <div id={COST_REPORT_ID} className={styles.report}>{report}</div>
            </SpaceBetween>
          ) : (
            <div className={parametersVisible ? styles.withSidebar : styles.layout}>
              <div id={COST_REPORT_ID} className={styles.report}>{report}</div>

              {/* Tap-outside scrim for the drawer; hidden at the sidebar width. */}
              {parametersVisible ? (
                <button
                  type="button"
                  aria-hidden
                  tabIndex={-1}
                  className={styles.scrim}
                  onClick={() => setParametersVisible(false)}
                />
              ) : null}

              {/* One element, two layouts: a right-hand slide-over below 1280px, a
                  sidebar column above. Never unmounted — collapsing must not discard
                  an unapplied draft — and `inert` keeps the closed copy out of the
                  tab order and the accessibility tree. */}
              <aside
                id={PARAMETERS_PANEL_ID}
                inert={!parametersVisible}
                className={`${styles.panel} ${parametersVisible ? styles.panelOpen : styles.panelClosed}`}
                style={panelStyle}
              >
                <div className={styles.panelClose}>
                  <Button
                    variant="icon"
                    iconName="close"
                    ariaLabel="Close parameters drawer"
                    onClick={() => setParametersVisible(false)}
                  />
                </div>
                {parameters}
              </aside>
            </div>
          )}
        </SpaceBetween>
      </ContentLayout>
    </div>
  );
}
