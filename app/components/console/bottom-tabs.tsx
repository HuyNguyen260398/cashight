'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import {
  colorBackgroundContainerContent,
  colorBorderDividerDefault,
  colorTextBodySecondary,
  colorTextLinkDefault,
} from '@cloudscape-design/design-tokens';
import { DEFAULT_BANK } from '@cashight/domain/banks';
import Icon, { type IconProps } from '@cloudscape-design/components/icon';

import { isAwsBillingInvoiceEnabled, isAwsCostExplorerEnabled, isGcpCostExplorerEnabled } from '@/frontend/config/features';
import { useLocationHash } from '@/frontend/hooks/use-location-hash';
import { legacyStatementHref } from '@/frontend/lib/dashboard-routes';
import { GCP_COST_HREF } from './nav-model';
import { shouldHandleClientSide, type FollowLike } from './follow';

export interface BottomTab {
  id: 'banks' | 'statements' | 'upload' | 'aws' | 'gcp';
  text: string;
  href: string;
  iconName: IconProps.Name;
}

export function tabsFor(flags: { costExplorer: boolean; billingInvoice: boolean; gcpCostExplorer?: boolean }): BottomTab[] {
  const tabs: BottomTab[] = [
    { id: 'banks', text: 'Banks', href: '/', iconName: 'view-full' },
    { id: 'statements', text: 'Statements', href: '/statements/', iconName: 'file' },
    { id: 'upload', text: 'Upload', href: '/upload/', iconName: 'upload' },
  ];
  if (flags.costExplorer || flags.billingInvoice) {
    tabs.push({
      id: 'aws',
      text: 'AWS',
      href: flags.costExplorer ? '/aws/cost-explorer/' : '/aws/billing-invoice/',
      iconName: 'multiscreen',
    });
  }
  if (flags.gcpCostExplorer) {
    tabs.push({ id: 'gcp', text: 'GCP', href: GCP_COST_HREF, iconName: 'globe' });
  }
  return tabs;
}

/**
 * Statements and Upload are sections of the bank dashboard at `/`, so on `/`
 * the hash decides which tab is lit.
 */
export function activeTabFor(pathname: string, hash = ''): BottomTab['id'] | undefined {
  if (pathname === '/') {
    if (hash === '#statement-history') return 'statements';
    if (hash === '#statement-upload') return 'upload';
    return 'banks';
  }
  if (pathname.startsWith('/statements')) return 'statements';
  if (pathname.startsWith('/upload')) return 'upload';
  if (pathname.startsWith('/gcp/')) return 'gcp';
  if (pathname.startsWith('/aws/')) return 'aws';
  return undefined;
}

export function BottomTabs({ onFollow }: { onFollow: (event: CustomEvent<FollowLike['detail']>) => void }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const bank = searchParams.get('bank');
  const [hash, reportHash] = useLocationHash();
  const active = activeTabFor(pathname, hash);
  // Banks, Statements and Upload all open the current bank's dashboard, so a
  // tap never switches bank.
  const bankSearch = () => new URLSearchParams({ bank: bank ?? DEFAULT_BANK });
  const tabs = tabsFor({
    costExplorer: isAwsCostExplorerEnabled(),
    billingInvoice: isAwsBillingInvoiceEnabled(),
    gcpCostExplorer: isGcpCostExplorerEnabled(),
  }).map(
    (tab) => {
      if (tab.id === 'banks') return { ...tab, href: `/?bank=${encodeURIComponent(bank ?? DEFAULT_BANK)}` };
      if (tab.id === 'statements') return { ...tab, href: legacyStatementHref(bankSearch(), 'statement-history') };
      if (tab.id === 'upload') return { ...tab, href: legacyStatementHref(bankSearch(), 'statement-upload') };
      return tab;
    },
  );

  return (
    <nav aria-label="Primary" className="bottom-tabs"
      style={{ background: colorBackgroundContainerContent, borderBlockStart: `1px solid ${colorBorderDividerDefault}` }}
    >
      {tabs.map((tab) => (
        <a
          key={tab.id}
          href={tab.href}
          className="bottom-tabs__tab"
          aria-current={tab.id === active ? 'page' : undefined}
          style={{ color: tab.id === active ? colorTextLinkDefault : colorTextBodySecondary }}
          onClick={(event) => {
            const detail = { href: tab.href };
            const { ctrlKey, metaKey, shiftKey, altKey, button } = event;
            if (!shouldHandleClientSide({ detail, ctrlKey, metaKey, shiftKey, altKey, button })) return;
            // The shell's follow() preventDefaults and pushes; hand it the real click.
            onFollow(Object.assign(event, { detail }) as unknown as CustomEvent<FollowLike['detail']>);
            // A push that only changes the hash fires no event; report it.
            const hashAt = tab.href.indexOf('#');
            reportHash(hashAt === -1 ? '' : tab.href.slice(hashAt));
          }}
        >
          <Icon name={tab.iconName} />
          <span>{tab.text}</span>
        </a>
      ))}
    </nav>
  );
}
