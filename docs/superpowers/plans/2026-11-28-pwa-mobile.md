# Installable PWA and Mobile UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Cashight installable on iPhone and Android, with a fast cached app shell (no financial data cached), 7-day sign-in in the installed phone app, a bottom tab bar, card lists, and a phone-width pass over every page.

**Architecture:**
- **Install and offline:** a Next metadata-route manifest, plus a hand-written `public/sw.js`. The worker caches only same-origin app files; navigations are network-first, with an offline fallback page.
- **Updates:** each build stamps its id into `out/sw.js`, so every deploy offers a "new version" notice.
- **Phone UI:** a single `useIsPhone()` signal (below 688 px) switches `ConsoleShell` to bottom tabs and each table to a card list. Desktop rendering is untouched.

**Tech Stack:** Next.js 16.4 (`output: 'export'`, Turbopack), React 19, Cloudscape components and collection-hooks, oidc-client-ts 3.5, vitest (jsdom per file via `// @vitest-environment jsdom`), Playwright, `scripts/deploy-frontend.mjs` (S3 + CloudFront).

**Spec:** `docs/superpowers/specs/2026-11-28-pwa-mobile-design.md`

## Global Constraints

- **Phone breakpoint:** `PHONE_MAX_WIDTH = 688`. Phone means `(max-width: 687px)`. It lives in one constant, in `frontend/lib/device.ts`.
- **Desktop is unchanged** at ≥ 688 px. The existing vitest and Playwright suites must stay green without edits to their desktop assertions.
- **The service worker** never calls `respondWith` for:
  - cross-origin requests;
  - non-GET requests;
  - `/sw.js`.

  No API, S3, Cognito or Gemini response is ever written to Cache Storage.
- **Cache name:** `cashight-shell-<BUILD_ID>`. Source `public/sw.js` holds the literal `__BUILD_ID__`.
- **The service worker is registered only** when `process.env.NODE_ENV === 'production'`.
- **localStorage persistence** only when installed **and** `(pointer: coarse)` matches.
- **Manifest values:**
  - `name`/`short_name` `"Cashight"`, `id`/`start_url`/`scope` `"/"`, `display` `"standalone"`;
  - `background_color` and `theme_color` `#121212`;
  - `themeColor` viewport entries `#fafafa` (light) and `#121212` (dark).
- **CSP must not change.** `terraform test` must stay 62/62 with no edits to `terraform/`.
- **Text inputs ≥ 16 px** font size on phones.
- **Touch targets in the tab bar** are ≥ 44×44 CSS px.
- **Git:** work on branch `feat/pwa-mobile` (spec already committed there). PRs go into `main`.
- **Commits** end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Resume after hours in the background on iOS or Android.** The app must refresh the token on becoming visible, not 401 on the first tap. Pinned by the `auth-provider` visibility test in Task 4.
2. **A deploy while the installed app is open.** The notice must appear, and Reload must load the new build, not a half-old page. Pinned by the Task 6 worker update tests, plus Task 12 Step 4 on a device.
3. **Offline cold launch with only the install-time cache.** It must show `/offline/`, never a blank screen. Pinned by the Task 5 "navigation falls back to /offline/" test.
4. **Rotating the phone across 688 px, or a narrow desktop window.** It must switch cleanly between tabs and sidebar with no stale state. Pinned by the Task 3 `useIsPhone` change-event test.
5. **AWS flags off.** The AWS tab must not appear, and no segmented control shows a disabled page. Pinned by the Task 8 flag tests.

---

### Task 1: Manifest, icons and app metadata

**Files:**
- Create:
  - `app/manifest.ts`
  - `scripts/generate-pwa-icons.mjs`
  - `public/icons/icon-192.png`, `icon-512.png`, `maskable-192.png`, `maskable-512.png`
  - `app/__tests__/manifest.test.ts`
- Modify:
  - `app/layout.tsx` (add `viewport` export and `metadata.appleWebApp`)
  - `package.json` (devDependency `sharp`, script `icons:generate`)

**Interfaces:**
- Produces:
  - `default function manifest(): MetadataRoute.Manifest`, emitted at `/manifest.webmanifest`;
  - `export const viewport: Viewport` in `app/layout.tsx`.

