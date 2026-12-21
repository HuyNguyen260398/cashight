'use client';

import { useState } from 'react';
import Alert from '@cloudscape-design/components/alert';
import Button from '@cloudscape-design/components/button';
import { getOidcManager } from '@/frontend/auth/oidc';
import { AlertHeading } from '@/app/components/console/alert-heading';
import type { OidcReturnRoute } from '@/frontend/auth/return-to';

export function CognitoReauthWarning({
  heading, body, returnTo,
}: {
  heading: string;
  body: string;
  returnTo: OidcReturnRoute;
}) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const continueWithCognito = async () => {
    setLoading(true);
    setError(null);
    try {
      await getOidcManager().signinRedirect({
        state: { returnTo },
      });
    } catch (cause) {
      setLoading(false);
      setError(
        cause instanceof Error
          ? cause.message
          : 'Could not start Cognito sign-in. Please try again.',
      );
    }
  };

  return (
    <div role="alert">
      <Alert
        type="warning"
        header={<AlertHeading>{heading}</AlertHeading>}
        action={
          <Button loading={loading} onClick={() => void continueWithCognito()}>
            {loading ? 'Opening Cognito…' : 'Continue with Cognito'}
          </Button>
        }
      >
        {body}
        {error ? <div>{error}</div> : null}
      </Alert>
    </div>
  );
}
