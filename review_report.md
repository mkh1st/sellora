# Review Report Log

## 2026-12-01 — Phase P0, P0-S05 subscription gate

The independent review found that a suspended shop could renew its cookie by checking session status. The status read now skips renewal. The regression failed before the fix on both shop and app hosts and passed afterward. The re-review passed.

- Workerd passed 27/27 targeted subscription, auth and host tests. The full suite passed 62/62 in parallel and serial.
- Chromium passed 12/12 subscription, auth and journey tests across 375×812 and 1280×800.
- The production build preserved its configured domain. CR-007 renewal and live ingress remain open.

## 2026-12-01 — Phase P0, P0-S06 app shell

The independent review found that a failed session check could leave the app or admin screen blank. The shell now shows a retry action and clears stale session UI. Chromium verified recovery. Disabled business navigation stays available for read-only browsing where permitted, and Sell is hidden after expiration.

- Chromium passed 10/10 shell tests across 375×812 and 1280×800, with zero initial cumulative layout shift in the three sign-in variants. The combined subscription, shell, auth and journey run passed 22/22.
- TypeScript and 62 Workerd tests passed. The shell build remained within the 60 kB JS and 15 kB CSS gzip budgets.
- Android emulator verified sign-in, Sell navigation and sign-out through a temporary WebView harness. Login and shell screenshots are in .wrangler/p0-s06-evidence.

## 2026-12-01 — Phase P0, P0-S07 PWA

The independent review found that activating an update could strand older tabs on a release whose hashed chunks had been removed. The service worker retains one previous generation of public assets. Chromium verified that a second tab can still load its old chunk after the first accepts an update.

- The production PWA suite passed 4/4 across 375×812 and 1280×800. Chromium DevTools reported zero installability errors. The tests verified the offline shell and network-only API and R2 paths.
- Android emulator WebView loaded the shell offline and showed a connection message. Auth remained unavailable offline. Chromium desktop supplied the installability evidence.
- Total client assets measured 18,865 bytes JS and 3,870 bytes CSS gzip. CR-008 checkout retry and future identity-scoped draft behavior remain open.

## 2026-12-02 — Phase P1, P1-S01 tenant management

The independent implementation review passed after moving D1 precondition errors to the tenant router's error handler. An injected failure after the suspension audit insert returned 403 and rolled back both the audit and status update.

- Workerd passed 5 tenant tests and 32 targeted tests including auth, host and subscription suites. TypeScript passed, and the complete Workerd suite passed 67/67 in parallel and serial.
- Chromium passed both tenant journeys at 375×812 and 1280×800, and all 24 integrated tests. The journey verified create, edit, suspend, reactivate and sign-in through the shop and app hosts.
- The build measured 22.98 kB JS and 4.68 kB CSS gzip for the admin client.
- New shops use a unique normalized code as an at-most-once guard. A duplicate responds with 409 and leaves the original shop and credentials intact. CR-006 production auth hardening and the P0-S04 required review remain open.

## 2026-12-02 — Phase P1, P1-S02 subscription renewal

Independent review found that a pending tab could generate a fresh reference after another tab cleared a confirmed renewal. The pending tab now retains its original reference. Chromium showed a duplicate renewal before the fix and a replay with one payment afterward. Re-review passed.

- Workerd passed 5 renewal checks, 13 targeted checks with neighboring suites, and 72 P1 checks in parallel and serial. Verified month-end, leap year, the Dhaka date boundary, separate timezone classification, actor and payload-bound replay, concurrent renewals, and rollback on audit failure.
- Chromium passed 4 targeted renewal checks and 28 integrated checks at 375×812 and 1280×800. Reload and cross-tab retry each recovered one real local payment and restored shop access.
- The build stayed within budget at 26.34 kB JS and 5.03 kB CSS gzip. Production auth hardening and the P0-S04 review remain open.

## 2026-12-02 — Phase P2, P2-S01 shop and receipt settings

Independent review found that the draft logo parser accepted metadata without image data. PNG, JPEG and WebP now require bounded image-bearing structure, and the browser decodes and re-encodes uploads. Re-review passed.

- Workerd passed 3 settings tests, 11 targeted checks with subscription neighbors and 75 full checks. Invalid formats, oversized or metadata-only logos, protected fields and denied roles leave the shop row unchanged.
- Chromium passed 8/8 settings and journey checks across 375×812 and 1280×800. It verified resizing 640×320 PNG to 256×128 WebP, live receipt preview, compact logo omission, and persisted settings on reload.
- The More route no longer crashes while rendering account markup. Physical printing and production deployment were outside this verification.

## 2026-12-02 — Phase P2, P2-S02 shop users and roles

Independent review found that sending unchanged fields from a stale staff form could overwrite newer permissions. The form now submits only changed fields. Re-review passed.

- Workerd passed 12 targeted checks and 79 full checks in parallel and serial. The tests cover cross-tenant targets, exact origin, concurrent demotion, credential and status revocation, and audit rollback.
- Chromium passed 10/10 users, settings and journey checks at 375×812 and 1280×800. It exercised staff creation, role-gated navigation, password reset, self-service password change and deactivation.
- TypeScript and the build passed. Production authentication hardening and the earlier P0-S04 review remain open.