- [x] **Step 1: Write the failing tests.** In `app/__tests__/manifest.test.ts`:

```ts
import manifest from '@/app/manifest';
import { metadata, viewport } from '@/app/layout';

it('declares a standalone app at the site root', () => {
  const m = manifest();
  expect(m).toMatchObject({ name: 'Cashight', short_name: 'Cashight', id: '/', start_url: '/', scope: '/', display: 'standalone',
    background_color: '#121212', theme_color: '#121212' });
});
it('ships any + maskable icons at 192 and 512', () => {
  const icons = manifest().icons!;
  for (const size of ['192x192', '512x512'])
    for (const purpose of ['any', 'maskable'])
      expect(icons).toContainEqual(expect.objectContaining({ sizes: size, purpose, type: 'image/png' }));
});
it('every manifest icon file exists in public/', () => {
  for (const icon of manifest().icons!) expect(existsSync(join('public', icon.src))).toBe(true);
});
it('sets iOS web-app metadata and safe-area viewport', () => {
  expect(metadata.appleWebApp).toMatchObject({ capable: true, title: 'Cashight', statusBarStyle: 'black-translucent' });
  expect(viewport).toMatchObject({ viewportFit: 'cover' });
  expect(viewport.themeColor).toEqual([
    { media: '(prefers-color-scheme: light)', color: '#fafafa' },
    { media: '(prefers-color-scheme: dark)', color: '#121212' },
  ]);
});
```

- [x] **Step 2: Run** `pnpm test app/__tests__/manifest.test.ts`. Expected: FAIL (`app/manifest` not found).
- [x] **Step 3: Implement.**
  - `app/manifest.ts`: the values from Global Constraints, with icon `src`s under `/icons/`.
  - `scripts/generate-pwa-icons.mjs`: uses `sharp` (add it as a devDependency) to render `app/icon.svg`.
    - `any` icons: the full-bleed artwork at 192 and 512.
    - `maskable` icons: the artwork scaled to 80% and centred on a `#121212` square, at 192 and 512.
  - `package.json`: add `"icons:generate": "node scripts/generate-pwa-icons.mjs"`, run it, and commit the PNGs.
  - `app/layout.tsx`: add the `viewport` export and `metadata.appleWebApp`.
- [x] **Step 4: Run** `pnpm test app/__tests__/manifest.test.ts`, then `pnpm build && ls out/manifest.webmanifest out/icons`. Expected: PASS, and both paths listed.
- [x] **Step 5: Commit:** `feat(pwa): web app manifest, icons and iOS metadata`.

---

### Task 2: Device sign-in check (manual, not a gate)

Ship Task 1 alone so the phones can install a real build. Tasks 3 onward proceed in parallel.

- [ ] **Step 1: Open the PR.** Push, then open PR "PWA: manifest and icons" with Task 1 only. After merge, the Application Deploy pipeline publishes it.
- [ ] **Step 2: Check Android in Chrome.** Install it from Chrome's menu, open it from the home screen, then sign in with Google, and with native + TOTP. Record: does each sign-in return into the standalone window and show the dashboard?
- [ ] **Step 3: Check iPhone in Safari.** Add it to the Home Screen, open it, and do the same two sign-ins. Record the same.
- [ ] **Step 4: Record the outcome** in the PR and in the ledger as `Task 2: iOS standalone sign-in = works | broken`. If broken, Task 11 Step 4 turns the iOS install hint off (spec §4, decision A).

---

### Task 3: Device signals

**Files:**
- Create: `frontend/lib/device.ts`, `frontend/__tests__/device.test.tsx`

**Interfaces:**
- Produces:
  - `export const PHONE_MAX_WIDTH = 688`
  - `export function useIsPhone(): boolean`: SSR or first render returns `false`; it subscribes to `matchMedia('(max-width: 687px)')` change events.
  - `export function isInstalledPhoneApp(): boolean`: `(display-mode: standalone)` or `navigator.standalone === true`, **and** `(pointer: coarse)`. Returns `false` when `window` is undefined.
  - `export function isIosSafari(): boolean`: an iPhone/iPad user agent, not standalone. Used by Task 11.

