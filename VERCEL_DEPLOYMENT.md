# Vercel Deployment

This repo now supports the easiest Vercel path: deploy the React dashboard as a
static Vite app, backed by a generated JSON snapshot in
`frontend/public/static-api`.

The local FastAPI app remains the place for scraping, filtering, LLM analysis,
and refresh work. After new local data is ready, export a new snapshot, commit
it, and redeploy Vercel.

## Static Snapshot Mode

Generate the snapshot from the local database:

```powershell
.\.venv\Scripts\python.exe scripts\export_static_snapshot.py --project-id 1 --run-id 5
```

This writes:

```text
frontend/public/static-api/manifest.json
frontend/public/static-api/responses/*.json
```

Current snapshot:

- Project: `Mexican Banking Sector Sentiment`
- Run: `LLM Reddit Run - Full 1,033 Threads`
- Run id: `5`

## Vercel Settings

Use the repo root:

- Framework preset: `Vite`
- Root directory: `./`
- Install command: `npm --prefix frontend ci`
- Build command: `npm --prefix frontend run build`
- Output directory: `frontend/dist`

These are already set in `vercel.json`.

Set this Vercel environment variable:

```text
VITE_STATIC_API_MODE=true
```

Do not set `VITE_API_BASE_URL` for the static snapshot deployment unless you
are intentionally pointing the frontend at a live backend.

## Local Refresh Workflow

1. Run the local FastAPI app and use the existing Configuration page to scrape,
   filter, and analyze new data.
2. Export a fresh Vercel snapshot:

   ```powershell
   .\.venv\Scripts\python.exe scripts\export_static_snapshot.py --project-id 1 --run-id <new_run_id>
   ```

3. Commit `frontend/public/static-api` plus any code changes.
4. Push to GitHub so Vercel redeploys the updated static dashboard.

## Optional Live Backend Mode

If you later want Vercel to call a hosted backend instead of static JSON, deploy
FastAPI on Render or another persistent runtime and set:

```text
VITE_STATIC_API_MODE=false
VITE_API_BASE_URL=https://your-backend-domain.example.com/api
```

That backend must have persistent storage for `data/db.sqlite`, raw Reddit files,
logs, and exports. Do not deploy local `.env` or `src/llm/gpt_config.py` with
secrets.
