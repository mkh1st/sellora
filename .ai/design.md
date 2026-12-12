# Design ledger — Sellora

Every UI step appends here: what was decided, tokens added, component made, where the pattern came from. Agents read
this before UI work so the app stays one system. Base direction: `plan.md §8`; references:
`C:\Users\Laptop Point\.claude\design-references.md` (glass chrome, sliding active indicator, choreographed add-to-cart).

## Direction (2026-12-01, planning)
- Product feel: a calm, premium tool that is fast to use with one thumb — not a marketing site. Delight lives in the
  POS motion (add-to-cart fly dot, pay success), the sliding nav pill and count-up numbers on the dashboard.
- Tokens (to be finalised in P0-S06, Tailwind v4 `@theme`): neutral ground (`--bg`, `--surface`, `--line`, `--ink`,
  `--muted`), one brand accent (`--brand`, `--brand-ink`), state colours (`--ok`, `--warn`, `--danger`), radius 14/20 px,
  shadows soft and few. Dark mode via `prefers-color-scheme` + manual toggle.
- Type: Inter (latin) + Hind Siliguri (bn), subset, `font-display: swap`; money in tabular numerals, large.
- Touch: ≥ 44 px targets, bottom sheets instead of modals on phones, primary action within thumb reach.
- Glass only on floating chrome (bottom nav, sheet headers); solid fallback where `backdrop-filter` is slow.

## Decisions log
| Date | Decision | Source |
|---|---|---|
| 2026-12-01 | Bottom nav: Home · Sell (raised centre) · Products · Reports · More; one sliding pill indicator | design-references "Navigation Tabs V10" |
| 2026-12-01 | Motion via `motion` vanilla `animate()` + CSS, not React framer-motion components (bundle budget) | plan D-004 |
| 2026-12-01 | P0-S01 uses a single responsive heading and Tailwind defaults to verify SPA rendering | scaffold browser journey |

## 2026-12-01 — P0-S06 app shell

- The shop sign-in uses a single solid card and fern accent. The top bar reserves its height while the session loads. Reusable buttons and inputs keep a 44 px minimum target, while form feedback has reserved space.
- Tailwind tokens define light ground `#f4f6f2`, dark ground `#101813`, fern `#176745`, radius 14/20 px and semantic state colors. Inter and Hind Siliguri are preferred when installed. The system font stack serves as the fallback without a network request.
- Mobile navigation uses an elevated Sell icon and one sliding pill. Desktop uses the same links in a sidebar. Sheets use native dialog focus handling. CSS motion runs for 180 ms and becomes instant when reduced motion is requested.
- That direction incorporates the useful reference patterns here so contributors can work without the home-directory reference file.

## 2026-12-01 — P0-S07 install and updates

- The standalone Sellora manifest uses the shell's light ground and a maskable fern storefront icon.
- The update notice appears below the top bar. Reload requires an explicit button press. Other tabs retain access to public chunks from the preceding build.
- Offline reload restores the public shell and shows the existing connection failure state until the app can verify the session.

## 2026-12-02 — P1-S01 shop management

- The admin shop directory uses the shell's bordered rows and status colors. Filters wrap on narrow screens. Shop details and forms use the same bottom sheet, with a separate confirmation view before suspension or reactivation.
- The first admin password stays in the create form and is discarded when that form closes. Shop status and detail fields come from the API.

## 2026-12-02 — P1-S02 subscriptions

- The platform home shows subscription counts and the next seven days of active expiries. The list links to the shop directory with the shop code prefilled.
- The shop detail sheet combines payment history with the manual renewal form. The form shows the current expiry and distinguishes a recorded payment from an uncertain response. A browser stores only the scoped retry reference and fingerprint. The server owns the recorded payment and resulting dates.

## 2026-12-02 — P2-S01 shop settings

- Shop settings are grouped into profile, receipt, and shop preferences. The form uses the existing controls and live validation. The paper preview sits beside the form on desktop and below it on smaller screens.
- The preview uses a sample transaction, the shop's receipt language, and the selected paper width and invoice layout. Images are checked and resized to WebP before being stored. The SPA allows data URLs only as images.

## 2026-12-02 — P2-S02 staff access

- More links shop staff to their own password form and shop admins to the staff directory. Rows display account role and status. The directory uses the existing modal sheet for adding, editing, and resetting staff accounts.
- The password forms explain session revocation and use browser password-manager hints. An incorrect current password returns feedback in place. A successful password change sends the user back to sign-in.

## 2026-12-02 — P3-S01 catalog