- [x] **Step 1: Write the failing tests** (jsdom, with `window.matchMedia` stubbed by a helper that lets the test flip `matches` and fire `change`):
  - `useIsPhone` returns `false` on the server render and `true` after mount when the query matches.
  - It flips `true` → `false` when the stub fires `change` with `matches: false`. This is Review Focus 4.
  - `isInstalledPhoneApp()` is `true` only for standalone + coarse.
  - It is `false` for standalone + fine pointer (a desktop install), and `false` for a browser tab + coarse.
  - It is `true` for `navigator.standalone === true` + coarse.
- [x] **Step 2: Run** `pnpm test frontend/__tests__/device.test.tsx`. Expected: FAIL (module not found).
- [x] **Step 3: Implement** `frontend/lib/device.ts` with `useSyncExternalStore` over `matchMedia`, following `useIsClient` in `console-shell.tsx`.
- [x] **Step 4: Run** the same test. Expected: PASS.
- [x] **Step 5: Commit:** `feat(mobile): phone and installed-app device signals`.

---

### Task 4: Remember sign-in in the installed phone app

**Files:**
- Modify:
  - `frontend/auth/oidc.ts` (`userStore` choice and migration)
  - `frontend/auth/auth-provider.tsx` (visibility refresh)
- Test: `frontend/__tests__/oidc.test.ts`, `frontend/__tests__/auth-provider.test.tsx`

**Interfaces:**
- Consumes: `isInstalledPhoneApp()` (Task 3).
- Produces:
  - `export function sessionStore(): Storage`: returns `localStorage` when `isInstalledPhoneApp()`, else `sessionStorage`.
  - `getOidcManager()` uses `new WebStorageStateStore({ store: sessionStore() })`.
  - `signOut()` removes `oidc.user:*` keys from **both** storages before redirecting.

- [x] **Step 1: Write the failing tests.**
  - **`oidc.test.ts`:**
    - with `isInstalledPhoneApp` mocked `true`, `WebStorageStateStore` is constructed with `{ store: window.localStorage }`;
    - with it `false`, the store is `window.sessionStorage`;
    - **migration:** installed, `sessionStorage` holds `oidc.user:<authority>:<client>` and `localStorage` doesn't. After `getOidcManager()`, `localStorage` holds the same value;
    - `signOut()` clears the `oidc.user:` keys in both storages.
  - **`auth-provider.test.tsx`** (Review Focus 1):
    - with a user whose `expires_in` is 120 s, firing `visibilitychange` with `document.visibilityState = 'visible'` calls `signinSilent()` once;
    - with `expires_in` of 3600 s, it does not;
    - when `signinSilent` rejects, `removeUser()` is called and the context user becomes `null`.
- [x] **Step 2: Run** `pnpm test frontend/__tests__/oidc.test.ts frontend/__tests__/auth-provider.test.tsx`. Expected: the new cases FAIL.
- [x] **Step 3: Implement.**
  - **`oidc.ts`:** add `sessionStore()`. Run a one-time migration before constructing the manager: copy every `oidc.user:*` key from `sessionStorage` to `localStorage` when installed and absent there. Make `signOut()` clear both stores.
  - **`auth-provider.tsx`:** add a `visibilitychange` listener in the existing effect. On `visible`, call `manager.getUser()`. If the user is `null`, do nothing; if `expires_in < 300`, run the same renew-or-remove path as on mount. Remove the listener on cleanup.
- [x] **Step 4: Run** the same tests, then `pnpm test frontend`. Expected: all PASS.
- [x] **Step 5: Commit:** `feat(auth): remember sign-in for the installed phone app, refresh on resume`.

---

### Task 5: Service worker caching

**Files:**
- Create: `public/sw.js`, `frontend/__tests__/service-worker.test.ts`, `frontend/__tests__/helpers/sw-harness.ts`

**Interfaces:**
- Produces: `public/sw.js`, a classic script with no imports, `const CACHE = 'cashight-shell-__BUILD_ID__'`.
  - **`install`:** pre-cache `['/', '/offline/']`.
  - **`activate`:** delete every `cashight-shell-*` cache that isn't `CACHE`, then `clients.claim()`.
  - **`fetch`:** the rules below.
  - **`message`:** `{ type: 'SKIP_WAITING' }` calls `self.skipWaiting()`.
