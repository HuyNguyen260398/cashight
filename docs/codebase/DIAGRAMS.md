# Architecture Diagrams

Mermaid diagrams of production as of 2026-12-25. GitHub renders them; edit the text to change them. The README uses pictures of the same stack from [`docs/diagrams/production/`](../diagrams/production/) and [`docs/diagrams/gitops/`](../diagrams/gitops/). The other files in [`docs/diagrams/`](../diagrams/) show v1, which was retired on 2026-12-19.

## 1. System architecture

```mermaid
flowchart TB
    browser["Browser<br/>Next.js static export"]

    subgraph google["Google Cloud, asia-southeast1"]
        lb["Global load balancer<br/>api.cashight.nghuy.link"]
        api["cashight-api x2<br/>GKE Autopilot"]
        bq[("BigQuery<br/>billing export")]
    end

    subgraph aws["AWS, ap-southeast-1"]
        cf["CloudFront + S3<br/>cashight.nghuy.link"]
        cognito["Cognito<br/>+ Google sign-in"]
        guard["auth-guard<br/>Lambda"]
        uploads[("S3 uploads")]
        sqs[["SQS parse queues<br/>+ DLQs"]]
        workers["parser-worker<br/>invoice-parser-worker<br/>Lambda"]
        ddb[("DynamoDB<br/>metadata, jobs, cache")]
        statements[("S3 statements")]
        ssm["SSM<br/>PDF password"]
        ce["Cost Explorer"]
    end

    browser --> cf
    browser --> cognito
    cognito --> guard
    guard --> ddb
    browser --> lb
    lb --> api
    api --> ddb
    api --> statements
    api --> ce
    api --> bq
    browser -. "presigned PUT" .-> uploads
    uploads --> sqs
    sqs --> workers
    workers --> ssm
    workers --> statements
    workers --> ddb
```

## 2. Upload and parse

```mermaid
sequenceDiagram
    participant B as Browser
    participant A as API
    participant U as S3 uploads
    participant Q as SQS
    participant W as parser-worker
    participant D as DynamoDB
    participant S as S3 statements

    B->>B: SHA-256 of the PDF
    B->>A: POST /uploads
    A->>D: job PENDING_UPLOAD
    A-->>B: job id + presigned URL (5 min)
    B->>U: PUT PDF
    U->>Q: object created
    Q->>W: message
    W->>D: claim job, PROCESSING
    W->>U: read PDF
    W->>W: check bytes, try passwords, detect bank,<br/>parse, mask card number, validate
    alt PDF cannot be parsed
        W->>D: FAILED + error code
    else month already stored
        W->>D: CONFLICT
    else saved
        W->>S: statement JSON
        W->>D: metadata, SUCCEEDED
    end
    W->>U: delete PDF
    loop until finished
        B->>A: GET /uploads/{jobId}
        A->>D: read job
        A-->>B: state
    end
```

If an infrastructure error interrupts the worker, SQS redelivers the message and the same claim resumes the job.

## 3. Reading data

```mermaid
flowchart LR
    browser["Browser<br/>period + bank in URL"] --> api["API<br/>token, scope and<br/>allowlist check"]
    api -->|"/dashboard"| meta[("DynamoDB<br/>year's metadata")]
    meta --> files[("S3 statements")]
    files --> agg["aggregate()"]
    agg -->|"AggregatedView"| browser
    api -->|"/aws/cost-explorer<br/>/gcp/cost-explorer"| cache{"Cached in<br/>DynamoDB?"}
    cache -->|yes| browser
    cache -->|no| source["Cost Explorer<br/>or BigQuery"]
    source --> browser
```

AI summaries are off in production. Where enabled, the browser posts its `AggregatedView` to `/summaries`, and `buildSummaryPayload()` strips it to anonymous totals before Gemini sees it.

## 4. Authentication flow (sequence)

```mermaid
sequenceDiagram
    actor U as User (browser)
    participant SPA as SPA (AuthProvider)
    participant Cognito as Amazon Cognito (Hosted UI)
    participant Google as Google OAuth
    participant Guard as auth-guard Lambda
    participant DDB as DynamoDB

    U->>SPA: Click "Sign in with Cognito" or "Sign in with Google"

    alt Cognito native
        SPA->>Cognito: Authorization request + PKCE challenge
        Cognito->>U: Hosted UI login form
        U->>Cognito: Credentials
    else Google federation
        SPA->>Cognito: Authorization request + identity_provider=Google
        Cognito->>Google: OAuth redirect
        Google->>U: Google consent screen
        U->>Google: Approve
        Google-->>Cognito: Google tokens
    end

    Cognito->>Guard: PreSignUp_ExternalProvider (first sign-up)
    Guard->>Guard: Enforce ALLOWED_EMAIL
    alt Email not allowed
        Guard-->>Cognito: AccessDenied
        Cognito-->>U: Sign-in error
    end

    Cognito->>Guard: PreTokenGeneration (every token issuance)
    Guard->>DDB: Upsert AUTHZ#{sub}/PROFILE (active=true)
    Guard-->>Cognito: Allow

    Cognito-->>SPA: Authorization code
    SPA->>Cognito: Token exchange (code + PKCE verifier)
    Cognito-->>SPA: Access token (1 h) + ID token + refresh token (7 d)
    SPA->>SPA: Store in sessionStorage
    SPA->>SPA: Attach Bearer token to API requests
    SPA->>U: Redirect to dashboard
```