- The catalog opens from More and groups categories, brands, units, and attributes in four responsive segments. Attribute values appear under their parent. The list uses inline add and rename controls and confirms removal.
- Catalog viewers can browse the same list. Write controls follow the catalog permission and subscription status.

## 2026-12-02 — P4-S01 customers and suppliers

- The directory opens from More. The list groups customers and suppliers and supports name or mobile search, outstanding due, and archived contacts. Due chips use the shared money component.
- Add and edit use the existing sheet. Shared mobile numbers get an advisory, and archive requires confirmation. If a create response is lost, recovery checks the existing request and requires the same details to retry. Browser storage holds only the scoped reference and fingerprint.

## 2026-12-03 · P3-S02 product form

- Details and variants share one page with the workspace's existing fields and a sticky Save button. Quick-add sits beside the relevant catalog picker. Generated variants show their attribute combination and let staff enter the price, barcode and quantities for each row.
- The form shows the purchase quote per sale unit and accepts a separate total for opening inventory. Edit mode shows existing stock and allows new opening entries only for new variants. Pending saves can be checked after a reload.

## 2026-12-03 · P4-S02 party statement

- Party details open a statement sheet with a running balance, oldest open debt settled first, and a separate reversal form with a reason. Statement pages refresh together when transactions change. Print and share use the same reconciled entries.
- A pending payment or reversal can be checked or cancelled from the sheet. Cancellation checks the recorded result before closing its reference.

## 2026-12-03 · P7-S01 expenses

- More opens a day or month view with a period total and recent category suggestions. Sales staff use the add form and can verify their own pending save. Managers and shop admins can also see history and make corrections.
- A correction during the shop's business day shows the voided original and replacement together in history. The form requires a reason for corrections and voids.

## 2026-12-03 · P3-S03 product list

- The product list shows each variant's sale price and stock, with category and low-stock filters. Search uses the variant barcode or product name. Results load in pages and show a skeleton during the first request for a new search.
- The barcode sheet offers camera scanning when supported and a field for typing or a keyboard scanner. Inline price changes use the same revision and pending-save recovery as the product form.

## 2026-12-03 · P5-S01 purchases

- Managers and shop admins open purchase history from More. The entry form accepts product search and barcode input, shows the purchase-to-sale unit conversion and last price, and updates discounts, paid amount and due as staff type.
- Purchase details show the original entered and converted quantities. Eligible unpaid receipts can be voided with a reason. A pending save or void can be checked after reload using an actor-scoped reference and fingerprint.

## Stock adjustments & history (P5-S02)
- Product list and product detail variants expose `Adjust stock` (for `stock.adjust`) and `History` (for `catalog.view`) actions opening modal `Sheet` dialogs.
- The adjustment sheet captures type (`damage`, `loss`, `manual_add`, `manual_remove`), base-unit decimal quantity, optional total cost value on `manual_add` for `cost.view` roles, and a required reason.
- The history sheet lists paginated movements newest-first with signed tabular quantities, business date, actor name, note, and value delta (hidden when `cost.view` is absent).

## Low-stock list & reorder helper (P5-S03)
- Shop Home (`/dashboard`) displays a low-stock count link (`data-testid="low-stock-badge"`) when `catalog.view` is permitted, routing to `/stock/low` (also linked from More).
- `/stock/low` lists active variants at or below `low_stock` ordered by deficit with checkboxes and a `Create purchase` action that transfers selected items in memory (`pendingReorder` signal) to prefill `/purchases` entry lines.

## POS & checkout (P6-S01)
- `/pos` opens to an auto-focused search input + barcode scanner button, category filter pills, and tappable product tiles (`tap = +1`, long-press = line qty/price sheet).
- Mobile (`375px`) uses a sticky bottom cart+Pay bar above the bottom navigation and modal `Sheet` dialogs for Cart, Line edit, Payment (`Cash`/`Digital` toggle, `NumberPad`, quick notes `৳100`/`500`/`1000`/`Exact`, live change/due, and customer picker/quick-add), and Sale completed (`Print receipt` / `New sale`). Desktop (`≥800px`) renders a 2-column `catalog | cart` layout.
- Cart lines persist in `localStorage` without storing cost or customer details; pending checkout references persist under `navigator.locks` for reload-safe recovery.

## Dashboard (P8-S01)
- `/dashboard` (lazy-loaded) renders quick actions (`New sale`, `New purchase`, `Add expense`, `Collect due`, hidden when read-only), a 2-column mobile / 4-column desktop KPI grid with `requestAnimationFrame` ease-out count-up numerals (`220 ms`, disabled under `prefers-reduced-motion: reduce`), an incomplete-cost pill when custom/unknown-cost lines exist, a linked low-stock card (`data-testid="low-stock-badge"`), and the 5 most recent sales linking to `/print/:id`.
- Salesmen (`scope: 'own'`) see only their own today sales, cash vs digital split, and the low-stock card without cost, profit, expenses, due collected, or party balance cards.

