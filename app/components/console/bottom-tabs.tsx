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

import { isAwsBillingInvoiceEnabled, isAwsCostExplorerEnabled } from '@/frontend/config/features';
import { shouldHandleClientSide, type FollowLike } from './follow';

export interface BottomTab {
  id: 'banks' | 'statements' | 'upload' | 'aws';
  text: string;
  href: string;
  iconName: IconProps.Name;
}

export function tabsFor(flags: { costExplorer: boolean; billingInvoice: boolean }): BottomTab[] {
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
  return tabs;
}

export function activeTabFor(pathname: string): BottomTab['id'] | undefined {
  if (pathname === '/') return 'banks';
  if (pathname.startsWith('/statements')) return 'statements';
  if (pathname.startsWith('/upload')) return 'upload';
  if (pathname.startsWith('/aws/')) return 'aws';
  return undefined;
}

export function BottomTabs({ onFollow }: { onFollow: (event: CustomEvent<FollowLike['detail']>) => void }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const bank = searchParams.get('bank');
  const active = activeTabFor(pathname);
  const tabs = tabsFor({ costExplorer: isAwsCostExplorerEnabled(), billingInvoice: isAwsBillingInvoiceEnabled() }).map(
    (tab) => (tab.id === 'banks' ? { ...tab, href: `/?bank=${encodeURIComponent(bank ?? DEFAULT_BANK)}` } : tab),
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
          }}
        >
          <Icon name={tab.iconName} />
          <span>{tab.text}</span>
        </a>
      ))}
    </nav>
  );
}