## 5. Authentication workflow (decision flowchart)

Same mechanism as §4, shown as branching logic rather than time order — useful for
tracing "what happens if X fails" (bad credentials, disallowed email, expired
session, 401 from the API).

```mermaid
flowchart TD
    start([User visits app]) --> hasSession{Session in\nsessionStorage?}
    hasSession -->|valid| dashboard[Render dashboard]
    hasSession -->|expired| silentRenew["AuthProvider: signinSilent()\nvia refresh token"]
    hasSession -->|none| signin[/signin page/]

    silentRenew --> renewOk{Renewal\nsucceeded?}
    renewOk -->|yes| dashboard
    renewOk -->|no| clearSession[removeUser] --> signin

    signin --> choice{Provider button\nclicked}
    choice -->|"Sign in with Cognito"| cognitoNative["signinRedirect()"]
    choice -->|"Sign in with Google"| googleFed["signinRedirect()\nextraQueryParams: identity_provider=Google"]

    cognitoNative --> hostedUI[Cognito Hosted UI\nlogin form]
    hostedUI --> credsOk{Valid\ncredentials?}
    credsOk -->|no| hostedUI
    credsOk -->|yes| preSignUp

    googleFed --> googleConsent[Redirect to Google\nconsent screen]
    googleConsent --> googleApprove{User\napproves?}
    googleApprove -->|no| signinError["/signin/?error=..."]
    googleApprove -->|yes| idpresponse[Google → Cognito\nPOST /oauth2/idpresponse]
    idpresponse --> preSignUp

    preSignUp{First federated\nsign-up?}
    preSignUp -->|yes| guardSignUp["auth-guard:\nPreSignUp_ExternalProvider"]
    preSignUp -->|no, existing user| tokenGen
    guardSignUp --> emailOk1{"email verified AND\nmatches ALLOWED_EMAIL?"}
    emailOk1 -->|no| deny1[throw AccessDenied] --> signinError
    emailOk1 -->|yes| tokenGen[Cognito begins\ntoken issuance]

    tokenGen --> guardToken["auth-guard:\nPreTokenGeneration"]
    guardToken --> emailOk2{"email verified AND\nmatches ALLOWED_EMAIL?"}
    emailOk2 -->|no| deny2[throw AccessDenied] --> signinError
    emailOk2 -->|yes| upsertAuthz["Upsert DynamoDB\nAUTHZ#{sub}/PROFILE (active=true)"]
    upsertAuthz --> issueCode[Redirect to app\nwith authorization code]

    issueCode --> callback["/auth/callback/\nsigninRedirectCallback()"]
    callback --> exchange{PKCE code\nexchange OK?}
    exchange -->|no| signinError
    exchange -->|yes| storeTokens[Store id/access/refresh tokens\nin sessionStorage] --> dashboard

    dashboard --> apiCall[apiFetch → api.cashight.nghuy.link\nAuthorization: Bearer access_token]
    apiCall --> gwAuth{API token check:\nvalid JWT\n+ required scope?}
    gwAuth -->|no — 401/403| on401[apiFetch: removeUser\n+ location.href = /signin/]
    gwAuth -->|yes| lambda[Run the handler\nwith verified claims]
    on401 --> signin

    signOut([User clicks Sign out]) --> signoutRedirect["signoutRedirect()\nCognito /logout endpoint"] --> signin

    classDef guard fill:#fff3e0,stroke:#e65100,color:#5d2600;
    classDef deny fill:#ffe6e6,stroke:#c0392b,color:#6b1a10;
    class guardSignUp,guardToken guard;
    class deny1,deny2,signinError deny;
```

## 6. Release

```mermaid
flowchart LR
    pr(["Pull request"]) --> ci["CI<br/>tests, image, Playwright"]
    ci --> merge(["Merge to main"])
    merge -->|"app or release files changed"| image["Build API image"]
    merge -->|"docs or other files"| none(["No release"])
    image --> workers["Update workers"]
    workers --> commit["Commit manifests<br/>to branch deploy"]
    commit --> argocd["Argo CD syncs<br/>the cluster"]
    argocd --> verify["Wait for health,<br/>smoke tests"]
    verify -->|fail| rollback["Revert commit,<br/>move Lambdas back"]
    rollback --> argocd
    verify -->|pass| web["Build and publish<br/>web app, smoke tests"]
```
