# Agent rules

## No Vercel stack

**Nothing from the Vercel stack goes into this project** (Burke, 2026-12-19: "New rule for all my projects: no Vercel stack").

- **Banned:** `next` and `@next/*`, `vercel` and `@vercel/*`, `ai` and `@ai-sdk/*` (the Vercel AI SDK), `swr`, `turbo` and the rest of Turborepo, Geist fonts, v0 and its output, Vercel hosting and Vercel analytics. Also the packages that only exist to serve them: `eslint-config-next`, `styled-jsx`, `streamdown`, `@cloudflare/next-on-pages`, `@opennextjs/*`, `@cloudflare/ai-chat`, `workers-ai-provider`. The full list is in `scripts/no-vercel.mjs`.
- **Use instead:** Astro on Cloudflare Workers for a site. A Vite-based framework such as React Router, with Hono for the API, for an app. The Anthropic SDK or Cloudflare's `agents` for AI, but not its add-ons `@cloudflare/ai-chat` and `workers-ai-provider`, because both need `ai`.
- **CI enforces it.** `node scripts/no-vercel.mjs` runs on every pull request and fails if it finds any of this, even when another package brings it in. It can't recognise everything (code pasted from v0, for example), so the rule still counts where the check is silent. Run it before you push.
- **Exceptions:** none. Don't add any.
