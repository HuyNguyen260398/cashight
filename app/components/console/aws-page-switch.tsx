'use client';

import { usePathname, useRouter } from 'next/navigation';
import SegmentedControl from '@cloudscape-design/components/segmented-control';

import { useIsPhone } from '@/frontend/lib/device';
import { isAwsBillingInvoiceEnabled, isAwsCostExplorerEnabled } from '@/frontend/config/features';

/** Phone-only switch between the AWS pages, which the side navigation no longer offers. */
export function AwsPageSwitch() {
  const isPhone = useIsPhone();
  const router = useRouter();
  const pathname = usePathname();
  const options = [
    ...(isAwsCostExplorerEnabled() ? [{ id: '/aws/cost-explorer/', text: 'Cost Explorer' }] : []),
    ...(isAwsBillingInvoiceEnabled() ? [{ id: '/aws/billing-invoice/', text: 'Billing Invoice' }] : []),
  ];
  if (!isPhone || options.length < 2) return null;
  const selectedId = pathname.startsWith('/aws/billing-invoice') ? '/aws/billing-invoice/' : '/aws/cost-explorer/';
  return (
    <SegmentedControl
      label="AWS page"
      selectedId={selectedId}
      options={options}
      onChange={({ detail }) => router.push(detail.selectedId)}
    />
  );
}
