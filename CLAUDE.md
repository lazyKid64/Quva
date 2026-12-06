# CLAUDE.md: rules for building Quva

Read `docs/SPEC.md` before any task. It is the source of truth.

## Working rules

- Build only what the current prompt asks for. Do not add features, tools, pages or dependencies that SPEC.md does not name.
- Never invent:
  - contract addresses, chain IDs, RPC URLs or facilitator URLs;
  - API keys, or package names and their APIs.
  - Addresses and URLs come from `.env` (see `.env.example`).
  - For any library, read its installed types or README in `node_modules` (or `lib/` for Foundry) before calling it. If something is unclear, stop and ask me.
- When you need input from me (a key, an address, a choice, a result from running something), stop and ask. Say exactly what you need and why.
- Never print, log or commit secrets. `.env` is git-ignored; only `.env.example` (no values) is committed.
- Testing: run only the check the prompt names (for example `forge build` or `pnpm -r typecheck`). The full test suite runs in the testing prompt, not after every change.
- Keep code small and readable: no speculative abstractions, no unused exports, no placeholder TODO features.

## Git

- Commit with the repository's existing git config. All commits are authored by the owner (lazyKid64).
- Do not add `Co-Authored-By`, "Generated with" or any other trailer to commit messages.
- One commit per prompt unless the prompt says otherwise. Use short imperative messages (for example `Add QuvaVault authorize checks`).
- Do not push, rewrite history, or change commit dates. I push myself.

## Design mockups (`design/`)

- `design/*.dc.html` are the approved UI mockups. They use a custom template format:
  - `{{name}}` holes are filled from the `renderVals()` method in each file's script block, and the sample data lives there.
  - `sc-for` repeats markup.
  - The `ref="{{setBg}}"` canvas is the animated ribbon background.
- Port their layout, spacing, colours, fonts and copy into React components. Do not copy the template syntax or the `support.js` runtime.
- `design/quva-logo.svg` is the logo ("Funnel V"). The logos inside the older `*.dc.html` mockups are out of date.