- **Test harness:** `loadServiceWorker(source: string, { origin: 'https://cashight.nghuy.link' })`.
  - It runs the file in `node:vm` with a fake `self` (an `addEventListener` registry, `skipWaiting`, `clients.claim`), an in-memory `caches` (`open`/`match`/`put`/`keys`/`delete`) and a stubbed `fetch`.
  - It returns `{ dispatchFetch(request): Promise<Response | 'passthrough'>, dispatchInstall(), dispatchActivate(), caches }`.

- [x] **Step 1: Write the failing tests** in `service-worker.test.ts`, each loading `public/sw.js`. The test names are the assertions:
  - `passes through cross-origin requests (API, S3, Cognito)`: `https://api.cashight.nghuy.link/dashboard` → `'passthrough'`, and nothing written to `caches`.
  - `passes through non-GET same-origin requests`.
  - `serves /_next/static/* cache-first and stores misses`: the second fetch is served without calling `fetch`.
  - `serves /icons/* cache-first`.
  - `navigations are network-first and refresh the cache`.
  - `navigation falls back to the cached page, then /offline/, when the network fails` (Review Focus 3): with `fetch` rejecting and only the install cache present, navigating to `/statements/` returns the `/offline/` body.
  - `install pre-caches / and /offline/`.
  - `activate deletes other cashight-shell-* caches but keeps unrelated caches`.
  - `SKIP_WAITING message calls skipWaiting`.
- [x] **Step 2: Run** `pnpm test frontend/__tests__/service-worker.test.ts`. Expected: FAIL (file missing).
- [x] **Step 3: Implement `public/sw.js`.** A navigation is `request.mode === 'navigate'`. Only `response.ok` responses are cached.
- [x] **Step 4: Run** the same test. Expected: PASS.
- [x] **Step 5: Commit:** `feat(pwa): service worker caching the app shell only`.

---

### Task 6: Build stamp, registration and update notice

**Files:**
- Create:
  - `scripts/stamp-sw.mjs`
  - `app/components/pwa/service-worker-registration.tsx`
  - `scripts/__tests__/stamp-sw.test.ts`
  - `app/__tests__/service-worker-registration.test.tsx`
- Modify:
  - `package.json` (`"build": "… next build && node scripts/stamp-sw.mjs"`)
  - `app/components/console/notifications.tsx`
  - `app/layout.tsx` (mount the registration component)
  - `scripts/deploy-frontend.mjs`

**Interfaces:**
- Consumes: the `SKIP_WAITING` message (Task 5).
- Produces:
  - **`stampServiceWorker(outDir: string, buildId: string): void`** replaces `__BUILD_ID__` in `<outDir>/sw.js`. It throws if the placeholder is absent. The CLI uses `GITHUB_SHA` or `Date.now()`.
  - **`NotificationInput`** gains `persistent?: boolean` (no auto-dismiss) and `action?: { text: string; onClick: () => void }`, rendered as Flashbar `action` with a Cloudscape `Button`.
  - **`<ServiceWorkerRegistration />`** registers `/sw.js` in production. When `registration.waiting` exists, or an `installing` worker reaches `installed` while a controller exists, it calls `notify({ id: 'sw-update', type: 'info', persistent: true, content: 'A new version of Cashight is available.', action: { text: 'Reload', onClick } })`. `onClick` posts `SKIP_WAITING`, then reloads on `controllerchange`.
  - **Deploy:** `sw.js` and `manifest.webmanifest` get `Cache-Control: no-cache`. The invalidation paths gain `/sw.js`, `/manifest.webmanifest`, `/offline/*` and `/aws/*`.

