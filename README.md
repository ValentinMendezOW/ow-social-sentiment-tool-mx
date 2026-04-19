# Social Sentiment Dashboard

An end-to-end tool for scraping social media, analyzing sentiment with LLMs, and visualizing results in an interactive dashboard.

## Table of Contents

1. [Overview](#overview)
2. [Architecture](#architecture)
3. [Prerequisites](#prerequisites)
4. [Quick Start](#quick-start)
5. [Installation (Manual)](#installation-manual)
6. [Configuration](#configuration)
7. [Project Structure](#project-structure)
8. [Data Pipeline](#data-pipeline)
9. [CLI Reference](#cli-reference)
10. [API Reference](#api-reference)
11. [Dashboard Pages](#dashboard-pages)
12. [External Data Import](#external-data-import)
13. [Docker Deployment](#docker-deployment)
14. [Troubleshooting](#troubleshooting)

---

## Overview

This tool provides a complete pipeline for competitive social media intelligence:

1. **Scrape** — Discover threads from Reddit (extensible to other sources), filter for relevance with LLM, and fetch full content.
2. **Analyze** — Sentiment/aspect analysis, topic discovery, TF-IDF keywords, and hierarchical summarization via Azure OpenAI.
3. **Visualize** — React dashboard with charts, heatmaps, word clouds, post feeds, and executive summaries.

### Key Features

- 3-phase Reddit scraping (discover → filter → scrape) with checkpoint/resume
- GPT-powered sentiment, aspect, entity, & topic analysis
- Rule-based + LLM-discovered topic taxonomy
- TF-IDF co-mention extraction
- Hierarchical summarization (thread → category → executive)
- Cross-analysis heatmaps
- CLI-first: every operation runs without the dashboard
- Fault-tolerant staging with checkpoint/resume

### Tech Stack

| Layer | Technologies |
|-------|-------------|
| **Frontend** | React 19, Vite 8, Ant Design 6, Apache ECharts, Plotly.js |
| **Backend** | Python 3.13, FastAPI, SQLAlchemy, SQLite |
| **LLM** | Azure OpenAI (GPT-4.1, GPT-4.1-mini, GPT-4.1-nano) |
| **Analysis** | scikit-learn TF-IDF, UMAP embeddings, Pydantic schemas |

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    React Dashboard (:5205)                       │
│   Overview │ Trends │ Sentiment │ Co-Mention │ HeatMap │ Posts   │
└──────────────────────────┬──────────────────────────────────────┘
                           │ /api/*
┌──────────────────────────▼──────────────────────────────────────┐
│                     FastAPI Backend (:8000)                      │
│   /api/projects  /api/overview  /api/analysis  /api/posts       │
│   /api/jobs      /api/topics    /api/tags      /api/export      │
├─────────────────────────────────────────────────────────────────┤
│  SQLite DB       │  Filesystem Store  │  Azure OpenAI │ Reddit  │
│  data/db.sqlite  │  data/raw/         │  GPT-4.1*     │ JSON API│
│                  │  data/staging/     │  GPT-4.1-mini │         │
│                  │  data/summaries/   │  GPT-4.1-nano │         │
└─────────────────────────────────────────────────────────────────┘
```

---

## Prerequisites

| Requirement | Version | Notes |
|------------|---------|-------|
| Python | 3.11+ | Tested with 3.13 |
| Node.js | 18+ | Tested with 22 |
| npm | 9+ | Comes with Node.js |
| Azure OpenAI access | — | API key configured in `src/llm/gpt_config.py` |

**Optional:** Docker & Docker Compose for containerized deployment.

---

## Quick Start

### Option A: Windows Launcher (Recommended)

Double-click `run.bat`. It will:

1. Create a `.venv` and install Python dependencies (if needed)
2. Install frontend `node_modules` (if needed)
3. Start the API server on `:8000` and the frontend dev server on `:5205`
4. Open the browser automatically

### Option B: Docker

```bash
# Create your credentials file first (see Configuration below)
cp src/llm/gpt_config.example.py src/llm/gpt_config.py
# Edit src/llm/gpt_config.py with your Azure OpenAI keys

docker compose up --build -d
# Access at http://localhost:8000
```

---

## Installation (Manual)

### 1. Clone the repository

```bash
git clone <your-repo-url> social_sentiment_tool
cd social_sentiment_tool
```

### 2. Set up the Python backend

```bash
# Create and activate virtual environment
python -m venv .venv

# Windows
.venv\Scripts\activate

# Linux / macOS
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt
```

### 3. Configure LLM credentials

```bash
cp src/llm/gpt_config.example.py src/llm/gpt_config.py
```

Edit `src/llm/gpt_config.py` with your Azure OpenAI endpoint and API key. See [Configuration](#configuration) for details.

### 4. Set up the frontend

```bash
cd frontend
npm install
cd ..
```

### 5. Start the servers

**Terminal 1 — API server:**

```bash
python -m uvicorn src.api.main:app --host 0.0.0.0 --port 8000
```

**Terminal 2 — Frontend dev server:**

```bash
cd frontend
npm run dev
```

### 6. Open the dashboard

Navigate to [http://localhost:5205](http://localhost:5205).

API documentation (Swagger UI) is available at [http://localhost:8000/docs](http://localhost:8000/docs).

---

## Configuration

### LLM Credentials

Edit `src/llm/gpt_config.py` (gitignored) with your Azure OpenAI keys. A template is provided at `src/llm/gpt_config.example.py`.

Each config dict requires these keys:

```python
azure_api = {
    "api_type": "azure",
    "api_base": "https://your-resource.openai.azure.com/",
    "api_version": "2025-01-01-preview",
    "api_key": "YOUR_API_KEY_HERE",
    "deployment": "gpt-4.1",
    "url": "https://your-resource.openai.azure.com/openai/deployments/gpt-4.1/chat/completions?api-version=2025-01-01-preview"
}
```

**Required deployments:**

| Config Variable | Model | Used For |
|----------------|-------|----------|
| `azure_api` | GPT-4.1 | Topic discovery, category synthesis, overall summary |
| `azure_api_mini` | GPT-4.1-mini | Sentiment analysis, topic classification, thread summaries |
| `azure_api_nano` | GPT-4.1-nano | Relevance filtering (cheapest, used in bulk) |
| `azure_word_embedding` | text-embedding-ada-002 | Text embeddings for semantic map |

### Project Configuration

Projects are configured via the dashboard (`/config`) or CLI. Each project defines:

- **Target Company** — the brand being analyzed
- **Target Aliases** — alternate names for the target company
- **Competitors** — competitor names for comparative analysis
- **Competitor Aliases** — alternate names for competitors
- **Aspect Categories** — custom dimensions for sentiment analysis (e.g., `customer_service`, `product`, `pricing`, `brand`)
- **Analysis Guidance** — free-text instructions that contextualize LLM analysis

---

## Project Structure

```
social_sentiment_tool/
├── run.bat                    # Windows launcher (double-click)
├── run_no_reload.bat          # API without hot-reload
├── run_fetch.py               # Detached fetch phase runner
├── run_phase.py               # Detached phase runner (any phase)
├── run_tag.py                 # Detached tagging runner
├── requirements.txt           # Python dependencies
├── Dockerfile                 # Multi-stage Docker build
├── docker-compose.yml         # Production deployment
│
├── src/
│   ├── llm/                   # LLM client utilities
│   │   ├── gpt_config.py     #   Azure OpenAI credentials (GITIGNORED)
│   │   ├── gpt_config.example.py  # Template for credentials
│   │   ├── gpt_tools.py      #   run_gpt(), parallel_run_gpt(), fix_json()
│   │   └── ada_embeddings.py  #  Text embedding utilities
│   │
│   ├── scraping/              # Data collection
│   │   ├── base.py            #   BaseScraper ABC (rate limiting, retries)
│   │   ├── reddit.py          #   RedditScraper (3-phase pipeline)
│   │   └── schemas.py         #   ScrapedPost, ScrapedComment models
│   │
│   ├── analysis/              # Intelligence engine
│   │   ├── sentiment.py       #   GPT sentiment + aspect analysis
│   │   ├── topics.py          #   Rule-based + LLM topic system
│   │   ├── comention.py       #   TF-IDF keyword/phrase extraction
│   │   ├── summarization.py   #   3-level hierarchical summarization
│   │   ├── schemas.py         #   Pydantic models for analysis outputs
│   │   └── pipelines/         #   Modular analysis pipeline framework
│   │
│   ├── db/                    # Database layer
│   │   ├── models.py          #   SQLAlchemy models
│   │   └── store.py           #   Filesystem JSONL manager
│   │
│   ├── api/                   # FastAPI REST API
│   │   ├── main.py            #   App entry + SPA serving
│   │   └── routes/
│   │       ├── projects.py    #   Project CRUD
│   │       ├── overview.py    #   Mentions, volume, keywords, topics
│   │       ├── analysis.py    #   Sentiment, trends, heatmap, summaries
│   │       ├── posts.py       #   Post listing + detail
│   │       ├── jobs.py        #   Scrape job CRUD + pipeline triggers
│   │       ├── topics.py      #   Topic management + classification
│   │       ├── tags.py        #   Tag definitions
│   │       ├── upload.py      #   CSV/JSONL file import
│   │       └── export_html.py #   HTML export of results
│   │
│   └── cli/                   # CLI entry points
│       ├── scrape.py          #   Scraping commands
│       └── analyze.py         #   Analysis commands
│
├── frontend/                  # React dashboard
│   ├── vite.config.js         #   Dev server on :5205, proxy → :8000
│   ├── package.json
│   └── src/
│       ├── App.jsx            #   React Router setup
│       ├── api/client.js      #   Axios client (/api baseURL)
│       ├── components/        #   AppLayout, HelpButton, etc.
│       └── pages/             #   Overview, Trends, Sentiment, etc.
│
└── data/                      # All persistent data (GITIGNORED)
    ├── db.sqlite              #   SQLite database
    ├── raw/reddit/thread/     #   Raw scraped data
    ├── staging/{job_id}/      #   In-progress scrape jobs
    └── summaries/{project_id}/#   Generated summaries
```

---

## Data Pipeline

### Reddit 3-Phase Scraping

```
Phase A: DISCOVER
  Reddit JSON API → list thread URLs + titles + snippets
  Output: data/staging/{job_id}/discovered.jsonl
  Checkpointed per page (resume on failure)

Phase B: FILTER
  Send titles + snippets to GPT-4.1-nano (cheapest model)
  Each thread scored for relevance (parallel, ~8 workers)
  Output: data/staging/{job_id}/filtered.jsonl

Phase C: FULL SCRAPE
  Fetch full post body + recursive comment tree
  Save to data/raw/reddit/thread/{thread_id}/data.jsonl
  Register in SQLite database
```

### Analysis Pipeline

```
Step 1: SENTIMENT & ASPECTS
  GPT-4.1-mini per post → label, score, emotions, aspects, entities,
    intent, key claims, narrative tags
  Parallel batches (max_workers=8), SHA256 caching

Step 2: TF-IDF KEYWORDS
  scikit-learn TfidfVectorizer → top words + 2-3 gram phrases
  Stored in keywords table for aggregation queries

Step 3: TOPIC SYSTEM (dual mode)
  Mode A: GPT-4.1 discovers ≤10 categories from sampled titles
  Mode B: Rule-based with AND/OR/NEAR proximity operators
  GPT-4.1-mini classifies each post into exactly one category

Step 4: HIERARCHICAL SUMMARIZATION
  Level 1: Thread summaries (GPT-4.1-mini) → takeaways, debated points, quotes
  Level 2: Category synthesis (GPT-4.1) → themes, consensus, insights per topic
  Level 3: Overall executive summary (GPT-4.1) → weighted by thread count
```

### Staging & Fault Tolerance

- Each scrape job has a staging folder: `data/staging/{job_id}/`
- Contains `manifest.json` with job config, current phase, and last checkpoint
- If halted mid-run, re-running picks up from the last checkpoint
- Reset via `POST /api/jobs/{id}/reset` or delete the staging folder

---

## CLI Reference

All CLI commands are standalone and do not require the dashboard to be running.

### Scraping Commands

```bash
# Discover threads from a subreddit
python -m src.cli.scrape reddit discover --subreddit <name> --pages <N> [--sort new|hot|top|rising]

# LLM relevance filter on discovered links
python -m src.cli.scrape reddit filter --job-id <ID> --project-id <N>

# Full scrape of filtered threads + comment trees
python -m src.cli.scrape reddit scrape --job-id <ID>

# Run all 3 phases in sequence
python -m src.cli.scrape reddit run --subreddit <name> --pages <N> --project-id <N>

# Import JSONL from external tools
python -m src.cli.scrape reddit import --file <path>

# Register scraped files into the database
python -m src.cli.scrape ingest --job-id <ID>
```

### Analysis Commands

```bash
# Sentiment + aspect analysis
python -m src.cli.analyze sentiment --project-id <N> [--max-posts N] [--batch-size 20]

# TF-IDF keyword extraction
python -m src.cli.analyze keywords

# Auto-discover topic taxonomy from post titles
python -m src.cli.analyze topics discover --project-id <N> [--sample-size 200]

# Classify posts into discovered topics
python -m src.cli.analyze topics classify --project-id <N> [--batch-size 20]

# Apply rule-based topic tags
python -m src.cli.analyze topics tag-rules --project-id <N>

# Summarize individual threads
python -m src.cli.analyze summarize threads --project-id <N> [--max-threads N]

# Synthesize category-level summaries
python -m src.cli.analyze summarize categories --project-id <N>

# Produce executive overall summary
python -m src.cli.analyze summarize overall --project-id <N>

# Run all 3 summarization levels in sequence
python -m src.cli.analyze summarize full --project-id <N> [--max-threads N]
```

### Standalone Phase Runners

```bash
# Run a specific pipeline phase (for long-running or detached execution)
python run_phase.py <job_id> <phase>    # phase: discover, fetch, filter, scrape, combine

# Detached fetch with progress tracking
python run_fetch.py <job_id> [--full] [--top-n N] [--workers 4] [--rate 4.0]

# Run keyword/LLM tagging
python run_tag.py <project_id> <tag_id> [--continue]
```

---

## API Reference

Full interactive docs available at [http://localhost:8000/docs](http://localhost:8000/docs) (Swagger UI).

### Core Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/health` | Health check + DB connectivity |
| GET | `/api/projects/` | List all projects |
| POST | `/api/projects/` | Create a project |
| PUT | `/api/projects/{id}` | Update a project |
| DELETE | `/api/projects/{id}` | Delete a project |

### Overview Endpoints

| Method | Path | Key Params |
|--------|------|------------|
| GET | `/api/overview/mentions` | `keyword`, `source`, `subreddit`, `date_from`, `date_to` |
| GET | `/api/overview/volume-by-source` | `keyword`, `subreddit`, `date_from`, `date_to` |
| GET | `/api/overview/top-words` | `limit`, `keyword`, `subreddit`, `date_from`, `date_to` |
| GET | `/api/overview/top-phrases` | `limit`, `keyword`, `subreddit`, `date_from`, `date_to` |
| GET | `/api/overview/top-topics` | `project_id` (required), `limit`, `keyword`, `date_from`, `date_to` |

### Analysis Endpoints

| Method | Path | Key Params |
|--------|------|------------|
| GET | `/api/analysis/sentiment-distribution` | `project_id` (required) |
| GET | `/api/analysis/sentiment-trend` | `project_id` (required) |
| GET | `/api/analysis/topic-trends` | `project_id` (required) |
| GET | `/api/analysis/top-aspects` | `project_id`, `stance=negative\|positive`, `limit` |
| GET | `/api/analysis/heatmap` | `project_id`, `x_axis`, `y_axis` |
| GET | `/api/analysis/summaries` | `project_id` (required) |
| GET | `/api/analysis/comention` | `project_id` (required) |
| GET | `/api/analysis/entities` | `project_id` (required) |

### Posts & Jobs Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/posts/` | Paginated post listing with filters |
| GET | `/api/posts/{id}` | Full post detail + analysis |
| GET | `/api/jobs/` | List scrape jobs |
| POST | `/api/jobs/` | Create scrape job (starts discovery) |
| POST | `/api/jobs/{id}/filter` | Trigger LLM filter phase |
| POST | `/api/jobs/{id}/scrape` | Trigger full scrape phase |
| POST | `/api/jobs/{id}/run-all` | Run filter → scrape in sequence |
| POST | `/api/jobs/{id}/reset` | Reset a failed job |
| POST | `/api/jobs/analyze` | Trigger analysis pipeline (`project_id`, `steps[]`) |

---

## Dashboard Pages

| Page | Route | Description |
|------|-------|-------------|
| **Overview** | `/overview` | Total mentions, daily timeline, volume by source, word cloud, topic distribution, executive summary |
| **Trends** | `/analysis/trends` | Mentions over time, sentiment trend (dual axis), topic trends (stacked area) |
| **Sentiment** | `/analysis/sentiment` | Stat cards, distribution pie, sentiment trend, top aspects (positive/negative toggle) |
| **Co-Mention** | `/analysis/comention` | 3-column horizontal bars: words, phrases, topics with TF-IDF scores |
| **Heat Map** | `/analysis/heatmap` | Configurable X-axis (words/phrases/topics) × Y-axis (topics/sentiment/subreddit) |
| **Dimensions** | `/analysis/dimensions` | Aspect/category breakdown analysis |
| **Entities** | `/analysis/entities` | Entity sentiment & mention tracking |
| **Insights** | `/analysis/insights` | AI-generated insights summary |
| **Semantic Map** | `/analysis/semantic-map` | UMAP/embedding visualization of posts |
| **Period Comparison** | `/analysis/comparison` | Period-over-period analysis |
| **Posts** | `/posts` | Paginated table with sentiment badges, click-to-expand detail modal |
| **Configuration** | `/config` | Project CRUD, scrape job management, analysis pipeline triggers |

---

## External Data Import

Any tool can produce data for the pipeline as long as it matches the canonical JSONL schema (one JSON object per line):

```json
{
  "source_type": "reddit",
  "source_url": "https://...",
  "source_id": "abc123",
  "scrape_status": "full",
  "title": "Post title here",
  "body": "Full text content...",
  "snippet": "Short preview...",
  "author": "username",
  "source_created_date": "2026-04-05T12:00:00",
  "score": 42,
  "num_comments": 15,
  "subreddit": "personalfinance",
  "market": "US",
  "comments": [
    {
      "comment_id": "c1",
      "parent_id": "abc123",
      "author": "user2",
      "body": "Comment text...",
      "score": 5,
      "depth": 0
    }
  ],
  "metadata": {}
}
```

**Import command:**

```bash
python -m src.cli.scrape reddit import --file my_data.jsonl
```

You can also upload CSV/JSONL files via the dashboard's upload endpoint or `POST /api/upload`.

---

## Docker Deployment

### Build & Run

```bash
# Build the multi-stage image (Node frontend + Python backend)
docker compose build

# Start the service
docker compose up -d

# Access at http://localhost:8000
```

### How It Works

- Single service `app` on port **8000**
- Mounts `./data` as a volume (persists SQLite DB, raw data, summaries)
- Mounts `src/llm/gpt_config.py` read-only (credentials stay on host)
- In production, FastAPI serves the built React SPA directly (no separate Node server)

### Server Deployment (e.g., Azure VM)

```bash
# On a fresh Ubuntu VM
sudo apt update && sudo apt install -y docker.io docker-compose-plugin
git clone <your-repo-url> social_sentiment_tool
cd social_sentiment_tool

# Create credentials file from template
cp src/llm/gpt_config.example.py src/llm/gpt_config.py
nano src/llm/gpt_config.py   # Fill in your Azure OpenAI keys

# Build and run
docker compose up -d --build

# Open port 8000 in your cloud provider's firewall/NSG if needed
```

---

## Troubleshooting

| Problem | Solution |
|---------|----------|
| SSL errors during scraping | Corporate proxy may block HTTPS. The scraper uses `verify=False`. If needed, also set `REQUESTS_CA_BUNDLE=""`. |
| Reddit returns 403 | The tool uses Reddit's JSON API with a custom User-Agent. Reddit may rate-limit; the scraper auto-retries with backoff. |
| Azure OpenAI "must contain 'json'" error | When using `response_format=json_object`, the system prompt must contain the word "json". All prompts in this tool include it. |
| Port 5205 already in use | Edit `frontend/vite.config.js` → change `port: 5205`. Also update CORS in `src/api/main.py`. |
| Frontend shows "No data" | Ensure you've: (1) created a project, (2) run scraping, (3) run ingest, (4) run analysis. Check `/api/health` responds. |
| Analysis takes too long | Use `--max-posts N` to limit batch size. Filtering uses GPT-4.1-nano (cheapest). Sentiment uses GPT-4.1-mini. Summarization uses GPT-4.1 (most expensive). |
| Job stuck in "running" state | The API recovers stuck jobs on restart. Or call `POST /api/jobs/{id}/reset` to reset manually. |

---

**Dashboard:** [http://localhost:5205](http://localhost:5205) &nbsp;|&nbsp; **API Docs:** [http://localhost:8000/docs](http://localhost:8000/docs) &nbsp;|&nbsp; **Health Check:** [http://localhost:8000/api/health](http://localhost:8000/api/health)
