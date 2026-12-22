# Development backlog

Planned work that isn't scheduled into a release yet. Newest decisions first.

## Analytics V1

- Done (December 2026): each platform has its own publication status, published date and link
  (`shared/publishing.mjs`), and the dashboard's posting rhythm and content balance use those dates instead of target
  post dates. Dates carried over for old single-platform posts are marked unverified until confirmed.
- Still to do: performance analytics are out of scope until designed (views, saves, follower data, platform
  integrations).

## Technical improvements

### Linting and type checking (added 2026-12-22)

The studio has no linter or type checker today, so the pre-merge checks can't run them. Add both as their own change,
not as part of a feature release:

- ESLint for the React and Node code, with the React hooks rules (the code already has
  `eslint-disable-line react-hooks/exhaustive-deps` comments that assume them).
- Type checking: TypeScript's checker over the JavaScript (`checkJs` with JSDoc types), so no rewrite is needed.
- Add `npm run lint` and `npm run typecheck` to `npm run check`, and to a required GitHub check.
- Fix or explicitly allow whatever they report at first, so the checks start clean.