- [x] **Step 1: Write the failing tests.**
  - **`stamp-sw.test.ts`:** stamping a temp `sw.js` replaces every `__BUILD_ID__` with `abc123`. A file without the placeholder throws `/placeholder/`.
  - **`notifications` (extend the existing console tests):** a `persistent` info item is still present after `vi.advanceTimersByTime(6000)`, and its action button calls `onClick`.
  - **`service-worker-registration.test.tsx`:**
    - with `NODE_ENV` `test`, `register` is not called;
    - with it stubbed to `production` and a fake registration whose `waiting` is set, the `sw-update` notice is emitted;
    - clicking Reload posts `{ type: 'SKIP_WAITING' }` to the waiting worker.
  - **`deploy-frontend` (unit-test its `classify` and a new exported `cacheControlFor(path)`):** `cacheControlFor('sw.js') === 'no-cache'` and `cacheControlFor('manifest.webmanifest') === 'no-cache'`. `cacheControlFor('icons/icon-192.png') === 'public, max-age=60'`. The invalidation list contains `/sw.js` and `/aws/*`.
- [x] **Step 2: Run** `pnpm test scripts app/__tests__/service-worker-registration.test.tsx app/__tests__/console-shell.test.tsx`. Expected: the new cases FAIL.
- [x] **Step 3: Implement** the interfaces above. Export `cacheControlFor` and `INVALIDATION_PATHS` from `scripts/deploy-frontend.mjs` without changing its CLI behaviour; guard `main()` so it doesn't run on import.
- [x] **Step 4: Run** the same tests, then `pnpm build && grep -c __BUILD_ID__ out/sw.js`. Expected: PASS, and `0`.
- [x] **Step 5: Commit:** `feat(pwa): stamp each build into the worker and offer an update reload`.

---

### Task 7: Offline page and offline-aware errors

**Files:**
- Create:
  - `app/offline/page.tsx`
  - `app/components/pwa/offline-notice.tsx`
  - `app/__tests__/offline.test.tsx`
- Modify: the shared data-error rendering used by the dashboard, statements, upload, Cost Explorer and Billing Invoice. The builder locates the single shared error component, or adds `OfflineNotice` at each page's existing error branch.

**Interfaces:**
- Produces:
  - **`app/offline/page.tsx`:** static, needs no auth. Cloudscape `ContentLayout` with header "You're offline", the body "Cashight needs a connection to load your data.", and a "Retry" `Button` that calls `location.reload()`.
  - **`<OfflineNotice />`:** an `Alert type="warning"` with the same copy, rendered in place of a page's error when `navigator.onLine === false`.

- [x] **Step 1: Write the failing tests:**
  - the offline page renders the exact header and body copy, and Retry calls a stubbed `location.reload`;
  - a page error branch with `navigator.onLine` stubbed `false` renders the `OfflineNotice` copy, not the generic error;
  - with `onLine` `true`, it renders the generic error, unchanged.
- [x] **Step 2: Run** `pnpm test app/__tests__/offline.test.tsx`. Expected: FAIL.
- [x] **Step 3: Implement.** Make sure `/offline/` is not wrapped by the auth guard in `app/components/nav.tsx`.
- [x] **Step 4: Run** `pnpm test app`. Expected: PASS.
- [x] **Step 5: Commit:** `feat(pwa): offline page and offline-aware error states`.

---

### Task 8: Bottom tab bar on phones

**Files:**
- Create: `app/components/console/bottom-tabs.tsx`, `app/components/console/aws-page-switch.tsx`, `app/__tests__/bottom-tabs.test.tsx`
- Modify:
  - `app/components/console/console-shell.tsx`
  - `app/aws/cost-explorer/page.tsx` and `app/aws/billing-invoice/page.tsx` (render `<AwsPageSwitch />` at the top on phones)
  - `app/globals.css` (safe-area padding rules)

**Interfaces:**
- Consumes: `useIsPhone()` (Task 3); `activeHrefFor` (`nav-model.ts`); `isAwsCostExplorerEnabled()` and `isAwsBillingInvoiceEnabled()` (`frontend/config/features.ts`).
- Produces:
  - **`export function tabsFor(flags: { costExplorer: boolean; billingInvoice: boolean }): BottomTab[]`.** `BottomTab = { id: 'banks'|'statements'|'upload'|'aws'; text; href; iconName }`. The `aws` tab exists only when either flag is on; its `href` is Cost Explorer if enabled, else Billing Invoice.
  - **`export function activeTabFor(pathname: string): BottomTab['id'] | undefined`:**
    - `/` → `banks`;
    - `/statements/` → `statements`;
    - `/upload/` → `upload`;
    - `/aws/*` → `aws`.
  - **`<BottomTabs onFollow />`:** a `nav` with `aria-label="Primary"`; each tab is an `<a>` at least 44 px high with a Cloudscape `Icon` and label; the active tab has `aria-current="page"`.
  - **`ConsoleShell` on phones:** passes `navigationHide`, renders `<BottomTabs>` after `AppLayout`, and adds the class `has-bottom-tabs` to its wrapper. The Banks tab's href keeps the current `?bank=`.
  - **CSS:** `.has-bottom-tabs` pads the content bottom by `calc(56px + env(safe-area-inset-bottom))`. The tab bar pads by `env(safe-area-inset-bottom)`; the top navigation pads by `env(safe-area-inset-top)`.
  - **`<AwsPageSwitch />`:** a Cloudscape `SegmentedControl` with only the enabled pages, rendered only on phones when both are enabled.

