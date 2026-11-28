'use client';

import { useEffect, useState } from 'react';
import Alert from '@cloudscape-design/components/alert';
import { isInstalledPhoneApp, isIosSafari } from '@/frontend/lib/device';

// Must be set to false if iOS standalone sign-in is broken (spec §4, decision A).
export const IOS_INSTALL_HINT_ENABLED = true;

const DISMISSED_KEY = 'cashight.iosInstallHint.dismissed';

function wasDismissed(): boolean {
  try {
    return window.localStorage.getItem(DISMISSED_KEY) !== null;
  } catch {
    return false;
  }
}

/** Tells iPhone/iPad Safari users how to install Cashight. Shown until dismissed. */
export function IosInstallHint({ enabled }: { enabled: boolean }) {
  // Decided after mount so the static prerender and first client render agree.
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser-only checks cannot run during prerender
    setVisible(enabled && isIosSafari() && !isInstalledPhoneApp() && !wasDismissed());
  }, [enabled]);

  if (!visible) return null;

  return (
    <Alert
      dismissible
      dismissAriaLabel="Dismiss"
      onDismiss={() => {
        try {
          window.localStorage.setItem(DISMISSED_KEY, '1');
        } catch {
          // Storage unavailable: hide for this visit only.
        }
        setVisible(false);
      }}
    >
      Install Cashight: tap Share, then Add to Home Screen
    </Alert>
  );
}
