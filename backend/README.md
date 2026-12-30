# ProjectHub AI backend

This Cloudflare Worker accepts project descriptions, stores request status in D1, sends work to `projecthub-generation`, generates and validates a project with Workers AI, writes the project to the repository through the GitHub Contents API, and reports `Published` only after the public Pages `projects.json` contains that request ID.

The existing GitHub issue request form and scheduled/manual `queue.json` publisher remain separate and continue to work.

## Cloudflare resources and bindings

The account already has these resources:

| Resource | Binding | Name |
| --- | --- | --- |
| D1 database | `DB` | `projecthub-requests` |
| Queue | `GENERATION_QUEUE` | `projecthub-generation` |
| Workers AI | `AI` | Cloudflare Workers AI |

The bindings are declared in `wrangler.jsonc`. The D1 database ID is account-specific and is intentionally left as `REPLACE_WITH_D1_DATABASE_ID`.

## Before the first deployment

1. Copy the D1 **Database ID** for `projecthub-requests` from Cloudflare Dashboard → **Storage & Databases → D1 SQL Database**. Replace `REPLACE_WITH_D1_DATABASE_ID` in `wrangler.jsonc` with that ID. Do not use the database name in the ID field.
2. Confirm the queue named `projecthub-generation` exists in Cloudflare Dashboard → **Queues**.
3. Create a GitHub fine-grained token restricted to `sashvin89/projecthub`, with **Contents: Read and write** and **Metadata: Read-only**. Do not put it in this repository.
4. From a terminal in this folder, sign in to Cloudflare and install the D1 migration:

   ```powershell
   npx wrangler login
   npx wrangler d1 migrations apply projecthub-requests --remote
   ```

5. Add the two Worker secrets. Wrangler prompts for each value; do not add these to `wrangler.jsonc`, Git, or frontend files:

   ```powershell
   npx wrangler secret put GITHUB_TOKEN
   npx wrangler secret put RATE_LIMIT_SECRET
   ```

   `GITHUB_TOKEN` is the fine-grained token from step 3. `RATE_LIMIT_SECRET` should be a random secret with at least 32 random bytes. For example, create one locally with Node.js:

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   Copy that output directly into the Wrangler prompt. Do not send it in chat.

6. Connect this repository to Cloudflare Workers Builds. In Cloudflare Dashboard → **Workers & Pages → Create application**, connect GitHub, allow access to this repository only, choose `main`, and set the Worker root directory to `backend`. The Worker name should be `projecthub-ai-backend`.
7. In GitHub repository Settings → **Pages**, set Source to **GitHub Actions**. The current workflow deploys the site after project data or site files change.
8. Once the Worker has a `workers.dev` URL, set `window.PROJECTHUB_API_BASE` in the repository-root `backend-config.js` to that URL. The URL is public configuration; never put a token there.

## Local tests

Tests use Node's built-in test runner and do not call a live AI model or deploy anything:

```powershell
npm test
```

Running `npx wrangler dev` with the AI binding uses Cloudflare's remote Workers AI service and can use the account's AI allowance. The unit tests are local and avoid that cost.

## Deploy when ready

The Worker is not deployed by this repository change. After all resources, bindings, secrets, and the Pages source are ready, deploy it from this directory with:

```powershell
npx wrangler deploy
```

Then set the Worker URL in `backend-config.js`, commit that public URL, and allow the GitHub Pages workflow to publish the updated site.

## What the checks can and cannot verify

The Worker checks required fields, component quantities, wiring rows, code structure, code pin references, safe low-voltage constraints, and likely duplicate titles. It does not compile against every board package or physically test a circuit. Published projects are marked `AI generated - not hardware tested` and still require careful hardware review.

Requests are limited to five per source IP per UTC day. Only an HMAC digest is stored for that limit; raw IP addresses are not stored by this Worker. Queue messages retry publication checks, and failed requests can be retried from the site.