- [x] **Step 1: Write the failing tests.**
  - **`tabsFor`:** both flags on gives 4 tabs ending with `aws` → `/aws/cost-explorer/`. Only invoice on → `aws` → `/aws/billing-invoice/`. Both off gives 3 tabs, with no `aws` (Review Focus 5).
  - **`activeTabFor`:** each route above, plus `/aws/billing-invoice/` → `aws`.
  - **Shell, phone** (matchMedia stub matches): renders `nav[aria-label="Primary"]` and does not render `[data-testid="console-side-navigation"]`. On `/?bank=VIB`, the Banks link href is `/?bank=VIB`.
  - **Shell, desktop:** renders the side navigation and no `Primary` nav. The existing `console-shell.test.tsx` passes unchanged.
  - **`AwsPageSwitch`:** both enabled → 2 options; one enabled → renders nothing.
- [x] **Step 2: Run** `pnpm test app/__tests__/bottom-tabs.test.tsx app/__tests__/console-shell.test.tsx`. Expected: the new cases FAIL.
- [x] **Step 3: Implement** the interfaces above. Clicks go through the shell's existing `follow`, so the Next router handles them client-side.
- [x] **Step 4: Run** the same tests. Expected: PASS.
- [x] **Step 5: Commit:** `feat(mobile): bottom tab bar and AWS page switch on phones`.

---

### Task 9: Card list component and transactions cards

**Files:**
- Create:
  - `app/components/mobile/card-list.tsx`
  - `app/components/mobile/sort-select.tsx`
  - `app/__tests__/card-list.test.tsx`
- Modify: `app/components/transactions-table.tsx`
- Test: `app/__tests__/transactions-table.test.tsx`

**Interfaces:**
- Consumes: `useIsPhone()` (Task 3); collection-hooks `useCollection` results.
- Produces:
  - **`CardList<T>`:**

    ```
    CardList<T>(props: {
      items: readonly T[];
      cardFor: (item: T) => { key: string; title: ReactNode; amount: ReactNode; detail?: ReactNode };
      groupBy?: (item: T) => string;   // group header text; groups keep item order
      empty: ReactNode;
      header?: ReactNode;
      footer?: ReactNode;              // pagination
    })
    ```

    Renders a `ul` of cards. Each `li` shows `title` and `amount` on line one, and `detail` below.
  - **`SortSelect`:** a Cloudscape `Select` driven by `collectionProps.sortingColumn`, `sortingDescending` and `actions.setSorting`. Options are built from the sortable columns, each as "Newest/Oldest" or "Highest/Lowest".
  - **`formatDayHeader(isoDate: string): string`** → `'Thu 28 May'` for `'2026-05-28'`, in English, using UTC.
  - **`TransactionsTable`** keeps its `useCollection`. On phones it renders `CardList` with:
    - `groupBy` set to `formatDayHeader(t.date)`;
    - the title from `t.description`;
    - the amount from `formatVND(t.amountVnd)`, with success colour when negative;
    - the detail from `<CategoryLabel>`;
    - the same `Pagination` and `SortSelect` in the header.

    On desktop it renders the unchanged `Table`.

