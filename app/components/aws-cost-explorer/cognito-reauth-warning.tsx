'use client';

import { CognitoReauthWarning as ReauthWarning } from '../cost-explorer/cognito-reauth-warning';

export const COST_EXPLORER_RETURN_TO = '/aws/cost-explorer/' as const;

export function CognitoReauthWarning() {
  return (
    <ReauthWarning
      heading="Continue with Cognito to view AWS costs"
      body="Your current Google-federated session can still use Cashight, but AWS billing data requires a native Cognito session. Cashight never asks for AWS credentials in the browser."
      returnTo={COST_EXPLORER_RETURN_TO}
    />
  );
}
