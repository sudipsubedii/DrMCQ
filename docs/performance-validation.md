# DrMCQ performance and device validation

## Automated checks

- `npm run check` — syntax, build invariants and two-device security assertions.
- `npm run build` — optimized Cloudflare Pages output.
- `npm run test:e2e` — Playwright public-shell checks in Chromium, Firefox and WebKit.
- Authenticated practice/payment E2E requires a staging account and registered device:
  - `DRMCQ_E2E_BASE_URL`
  - `DRMCQ_E2E_EMAIL`
  - `DRMCQ_E2E_PASSWORD`

Configure those as GitHub Actions secrets. Use a dedicated staging Firebase project and test account; never use a production administrator account. The payment test opens and validates the form but does not submit a real payment.

The browser records INP with Google's `web-vitals` library. Inspect `window.drmcqWebVitals.INP` after interactions or when the page is backgrounded. Values above 200 ms are warned in the console. This records a metric; it does not guarantee the target is met.

## Manual low-end-device test

Before interactive testing, run Lighthouse with its **Mobile** profile on the Preview deployment and record LCP, INP, and CLS. Use throttled mobile networking representative of 4G; target LCP ≤ 2.5 s, INP ≤ 200 ms, and CLS ≤ 0.1. Save the report with the commit SHA so results can be compared between builds.

1. Open the Preview deployment in Chrome DevTools.
2. In **Performance**, set CPU throttling to **4× slowdown** and Network to **Slow 3G**.
3. Record a representative 10–15 minute practice session. Check topic selection, answer selection, next/previous, search, dialogs and navigation. Inspect the Interactions track and INP.
4. Repeat on a physical Android phone with approximately 2 GB RAM. Emulators are not a substitute for this test.
5. Test portrait and landscape, 320–360 px widths, dark mode, 200% text zoom and keyboard-only navigation.

## 30-minute memory-leak check

1. Open Chrome DevTools → **Memory**.
2. Take a heap snapshot before the session.
3. Use the site continuously for 30 minutes: open/leave topics, answer questions, search, open/close dialogs, and navigate between years.
4. Take a second heap snapshot. Compare retained objects and detached DOM trees; inspect listeners and timers that retain removed screen elements.
5. Repeat the same workflow once. A heap that grows after each cycle, detached screen DOM, or steadily increasing listener/timer counts needs investigation.

Do not treat a single heap-size increase as proof of a leak; compare retained objects after garbage collection and repeated identical workflows.

## Browser coverage

CI exercises Chromium, Firefox and WebKit desktop engines. It does not prove compatibility with Samsung Internet or actual iOS Safari. Verify those on physical devices, along with Chrome on Android and iOS Safari. Record OS/browser versions and screenshots for any layout/API issue.

## Accessibility review

Automated checks cover keyboard focus visibility, reduced-motion CSS and small-screen overflow. A manual WCAG contrast audit, screen-reader pass, and real touch-target review are still required before release.