- [x] **Step 1: Write the failing tests.**
  - **`card-list.test.tsx`:**
    - items in two dates render two group headers, in order, with the right cards under each;
    - an empty list renders `empty`;
    - `formatDayHeader('2026-05-28') === 'Thu 28 May'`.
  - **`transactions-table.test.tsx`:**
    - phone: a credit of `-519020` renders in a card with the success colour class, and no `table` element exists;
    - phone: choosing "Amount: Highest" in `SortSelect` reorders the cards;
    - desktop: the existing assertions pass unchanged.
- [x] **Step 2: Run** `pnpm test app/__tests__/card-list.test.tsx app/__tests__/transactions-table.test.tsx`. Expected: the new cases FAIL.
- [x] **Step 3: Implement** the interfaces above.
- [x] **Step 4: Run** the same tests. Expected: PASS.
- [x] **Step 5: Commit:** `feat(mobile): card list, with transactions grouped by day on phones`.

---

### Task 10: Remaining tables as cards

**Files:**
- Modify:
  - `app/components/statements-table.tsx`
  - `app/components/aws-cost-explorer/cost-breakdown.tsx`
  - `app/components/aws-invoices/invoice-history.tsx`
  - `app/components/aws-invoices/invoice-services-table.tsx`
- Test: the existing tests for each, plus new phone cases in `app/__tests__/aws-invoice-components.test.tsx`, `app/__tests__/cost-explorer-dashboard.test.tsx` and `app/__tests__/bank-statement-history.test.tsx`.

**Interfaces:**
- Consumes: `CardList`, `SortSelect` (Task 9); `useIsPhone()`.
- Produces: phone rendering for each table. There is no day grouping, because these rows aren't dated by day.
  - **Statements:** title = month and bank; amount = total spend; detail = card last 4 and statement balance.
  - **Cost breakdown:** title = group label; amount = total. Keep the existing difference column as detail when it is shown.
  - **Invoice history:** title = month; amount = invoice total. Row actions (open, delete) become card buttons.
  - **Invoice services:** title = service; amount = cost.
  - **Shared sorting.** Cost breakdown and both invoice tables move their sorting and paging into `useCollection`, keeping their current comparators (`byLabel`, `byTotal`) as `sortingComparator`. Table and cards then share one state; desktop output is unchanged.

- [x] **Step 1: Write the failing tests.** One phone case per table: it renders cards with the expected title and amount text, and no `table`. For invoice history, the delete action on a card calls the same handler as the desktop row action. Existing desktop tests stay unchanged.
- [x] **Step 2: Run** `pnpm test app`. Expected: the new cases FAIL.
- [x] **Step 3: Implement** the interfaces above.
- [x] **Step 4: Run** `pnpm test`. Expected: all PASS.
- [x] **Step 5: Commit:** `feat(mobile): statements, cost and invoice tables as cards on phones`.

---

### Task 11: Phone-width pass and install hint

**Files:**
- Create: `app/components/pwa/ios-install-hint.tsx`, `app/__tests__/ios-install-hint.test.tsx`
- Modify:
  - `app/globals.css`
  - `app/components/upload-dropzone.tsx`
  - the AWS invoice upload component (`app/components/aws-invoices/aws-invoice-upload.tsx`)
  - `app/components/aws-cost-explorer/cost-explorer-dashboard.tsx`
  - the dashboard page (`app/page.tsx` or its dashboard component, for the hint mount)

