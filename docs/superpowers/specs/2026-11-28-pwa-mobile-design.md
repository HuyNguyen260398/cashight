# Installable PWA and Mobile UX — Design

**Date:** 2026-11-28
**Status:** Draft for review

## Intent

The owner wants to install Cashight on their phones (an **iPhone and an Android**) and use it like an app: its own icon, full screen, no browser bar. They want to do everything they do in the browser today:
- upload statements (and AWS invoices);
- view the bank dashboards and statements;
- view the AWS Cost Explorer and Billing Invoice reports.

Mobile-only features (for example, sharing a PDF into Cashight, or push notifications) come in a later round. This work must leave room for them without rework.

Success means:
- Cashight installs from Safari (iPhone) and Chrome (Android).
- It opens straight into the app with no browser bar, and stays signed in for days.
- Every page is comfortable at phone width.

## Goals

1. **Installable on iOS and Android:**
   - a web app manifest;
   - icons, including Android adaptive ("maskable") icons and the iOS touch icon;
   - theme and background colours;
   - standalone display.
2. **Instant launch:** the app's own code and assets are served from a cache, so it opens even with a bad connection.
3. **Offline is honest:** with no connection the app shell opens and shows a clear "You're offline" state. **No financial data is cached on the device.**
4. **Stay signed in for 7 days in the installed app** (owner's choice B).
5. **Mobile navigation:** on phones, a bottom tab bar with four tabs: **Banks · Statements · Upload · AWS**.
6. **Mobile lists:** on phones, long tables render as a card list grouped by day where rows are dated.
7. **Every existing page is usable at phone width:**
   - sign-in and callback
   - bank dashboard
   - statements
   - upload
   - Cost Explorer
   - Billing Invoice
8. **Install guidance:** Android uses Chrome's own install prompt; iPhone shows a one-time "Add to Home Screen" hint in Safari.

## Non-goals

- Caching statements, dashboards, invoices or any API response on the device.
- Web Share Target ("Share to Cashight"), push notifications, background sync, passkeys or biometric unlock. These are the later round. Passkeys/app lock was option C of the session decision.
- Native wrappers (Capacitor, TWA) or app-store distribution.
- Changing the desktop or tablet layout.

## Anti-goals (would make this a failure even if it "works")

- A financial number shown from a stale cache as if it were current.
- An installed app that needs sign-in plus TOTP on most launches.
- A service worker that intercepts or caches API, S3, Cognito or Gemini traffic. Those must always go straight to the network.
- A deploy that leaves the installed app stuck on an old version with no way to update.
- Desktop regressions: the sidebar, tables and layout must stay exactly as they are at desktop widths.

## Constraints from the current system

- **Static export.** `next.config.ts` sets `output: 'export'`, `trailingSlash: true`. The site is plain files in S3 behind CloudFront. There is no Node server.
- **Deploy.** `scripts/deploy-frontend.mjs` sets cache headers by file class:
  - `/_next/static/*` → `max-age=31536000, immutable`;
  - every other file (HTML and root assets) → `max-age=60`.

  It never deletes old hashed chunks, which is good for clients running a cached older page. It invalidates `/`, `/index.html`, `/signin/*`, `/auth/*`, `/upload/*` and `/statements/*`.
- **CloudFront routing.** The `spa_router` function rewrites extensionless paths to `…/index.html`. Paths with an extension, such as `/sw.js` and `/manifest.webmanifest`, pass through unchanged.
- **CSP is enforced** (`terraform/edge.tf` `local.csp`):
  - `default-src 'self'` covers `manifest-src`;
  - `worker-src` falls back to `script-src 'self' 'unsafe-inline'`, so a same-origin `/sw.js` is allowed;
  - `img-src 'self' data: blob:` covers icons.

  The CSP Terraform tests must keep passing. No new origins are needed.
- **Auth.**
  - `frontend/auth/oidc.ts` builds an oidc-client-ts `UserManager` with `userStore: sessionStorage`. The default state store, which holds PKCE state across the redirect, is `localStorage`.
  - The Cognito `cashight-spa` client has a 7-day refresh token with rotation (10 s grace) and a 1-hour access token.
  - `AuthProvider` refreshes only on mount, when the stored user has expired.
  - Hosted UI is the classic v1 domain `cashight-cashight-2026.auth.ap-southeast-1.amazoncognito.com`. MFA (TOTP) is required for native users.
- **UI.**
  - Cloudscape everywhere (`ConsoleShell` = `AppLayout` + `TopNavigation` + `SideNavigation` + `Flashbar`).
  - Light and dark mode via a class on `<body>`.
  - Navigation comes from `app/components/console/nav-model.ts`: Cost Explorer, Billing Invoice, TPB, VIB.
  - Tables: `transactions-table.tsx`, `statements-table.tsx`, `aws-cost-explorer/cost-breakdown.tsx`, `aws-invoices/invoice-history.tsx` and `aws-invoices/invoice-services-table.tsx`.
- **Icons today:** `app/icon.svg`, `app/apple-icon.png` (180×180) and `app/favicon.ico`. There is no manifest, service worker or viewport/theme-color metadata.
- **Next 16 uses Turbopack.** Serwist's Next plugin needs webpack, which is one reason it was rejected (see Approaches).

## Approaches considered

| | Approach | Verdict |
|---|---|---|
| 1 | **Hand-written service worker plus Next's built-in `app/manifest.ts`.** The worker runtime-caches same-origin app files as they're used and never touches other origins. | **Chosen.** No dependency, about 100 readable lines, and it fits "fast shell, no data". It costs a connection on the very first launch and our own update handling. |
| 2 | Serwist as a separate post-build step that pre-caches the whole build | Rejected. It adds a dependency and a build step, doesn't run under the Turbopack dev server, and full pre-caching buys little when no data is cached. |
| 3 | Workbox CLI over `out/` | Rejected. It's the slower-moving predecessor of Serwist and offers no advantage here. |

**Mobile navigation:** the owner picked a **bottom tab bar** over Cloudscape's default slide-in drawer.
**Lists:** the owner picked **cards grouped by day** over a sideways-scrolling table.
**Session:** the owner picked **B, remember for 7 days in the installed app**, over A (sign in every launch) and C (remember plus a biometric lock, deferred).

## Design

### 1. Manifest and icons

- **`app/manifest.ts`** (Next metadata route, emitted as `/manifest.webmanifest` by the static export):
  - `name: "Cashight"`, `short_name: "Cashight"`, `id: "/"`, `start_url: "/"`, `scope: "/"`;
  - `display: "standalone"`, `orientation` omitted;
  - `theme_color` and `background_color` from the Cloudscape dark-mode layout background, so the splash and status bar match the near-black top bar;
  - `icons`:
    - 192 and 512 PNG with `purpose: "any"`;
    - 192 and 512 PNG with `purpose: "maskable"`, the artwork inside the central 80% safe zone.
- **Icons** are generated from `app/icon.svg` into `public/icons/`:
  - `icon-192.png`, `icon-512.png`, `maskable-192.png`, `maskable-512.png`;
  - the existing 180×180 `app/apple-icon.png` stays as the iOS touch icon.

  Commit the generated PNGs. A small script (`scripts/generate-pwa-icons.mjs`) regenerates them, but it is not part of the build.
- **`app/layout.tsx` metadata:**
  - `viewport` export with `viewportFit: "cover"` and `themeColor`, light and dark variants via `media`;
  - `appleWebApp: { capable: true, title: "Cashight", statusBarStyle: "black-translucent" }`;
  - `manifest` is picked up automatically from the route.
- **Safe areas:** with `viewportFit: "cover"`, the top bar and the bottom tab bar pad themselves with `env(safe-area-inset-top)` and `env(safe-area-inset-bottom)`, so nothing sits under the notch or the home indicator.

### 2. Service worker (`public/sw.js`)

- **Registration.** Registered from a small client component mounted in the root layout, only in production builds (`process.env.NODE_ENV === 'production'`), with scope `/`.
- **Requests it handles:** only same-origin `GET`s. Everything else is passed through untouched, with no `respondWith`. That includes:
  - any other origin (the API, S3, Cognito);
  - non-GET requests;
  - `/sw.js` itself.
- **Strategies:**
  - `/_next/static/*`, `/icons/*` and fonts are **cache-first**. They are content-hashed or immutable.
  - Navigations (HTML) are **network-first**: on success, update the cache entry; on network failure, serve the cached page for that URL, else the cached `/offline/` page.
- **Offline page.** A new static route `app/offline/page.tsx`: a Cloudscape page with the Cashight title, "You're offline. Cashight needs a connection to load your data", and a Retry button. The worker pre-caches it during `install`, along with `/`, so a cold offline launch has something to show.
- **No data caching.** API calls go to `https://api.cashight.nghuy.link`, a different origin, so they are never intercepted. When a page's data fetch fails offline, it keeps its existing error state. This design adds one shared rule: when `navigator.onLine` is false, pages show the offline message in place of the generic error.
- **Build stamp** *(my call)*. The source `public/sw.js` holds a `__BUILD_ID__` placeholder. A post-build step (`scripts/stamp-sw.mjs`, run after `next build`) replaces it in `out/sw.js` with the git SHA, or a timestamp locally. So every deploy ships a byte-different worker, the browser installs it, and the update notice below appears after every deploy.
- **Cache names** are `cashight-shell-<BUILD_ID>`. `activate` deletes every other `cashight-shell-*` cache. This is cheap: the cache only holds the shell, and it refills as pages are used.
- **Updates.**
  - **Header changes:** `scripts/deploy-frontend.mjs` uploads `sw.js` and `manifest.webmanifest` with `Cache-Control: no-cache`. It adds `/sw.js`, `/manifest.webmanifest`, `/offline/*` and `/aws/*` to the invalidation paths. `/aws/*` is missing today, which is an existing gap.
  - **Detection:** the browser checks `sw.js` on navigation. When a new worker is waiting, the app shows a Flashbar notice through `notify()`: "A new version of Cashight is available", with a Reload action. Reload posts `SKIP_WAITING` and reloads after `controllerchange`.
  - **No silent swap.** The page is never swapped under the user without that action.
- **Dev:** not registered under `pnpm dev`. Local testing of the worker uses `pnpm build` plus a static server.

### 3. Session persistence (installed app only)

- **Detection** *(my call)*. "Installed on a phone" means both of these:
  - `window.matchMedia('(display-mode: standalone)').matches`, or `navigator.standalone === true` on iOS Safari;
  - `matchMedia('(pointer: coarse)').matches`.

  A PWA installed from desktop Chrome or Edge therefore stays session-only, like the desktop browser. The owner chose B for the phones and asked for the desktop to be unchanged.
- **Storage.** In `frontend/auth/oidc.ts`, choose `userStore`: `localStorage` when installed, `sessionStorage` otherwise. The desktop and phone browser are unchanged.
- **One-time move.** On first launch after an upgrade, if `sessionStorage` holds a user and `localStorage` does not, copy it across. This avoids a forced sign-in right after install.
- **Refresh.**
  - On mount (existing), and additionally on `visibilitychange` → `visible`, refresh if the access token expires within 5 minutes. Phones resume apps that were suspended for hours, and today's mount-only refresh would 401.
  - On refresh failure (`invalid_grant`: expired, or rotated out by another tab), remove the user and go to sign-in, as today.
- **Lifetime.** The refresh token's 7-day validity is the cap, so the owner signs in again with TOTP at most every 7 days.
  - **Not verified:** whether Cognito gives each rotated refresh token a fresh 7 days, which would make the window slide with use, or keeps the original expiry.
  - **Builder verifies:** decode the expiry behaviour by observing two consecutive refreshes. Either answer is acceptable to ship; record which it is. A Terraform change is out of scope. iOS may evict site storage after long inactivity. That just means signing in again, which is acceptable.
- **Security posture:** this is the accepted trade-off of choice B.
  - The token is readable by script.
  - The enforced CSP blocks sending it to any non-allowed origin.
  - Rotation limits the reuse of a stolen token.
  - An unlocked phone is signed in.
- **Sign-out** clears both stores.

### 4. Sign-in flow in standalone mode (verify first)

- **The risk.** On iOS, an installed web app that navigates to an out-of-scope origin (the Cognito hosted UI) may open it in a Safari view or hand off to Safari. The `/auth/callback/` redirect may then land in Safari instead of the app, and the app is never signed in.
- **Verify on both phones early,** in parallel with the UI work. Install a build with only the manifest, then sign in with Google and with native + TOTP. Record what happens.
- **If it works** (the redirect returns into the app window), nothing more is needed.
- **If it breaks on iOS,** the fallback design is:
  1. When standalone sign-in fails, the app opens the hosted UI with `window.open`. iOS shows this as an in-app Safari sheet.
  2. The callback page detects that it is not the standalone app and shows "Signed in. Return to the Cashight app".
  3. The app picks up the session. This works because PKCE state lives in `localStorage`, which the Safari sheet shares with the installed app on iOS 17+.

  **Caveat on this fallback.** iOS may keep a Home Screen app's storage separate from Safari's; iOS 17+ gives each install its own. If so, state written in the sheet never reaches the app, and this fallback cannot work. It must be verified on the device before anyone relies on it. **If neither path works (owner's decision, A):** ship everything else anyway.
  - Android gets the full installed app.
  - On iPhone, Cashight is used in Safari with the same mobile layout (bottom tabs, card lists).
  - The iPhone "Add to Home Screen" hint (§8) is turned off, because an installed copy couldn't sign in.
  - iPhone install becomes a separate follow-up, for example a custom sign-in page on our own domain.

  So the iPhone test is **not** a gate: the mobile navigation, card lists and page pass proceed in parallel with it.

### 5. Mobile navigation

- **Breakpoint.** Phones are widths below Cloudscape's mobile breakpoint (688 px). Use Cloudscape's own breakpoint rather than a hard-coded number, if it is exposed; otherwise 688 px in one shared constant. Tablets and desktop are unchanged.
- **New component `app/components/console/bottom-tabs.tsx`,** rendered by `ConsoleShell` only on phones:
  - **Banks** → `/?bank=<current or default>`;
  - **Statements** → `/statements/`;
  - **Upload** → `/upload/`;
  - **AWS** → `/aws/cost-explorer/`, or the last-used AWS page.

  Each tab is an icon from Cloudscape's icon set plus a label.
- **Feature flags.** The AWS pages are behind `NEXT_PUBLIC_ENABLE_AWS_COST_EXPLORER` and `NEXT_PUBLIC_ENABLE_AWS_BILLING_INVOICE`.
  - The AWS tab only appears when at least one is enabled.
  - The segmented control only offers the enabled pages.
  - With one page enabled, there's no control. The active tab is highlighted, using the same active-route logic as `activeHrefFor`.
- **Layout.** Fixed to the bottom with the safe-area inset. Page content gets matching bottom padding so nothing hides behind the bar.
- **On phones, `ConsoleShell`:**
  - hides the side navigation (`navigationHide`);
  - keeps `TopNavigation` with the Cashight name and icon;
  - leaves the existing visual-settings and sign-out utilities in the top-navigation menu.
- **AWS tab.** It holds two pages, so on phones the AWS pages show a Cloudscape `SegmentedControl` ("Cost Explorer | Billing Invoice") at the top.
- **Banks tab.** The bank and period selectors stay at the top of the dashboard. They already preserve each other's URL params.
- **Touch targets** in the bar are at least 44×44 CSS px.

### 6. Mobile lists (cards)

- **Rule.** On phones, each table renders as a card list; desktop keeps the existing Cloudscape `Table`. The list shares the table's data, filtering and sorting state, so only the rendering changes.
  - Today only `transactions-table.tsx` and `statements-table.tsx` use collection-hooks `useCollection`.
  - Cost breakdown and the two invoice tables adopt it, or lift their existing state, so the card list and the table share one source. Sorting moves into a "Sort" dropdown, and filtering stays as-is.
- **Transactions** (the owner-approved pattern):
  - grouped under day headers ("Thu 28 May");
  - each card shows the merchant (bold) and the amount (bold, right-aligned) on the first line, with the category badge below;
  - credits are shown as negative, in the success colour, matching the existing signed `amountVnd` convention.
- **Other tables use the same card pattern, without day grouping where rows aren't dated:**
  - **Statements:** a card per statement with month, bank, card last 4 and the totals.
  - **Cost breakdown:** a card per service with its cost.
  - **Invoice history:** a card per invoice with month and total.
  - **Invoice services:** a card per line with service and cost.
- **Builder's call:** where each card's secondary fields go. The primary label and amount always go on the first line.
- Pagination and "load more" behave as on desktop.

### 7. Page-by-page phone pass

At 375×812 (iPhone) and 412×915 (Android), in light and dark mode:
- **Dashboard:**
  - the KPI cards wrap to two columns;
  - charts fill the width with legends below;
  - the installment area chart and spending trend stay readable, with fewer x-axis ticks where Cloudscape allows.
- **Upload:**
  - the file picker opens the phone's Files or Drive chooser, and drag-and-drop is hidden on touch devices;
  - the upload progress and status remain visible;
  - the same applies to the AWS invoice upload.
- **Cost Explorer:** report parameters collapse into an expandable section above the chart; the CSV export still works.
- **Sign-in and callback:** these must work in standalone mode (§4).
- **Input sizing:** text inputs use at least 16 px font size so iOS doesn't zoom on focus.

### 8. Install guidance

- **Android/Chrome:** rely on Chrome's own install prompt and menu item. No custom `beforeinstallprompt` UI in this round.
- **iPhone/Safari:** when on iOS Safari, not installed and not dismissed before, show a dismissible Cloudscape `Alert` once on the dashboard: "Install Cashight: tap Share, then Add to Home Screen". Remember the dismissal in `localStorage`.

## Acceptance

1. Lighthouse (Chrome DevTools) reports the app as installable, and the manifest has no warnings.
2. **Android:**
   - installs via Chrome;
   - launches standalone with the adaptive icon and correct splash colour;
   - Google and native+TOTP sign-in work and return into the app.
3. **iPhone** (if §4 sign-in works; otherwise only the last two points, in Safari, and the install hint is off):
   - "Add to Home Screen" gives the Cashight icon, and the app launches standalone;
   - the content isn't hidden under the notch or home indicator;
   - Google and native+TOTP sign-in work and return into the app, possibly via the §4 fallback.
4. **Stays signed in:**
   - after force-closing the installed app and reopening it, you are still signed in;
   - after leaving it in the background for over an hour and resuming, data loads without a 401 redirect;
   - in a desktop browser, closing the tab still ends the session.
5. **Offline:**
   - in airplane mode, the installed app opens and shows the offline page or state;
   - no statement, dashboard, invoice or cost data is in Cache Storage (check DevTools → Application → Cache Storage).
6. **Updates:** after a new deploy, an open installed app shows the "new version" notice within one navigation or app resume, and Reload brings in the new build.
7. Bottom tabs appear on phones only. Every tab reaches its page, and the active tab is correct, including `?bank=` on Banks.
8. All five tables render as cards on phones and as tables on desktop. Filtering and sorting work on both.
9. Statement upload and invoice upload work from both phones' file pickers.
10. Desktop unchanged: the existing Playwright and vitest suites pass, and a visual check at 1440 px shows no change.
11. **CSP unchanged:** the policy is enforced, there are no console CSP violations on phone or desktop, and the CSP Terraform tests pass.

## Left to the builder

- The exact Cloudscape icons for the four tabs.
- Card field layout beyond the primary label and amount.
- How the shared "is phone" signal is implemented: a hook over `matchMedia`, SSR-safe, with desktop as the default before hydration.
- How the shared "is installed" signal is implemented.
- The icon generation tooling.
- Test structure, following the existing vitest and Playwright conventions.
