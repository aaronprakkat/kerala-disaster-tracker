# Deploying kerala-disaster-tracker

## 1. Push to GitHub

```bash
# From inside the kerala-disaster-tracker directory (git is already initialized):
git add .
git commit -m "Initial commit"

# Create the GitHub repo (requires GitHub CLI: https://cli.github.com/)
gh repo create kerala-disaster-tracker --private --source=. --remote=origin

# Push
git push -u origin main
```

If you'd rather not use `gh`, create an empty repo at https://github.com/new
(name it `kerala-disaster-tracker`, do NOT initialize with a README/.gitignore),
then:

```bash
git remote add origin https://github.com/<your-username>/kerala-disaster-tracker.git
git branch -M main
git push -u origin main
```

## 2. Connect to Vercel for auto-deploy on every commit

1. Go to https://vercel.com/new
2. Click **Import Git Repository** and select `kerala-disaster-tracker`
   (authorize the Vercel GitHub App if prompted).
3. Framework preset should auto-detect as **Next.js** — leave build settings
   default (`next build`, output directory auto).
4. Add an environment variable before deploying:
   - `DATABASE_URL` = your Neon connection string (see below)
5. Click **Deploy**.

From this point on, Vercel auto-deploys:
- Every push to `main` → production deployment.
- Every push to any other branch / PR → a preview deployment with its own URL.

No further config is needed — Vercel's GitHub integration watches the repo
via webhook automatically once imported.

### Alternative: Vercel CLI

```bash
npm i -g vercel
vercel login
vercel link        # links this directory to a Vercel project
vercel env add DATABASE_URL production
vercel --prod       # first manual deploy; afterwards, git pushes auto-deploy
```

## 3. Neon Postgres setup

1. Create a project at https://console.neon.tech.
2. Copy the pooled connection string (Dashboard → Connection Details).
3. Set it locally in `.env` (copy `.env.example` → `.env` and fill in) and in
   Vercel's project env vars (`DATABASE_URL`).
4. Apply the schema:
   ```bash
   psql "$DATABASE_URL" -f db/schema.sql
   ```
5. Seed sample data:
   ```bash
   npm run db:seed
   ```