**Interfaces:**
- Consumes: `useIsPhone()`, `isIosSafari()`, `isInstalledPhoneApp()` (Task 3).
- Produces:
  - **Upload:** on touch devices (`(pointer: coarse)`), the drop-zone text is replaced by the file input button only. `accept="application/pdf,.pdf"` is unchanged, so iOS and Android open their document pickers.
  - **Cost Explorer:** on phones, `ReportParameters` is wrapped in a Cloudscape `ExpandableSection` ("Report parameters", collapsed by default).
  - **CSS:** at `(max-width: 687px)`, `input, select, textarea { font-size: 16px; }`.
  - **Dashboard:** on phones, the KPI cards lay out in 2 columns (Cloudscape `ColumnLayout columns={2}` or the existing grid's phone breakpoint). Charts take the full width with legends below. Task 12's no-horizontal-scroll e2e check guards this.
  - **`<IosInstallHint enabled />`:** a dismissible `Alert` reading "Install Cashight: tap Share, then Add to Home Screen". It shows only when `enabled && isIosSafari() && !isInstalledPhoneApp()` and `localStorage['cashight.iosInstallHint.dismissed']` is unset. Dismissing it sets that key.
  - **Mount:** on the dashboard with `enabled={IOS_INSTALL_HINT_ENABLED}`, a constant in `ios-install-hint.tsx`. Its value is `true`, or `false` if Task 2 recorded iOS sign-in as broken.

- [x] **Step 1: Write the failing tests.**
  - **Hint:**
    - it shows for iOS Safari, not installed, not dismissed;
    - it is hidden when installed, when dismissed, on Android, or when `enabled={false}`;
    - dismiss sets the key.
  - **Upload:** with coarse pointer, no "Drop" copy is rendered and the file input button remains.
  - **Cost Explorer:** phone renders the parameters inside a collapsed expandable section; desktop is unchanged.
  - **Dashboard:** phone renders the KPI container with 2 columns; desktop keeps its current column count. Add this to `app/__tests__/dashboard-layout.test.tsx`.
- [x] **Step 2: Run** `pnpm test app/__tests__/ios-install-hint.test.tsx app/__tests__/upload-dropzone.test.tsx app/__tests__/cost-explorer-parameters.test.tsx`. Expected: the new cases FAIL.
- [x] **Step 3: Implement** the interfaces above. Set `IOS_INSTALL_HINT_ENABLED` from Task 2's recorded outcome.
- [x] **Step 4: Run** `pnpm test`. Expected: PASS.
- [x] **Step 5: Commit:** `feat(mobile): phone-width pass for upload, Cost Explorer and inputs; iOS install hint`.

---

### Task 12: Phone end-to-end tests, ship and verify

**Files:**
- Modify: `playwright.config.ts` (add a `mobile` project using `devices['iPhone 13']` and `devices['Pixel 7']`)
- Create: `tests/e2e/mobile.spec.ts`

- [x] **Step 1: Write the e2e specs** (mobile project; local dev server with the auth bypass):
  - bottom tabs are visible and reach all four pages;
  - the Banks tab keeps `?bank=VIB`;
  - transactions render as cards grouped by day;
  - no horizontal scroll on the dashboard (`document.documentElement.scrollWidth <= innerWidth`);
  - the desktop project still shows the sidebar.
- [x] **Step 2: Run** `pnpm test:e2e --project=mobile` and then the default project. Expected: all pass, and the desktop specs are unchanged.
  - *Result (2026-11-29, on `main` at 8f9f90b):* 38 passed, 3 skipped, 1 failed. All 10 mobile cases pass on `mobile` (Pixel 7) and `mobile-iphone`. The one failure is `visual-settings.spec.ts:52`, which expects `Open Sans` while the installed Cloudscape uses `Amazon Ember`. It fails the same way at a467fd4, before the PWA merge, so it predates this plan.
- [x] **Step 3: Run the full checks:** `pnpm test`, `pnpm tsc --noEmit`, `pnpm lint`, `pnpm build`, and `cd terraform && terraform test`. Expected: all green, Terraform 62/62. Open the PR into `main`, listing spec acceptance items 1–11 as a checklist.
  - *Result:* CI on PR #164 ran test, tsc, lint and build, all green. `terraform test` run locally on 2026-11-29: 62 passed, 0 failed. PR #164 was merged into `main`.
- [ ] **Step 4: Verify on the devices after deploy** (manual, both phones):
  1. Lighthouse shows the app as installable.
  2. Install, launch standalone, sign in.
  3. Force-close and reopen: still signed in. Background for over an hour: data loads without a sign-in redirect (Review Focus 1).
  4. Airplane mode: the offline page appears, and Cache Storage holds no API responses.
  5. With the app open, merge any trivial change and wait for the deploy: the "new version" notice appears, and Reload loads the new build (Review Focus 2).
  6. Statement and invoice upload from each phone's picker.
  7. Rotate the phone and resize a desktop window across 688 px: it switches cleanly (Review Focus 4).

  8. Refresh-token expiry (spec §3): decode the expiry behaviour by observing two consecutive refreshes a day apart. Record whether the 7 days slide with use or are fixed from sign-in. Either is acceptable; no Terraform change.

  Record the results in the PR.
