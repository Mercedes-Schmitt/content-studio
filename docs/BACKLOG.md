# Development backlog

Planned work that isn't scheduled into a release yet. Newest decisions first.

## Next: Analytics V1

- Record actual, platform-specific publication dates.
- Replace the dashboard's temporary publication-date logic (`publishedDate` in `shared/dashboard.mjs`, which uses
  the target post date for Posted ideas) with those dates. This affects the posting rhythm and the content
  balance's "Last 30 days" view.

## Technical improvements

### Linting and type checking (added 2026-12-22)

The studio has no linter or type checker today, so the pre-merge checks can't run them. Add both as their own change,
not as part of a feature release:

- ESLint for the React and Node code, with the React hooks rules (the code already has
  `eslint-disable-line react-hooks/exhaustive-deps` comments that assume them).
- Type checking: TypeScript's checker over the JavaScript (`checkJs` with JSDoc types), so no rewrite is needed.
- Add `npm run lint` and `npm run typecheck` to `npm run check`, and to a required GitHub check.
- Fix or explicitly allow whatever they report at first, so the checks start clean.