## Reports (P8-S02)
- `/reports` (lazy-loaded, `reports.view` only) uses 4 tabs (`Summary`, `Dues`, `Stock value`, `Top products`) with a top `Export CSV` download action.
- Summary separates `Booked performance` (`Net sales`, `Purchases`, `Expenses`, `Gross profit`, `Stock loss`, `Net profit`, with incomplete-cost/loss pills) from `Cash & digital movement` (`Net cash`, `Net digital`, `Due collected`, `Supplier paid`), renders an accessible inline SVG bar chart (`Sales vs Expenses`, zero chart library), a horizontally scrollable period breakdown table, and a period-attribution disclosure note.
- Dues and Stock value support filtering, pagination (`Load more`), archived/unknown-value badges, and horizontal scroll containment inside `.rep-table-wrap` at 375 px.


## TWA Android app (P9-S01)
- Bubblewrap Android project in `twa/` (`com.sellora.app`) targets `https://app.<ROOT_DOMAIN>/` in standalone TWA mode with Custom Tabs fallback and Digital Asset Links served from `public/.well-known/assetlinks.json` exclusively on the `app` host.
- Launcher and adaptive maskable icons (`mipmap-*`) and splash screen drawables derive from `public/icons/sellora-512.png`, paired with the shell palette (`#F4F6F2` light / `#101813` dark for status bar, navigation bar, divider, and splash background) and a `250 ms` splash fade-out.

## Daily khata (P6-S05)

Khata opens from the shop navigation. The first card accepts an optional line name, amount, cash or digital payment, and an optional cash received amount. The second card shows period totals followed by sale rows, with voided rows struck through. The same cards and theme tokens work on mobile and desktop. Salesmen see their own sales today. Rows link to the existing sale detail, including receipt reprint.

## Private sale photos (P6-S06)

Khata previews up to two optional receipt photos. An upload starts after the sale is confirmed. POS offers the photo picker on its sale confirmation. Retry uses the same upload references and keeps the sale number. Sale detail shows thumbnails and opens each photo at full size through the sale-authorized API. Removal requires a reason, hides the image immediately, and preserves its audit history. The browser re-encodes photos to a maximum of 1024 px, aiming for 50 KB within a 100 KB server cap. Photo responses use private, no-store caching. To measure a tenant's retained storage, sum `sale_attachments.bytes` for that tenant, including removed photos because their objects are retained.

When cash received is below the sale total, Khata shows the due amount and requires an active customer. Entering zero records the full total as due. Leaving Received blank records a fully paid sale.

## Expenses in the khata (P7-S02)

A Sales | Expenses switch sits under the title; both entry forms stay mounted so a half-typed entry survives switching. The period selector card is shared, and for managers and owners it shows Sales, Expenses and Net, with cash sales minus cash expenses and a line saying net is not profit. The expense quick add has one "Spent on" field (also stored as the category, with recent suggestions), amount, and cash or digital. Corrections and voids stay on the Expenses page. Salesmen see only their own entries of today and no net.

## Counter checkout and product setup

Desktop POS keeps payment fields in the right cart and uses exact payment until the cashier enters another amount. Mobile keeps a one-tap Payment sheet with an optional keypad. The customer input shows name and mobile matches together and supports arrow keys and Enter. While a sale is posting, cart edits are disabled.

More presents full-width navigation rows on phones and a two-column grid beside the account card on wider screens. Sign out lives in the account card. The product editor supports named variants and fills opening stock value from the purchase price on request using the exact quantity and conversion. POS quick product entry also accepts the total opening cost.

## Khata/Ledger, receipts and navigation

Khata groups camera and file actions so they move together below Cash and Digital when the row is narrow. An expense can carry one private receipt photo. The expense saves first and an upload failure offers an independent retry. Positive due amounts use the danger text color alongside their existing labels. Receipt branding pairs the shop name with the saved logo or Sellora icon, and zero-balance receipts omit the previous and current due rows.

Mobile Sell uses the Sellora icon. Mobile More opens a bottom sheet with the authorized navigation links. Desktop shows authorized links directly in the sidebar, with sign out in the account control. Returning to the app or navigating back rechecks the current session. A confirmed expiry opens sign-in. Successful activity continues to renew the existing 30-day session.
