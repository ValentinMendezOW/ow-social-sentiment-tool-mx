import { useState } from 'react'
import { FloatButton, Drawer, Typography } from 'antd'
import { QuestionCircleOutlined } from '@ant-design/icons'
import { useLocation } from 'react-router-dom'

const { Title, Paragraph, Text } = Typography

// ── Non-config page help ──
const pageHelp = {
  '/overview': {
    title: 'Data Overview',
    sections: [
      { heading: 'What is this page?', body: 'The Data Overview page gives you a high-level summary of all scraped and analyzed data in the selected project. It shows total posts, sentiment distribution, top subreddits, and recent activity.' },
      { heading: 'How to use it', body: 'Select a project from the header dropdown. The page will automatically display summary statistics. Use the date range filter in the header to narrow the time window.' },
      { heading: 'Tips', body: 'If you see no data, make sure you\'ve run the full pipeline (discover → fetch → filter → scrape → combine) in the Datasets tab, then run an Analysis.' },
    ],
  },
  '/analysis/trends': {
    title: 'Trends',
    sections: [
      { heading: 'What is this page?', body: 'The Trends page shows how post volume, sentiment, and topic mentions change over time. Use it to identify spikes, seasonal patterns, or emerging issues.' },
      { heading: 'How to use it', body: 'Select an analysis run in the header. Charts show weekly/monthly aggregations. Use the topic sidebar to filter by specific topics.' },
    ],
  },
  '/analysis/sentiment': {
    title: 'Sentiment & Rating',
    sections: [
      { heading: 'What is this page?', body: 'Displays sentiment analysis results — overall sentiment distribution, sentiment by subreddit, and individual post sentiment scores.' },
      { heading: 'How to use it', body: 'Select an analysis run. Posts are scored from -1 (very negative) to +1 (very positive). Filter by topic or subreddit to drill into specific areas.' },
    ],
  },
  '/analysis/heatmap': {
    title: 'Heat Map',
    sections: [
      { heading: 'What is this page?', body: 'A heat map visualization showing topic-entity or topic-subreddit sentiment intensity. Hot spots indicate areas with strong positive or negative sentiment.' },
      { heading: 'How to use it', body: 'Select an analysis run. Hover over cells to see exact sentiment scores and post counts. Red = negative sentiment, green = positive.' },
    ],
  },
  '/analysis/comention': {
    title: 'Entity Co-Mention',
    sections: [
      { heading: 'What is this page?', body: 'Shows which entities (companies, products, etc.) are frequently mentioned together in the same threads. The co-mention matrix reveals competitive relationships and brand associations.' },
      { heading: 'How to use it', body: 'Select an analysis run that includes entity analysis. The matrix shows co-occurrence counts. Click a cell to see the actual posts where both entities appear.' },
    ],
  },
  '/analysis/drilldown': {
    title: 'Phrase Co-Mention',
    sections: [
      { heading: 'What is this page?', body: 'Drill into phrase-level co-occurrence patterns. See which specific phrases and keywords appear together across posts.' },
      { heading: 'How to use it', body: 'Select an analysis run. Use the controls to configure minimum co-occurrence thresholds and explore the network graph of related phrases.' },
    ],
  },
  '/analysis/dimensions': {
    title: 'Dimensions',
    sections: [
      { heading: 'What is this page?', body: 'Displays multi-dimensional analysis across topics, entities, and sentiment. Compare different aspects of your data along multiple axes.' },
      { heading: 'How to use it', body: 'Select an analysis run. Configure which dimensions to display (topics, entities, sentiment ranges). The radar/spider chart shows relative strengths.' },
    ],
  },
  '/analysis/entities': {
    title: 'Entities',
    sections: [
      { heading: 'What is this page?', body: 'Shows all entities (companies, products, people, etc.) extracted from posts. Includes entity frequency, sentiment per entity, and entity-topic associations.' },
      { heading: 'How to use it', body: 'Select an analysis run. Browse entities by frequency or sentiment. Click an entity to see all posts mentioning it.' },
    ],
  },
  '/analysis/insights': {
    title: 'Insights',
    sections: [
      { heading: 'What is this page?', body: 'AI-generated insights and summaries across your data. Includes key findings, notable patterns, actionable recommendations, and narrative summaries.' },
      { heading: 'How to use it', body: 'Select an analysis run. Insights are generated during the analysis phase. Review the AI-generated summaries for quick takeaways.' },
    ],
  },
  '/analysis/comparison': {
    title: 'Period Comparison',
    sections: [
      { heading: 'What is this page?', body: 'Compare metrics across two time periods to identify changes in sentiment, topic prevalence, or entity mentions over time.' },
      { heading: 'How to use it', body: 'Select an analysis run and define two date ranges. The page shows side-by-side comparisons with delta indicators for each metric.' },
    ],
  },
  '/analysis/semantic-map': {
    title: 'Semantic Map',
    sections: [
      { heading: 'What is this page?', body: 'A 2D visualization of posts plotted by semantic similarity. Posts that discuss similar topics appear closer together, forming clusters.' },
      { heading: 'How to use it', body: 'Select an analysis run. Zoom and pan to explore clusters. Hover over points to see post titles. Colors indicate topics or sentiment.' },
    ],
  },
  '/posts': {
    title: 'Posts',
    sections: [
      { heading: 'What is this page?', body: 'Browse all scraped posts in the project. Search, filter, and review individual posts with their full content, comments, and analysis results.' },
      { heading: 'How to use it', body: 'Use filters to narrow by subreddit, date, sentiment, or keyword. Click a post to expand its full content and comments. Posts can be tagged or flagged for review.' },
    ],
  },
  '/dashboard': {
    title: 'Pipeline Dashboard',
    sections: [
      { heading: 'What is this page?', body: 'Monitor the status of all scraping and analysis jobs. See which datasets are running, completed, or failed.' },
      { heading: 'How to use it', body: 'The dashboard auto-refreshes. Click on a job to see detailed progress. Use this page to monitor long-running scrape or analysis operations.' },
    ],
  },
}

// ── Config sub-tab help ──
const configTabHelp = {
  projects: {
    title: 'Configuration — Projects',
    sections: [
      { heading: 'What are Projects?', body: 'Projects are top-level containers that group datasets, analyses, and tags together. Think of a project as a research topic or client engagement.' },
      { heading: 'Creating a project', body: 'Enter a name and optional description, then click Create. The name appears in the header dropdown for quick switching.' },
      { heading: 'Project settings', body: 'Each project can have Aspect Categories — a list of topics/themes that guide the LLM when filtering and analyzing posts. These serve as default topics when you run filters.' },
      { heading: 'Tips', body: 'You must select a project before you can create datasets, run analysis, or do anything else. Use the project selector in the header to switch between projects.' },
    ],
  },
  datasets: {
    title: 'Configuration — Datasets',
    sections: [
      { heading: 'What are Datasets?', body: 'A dataset is a collection of Reddit threads gathered through a pipeline of phases: Discover → Fetch → Filter → Scrape → Combine. Each dataset targets specific subreddits and/or search queries.' },
      { heading: 'Creating a dataset', body: 'Click "New" in the sidebar. Specify subreddits (e.g. personalfinance, CreditCards) and/or search queries (e.g. "Wells Fargo complaint"). You can toggle bulk mode to paste multiple entries separated by semicolons. Configure sorting, time range, and limits, then click "Create & Start Discovery".' },
      { heading: 'The pipeline', body: 'Each dataset goes through 5 phases:\n\n• Discover — finds thread URLs from Reddit search/listing. Click the Discover step in the stepper to view discovery progress and settings.\n• Fetch — downloads post content for each discovered URL.\n• Filter — uses LLM or keyword matching to keep only relevant threads.\n• Scrape — downloads full comment trees for filtered threads.\n• Combine — loads final data into the database for analysis.' },
      { heading: 'Navigating phases', body: 'Click any step in the pipeline stepper to view that phase\'s content, settings, and actions. Each phase shows only the buttons relevant to that step.' },
      { heading: 'Dataset metadata', body: 'The meta bar at the top lets you set a Nickname (displayed in the sidebar), a default Entity (e.g. "Wells Fargo") and Geography (e.g. "US") that carry through to analysis.' },
      { heading: 'Incremental updates', body: 'The Incremental Update panel below the pipeline lets you add new subreddits/queries to an existing dataset and discover only the new sources. Use "Run Incremental Phases" to process only newly discovered items without re-running the entire pipeline.' },
    ],
  },
  tags: {
    title: 'Configuration — Tags',
    sections: [
      { heading: 'What are Tags?', body: 'Tags let you classify threads post-hoc using LLM prompts, keyword/regex matching, or a hybrid of both. Tags are separate from the pipeline — you can tag threads after they\'re in the database.' },
      { heading: 'Tag methods', body: '• LLM — sends thread text to the language model with your prompt\n• Keyword — matches regex patterns against thread text (fast, no API cost)\n• Pre-screen — regex first, then LLM only on regex matches (reduces LLM calls)\n• Supplemental — LLM first on regex misses, merges with regex hits\n• Both — runs regex on all, then LLM on all, combines results' },
      { heading: 'Creating a tag', body: 'Enter a tag name, choose a method, and provide a prompt and/or keyword patterns. Select which datasets to scope the tagging to. Click Create & Run to start.' },
      { heading: 'Thread text parameters', body: 'Expand the "Thread Text Parameters" section to control how much text is sent to the LLM per thread: max body characters, max comments, max characters per comment, and total character limit.' },
      { heading: 'Tips', body: 'Keywords use Python regex syntax. Separate multiple patterns with commas. For hybrid modes, keywords and the LLM prompt work together to classify threads.' },
    ],
  },
  analysis: {
    title: 'Configuration — Analysis',
    sections: [
      { heading: 'What is Analysis?', body: 'Analysis runs sentiment scoring, entity extraction, topic modeling, and narrative generation on the posts stored in your database. Results feed all the visualization pages (Trends, Heatmap, etc.).' },
      { heading: 'Running an analysis', body: 'Select which datasets/jobs to include, choose which analysis steps to run (sentiment, entities, topics, insights), and click Run. Long analyses run in the background.' },
      { heading: 'Analysis runs', body: 'Each run is saved with a unique ID. You can select different runs in the header dropdown to compare results. Old runs are preserved.' },
    ],
  },
  meta: {
    title: 'Configuration — Meta-Analysis',
    sections: [
      { heading: 'What is Meta-Analysis?', body: 'After running the main analysis pipeline (sentiment, topics, dimensions, etc.), this page lets you run additional enrichment passes over the results using LLM or data-matching techniques. All results are saved alongside originals — nothing is overwritten.' },
      { heading: 'Getting Started', body: 'Select a completed analysis run from the dropdown at the top of the tab. Cards that are greyed out require data from analysis steps that were not run (e.g., dimension cards need the "topics" step; entity cards need "sentiment"). The red tag on each card tells you what\'s missing.' },
      { heading: 'Recommended Order', body: '1. Data Quality → Scan — check for broken results first. Fix any content-filtered or malformed rows.\n2. Backfill Dates — patches missing dates on older results. No LLM cost.\n3. Tag Consolidation — merges near-duplicate topic tags into clean categories (4-step flow).\n4. Entity Name Consolidation — merges variant entity spellings ("WF" → "Wells Fargo") into canonical names.\n5. Dimension Consolidation — maps LLM-generated dimension names to your canonical list.\n6. Keyword Cleanup — removes filler/stop words from TF-IDF keyword results.\n7. Cross-Thread Summarization — LLM summary of all findings across threads.\n8. Comparison Context — explains why each pairwise comparison winner was chosen.\n9. Sentiment Clustering — groups sentiment findings into thematic clusters (3 modes).\n10. Co-Mention Pairs — LLM comparison of every entity pair that co-occurs in threads.\n11. Dimension Cell Summaries — pre-generates summaries for each dimension × entity cell.\n12. Thread Content Index and Semantic Map — build lookup indexes and embeddings for visualizations.' },
      { heading: 'Tips', body: '• Use Batch Run at the bottom to run multiple steps in sequence instead of clicking each one.\n• Steps with a "no LLM" badge have zero LLM cost (use embeddings or data matching).\n• The pencil icon next to card titles lets you customize the LLM system prompt for that step.\n• Consolidation steps (tags, entities, dimensions) have a 4-step flow: scan frequencies → LLM proposes groups → LLM maps all items → Apply. You can review and re-run each step.\n• Cached results from previous runs load automatically when you select a run.' },
    ],
  },
  upload: {
    title: 'Configuration — Upload Data',
    sections: [
      { heading: 'What is Upload Data?', body: 'Import external data (CSV, JSON) directly into a project without going through the Reddit scraping pipeline. Useful for incorporating data from other platforms or pre-processed datasets.' },
      { heading: 'How to use it', body: 'Select a file format, map columns to the expected fields (title, body, date, etc.), and upload. The data will be added to the selected project\'s database.' },
    ],
  },
}

// ── Pipeline phase-specific help (shown inside Datasets tab) ──
const pipelinePhaseHelp = {
  discover: {
    title: 'Datasets — Discover Phase',
    sections: [
      { heading: 'What is Discovery?', body: 'Discovery searches Reddit to find thread URLs matching your subreddits and queries. It does NOT download full content — it only gathers URLs, titles, scores, and comment counts from Reddit\'s listing/search pages.' },
      { heading: 'How Reddit search works', body: 'The tool scrapes old.reddit.com HTML to find posts. For each source (subreddit listing or search query), it paginates through results (25 posts per page). Reddit\'s search index is incomplete — it does not guarantee returning all posts that exist, especially older ones.' },
      { heading: 'Max posts per query', body: 'Controls how many posts to collect per source. 0 means "no per-query limit" and the tool pages through up to ~1000 results per source. Set to e.g. 500 to cap each source at 500 posts. Reddit often returns fewer results than requested — this is a Reddit limitation, not a bug.' },
      { heading: 'Why did I get fewer results?', body: 'Common reasons for fewer results than expected:\n\n• Reddit\'s search index is incomplete and returns fewer pages than exist\n• Time range filter (e.g. "Past year") narrows the pool\n• Search sort "relevance" may return fewer pages than "new" or "top"\n• Score/comment minimum filters silently skip posts\n• Duplicate URLs across sources are deduped\n• Reddit may return 403/429 errors mid-pagination, causing early termination' },
      { heading: 'Discovery settings', body: '• Max posts/query — cap per source (0 = no limit, uses max ~1000)\n• Time range — how far back to search (all time, year, month, week, day)\n• Search sort — "relevance" (Reddit\'s ranking), "new" (recent first), "top" (highest score), "comments" (most commented)\n• Listing sort — for subreddit listings: "new", "hot", "top", "rising"' },
      { heading: 'Re-discover', body: 'If you got fewer results than expected, try:\n1. Change Time range to "All time"\n2. Change Search sort to "new" (often returns more pages than "relevance")\n3. Increase Max posts/query\n4. Click "Save Settings" then "Re-discover"\n\nRe-discover re-scans all sources from scratch. Existing URLs are preserved (deduped), so only new URLs are added.' },
      { heading: 'Start Discovery / Resume', body: '• Start Discovery — begins the discovery process for a new job\n• Resume Discovery — continues from where it left off (after cancel/failure)\n• Discover (detached) — runs in a separate console window that survives tool restarts' },
    ],
  },
  fetch: {
    title: 'Datasets — Fetch Phase',
    sections: [
      { heading: 'What is Fetch?', body: 'Fetching downloads the actual content of each discovered thread — the post body and a preview of comments. This uses Reddit\'s JSON API (not scraping), which is more reliable but rate-limited.' },
      { heading: 'Fetch options', body: '• Top N — only fetch the N highest-scoring threads (0 = fetch all discovered)\n• Full fetch — download complete content + all comments in one pass (skips the separate scrape phase later, but is slower per thread)' },
      { heading: 'Auto (all steps)', body: 'Runs the entire pipeline (fetch → filter → scrape → combine) in one go. Useful when you don\'t need to review/adjust filtering.' },
      { heading: 'Workers & Rate limit', body: 'Workers controls concurrent downloads (1-10). Rate limit is the minimum delay between requests in seconds. Higher values are safer but slower. Reddit may temporarily block you if you go too fast.' },
      { heading: 'Fetch (detached)', body: 'Launches fetch in a separate console window that continues running even if you close the browser or the tool restarts.' },
    ],
  },
  filter: {
    title: 'Datasets — Filter Phase',
    sections: [
      { heading: 'What is Filter?', body: 'Filtering reviews each fetched thread and decides if it\'s relevant to your research topic. Irrelevant threads are excluded from scraping and analysis, saving time and cost.' },
      { heading: 'Filter modes', body: '• LLM — the language model reads each thread and scores relevance 0-1\n• Keyword — regex pattern matching (fast, no API cost)\n• Combined — both keyword and LLM, threads must pass both' },
      { heading: 'Filter settings', body: '• Topics/Aspects — guide the LLM on what makes a thread relevant. Edit before running the filter.\n• Threshold — LLM relevance score cutoff (0.0–1.0). Lower = more permissive.\n• Keywords — for keyword/combined modes, comma-separated patterns.\n• LLM Prompt — optional custom instructions for the LLM.' },
      { heading: 'Review & Adjust', body: 'After filtering, click "Review & Adjust" to see individual thread decisions. You can flip threads between included/excluded and save changes.' },
      { heading: 'Re-filter (Fresh)', body: 'Archives the current filter results and re-runs from scratch on all fetched items. Useful when you change topics or threshold.' },
      { heading: 'Skip Filter', body: 'Includes ALL fetched threads without filtering. Use this when every discovered thread is relevant.' },
      { heading: 'Ingest for Analysis', body: 'Loads fetched posts into the DB immediately so you can start analysis before completing the full pipeline. Useful for early exploration.' },
      { heading: 'Filter runs history', body: 'Each filter run is tracked. You can load history and restore archived runs to compare results with different settings.' },
    ],
  },
  scrape: {
    title: 'Datasets — Scrape Phase',
    sections: [
      { heading: 'What is Scrape?', body: 'Scraping downloads the complete comment trees for each filtered (relevant) thread. This is the most time-consuming phase because it fetches every comment, including nested replies and "load more" expansions.' },
      { heading: 'Pipeline Tally', body: 'Click "Calculate Snapshot" to see a detailed breakdown: how many threads are discovered, fetched (complete vs incomplete), filtered (in vs out), and scraped. This helps you understand where threads are in the pipeline.' },
      { heading: 'Skip to Combine', body: 'If threads were already fully fetched (using "Full fetch" in the fetch phase), you can skip scraping and go straight to combine.' },
      { heading: 'Retry Failed', body: 'If some threads failed to scrape (e.g. deleted posts, rate limits), this button re-tries only the failed ones.' },
      { heading: 'Workers & Rate limit', body: 'Same as fetch — controls concurrent downloads and request spacing.' },
    ],
  },
  combine: {
    title: 'Datasets — Combine Phase',
    sections: [
      { heading: 'What is Combine?', body: 'Combine reads all scraped JSONL data and inserts it into the project\'s SQLite database. After combining, the data is available for analysis and appears in the Posts page.' },
      { heading: 'When to combine', body: 'Combine after scraping is complete. You can also combine after filtering (skipping scrape) if you used "Full fetch" or just want post bodies without full comment trees.' },
      { heading: 'What happens during combine', body: 'The tool reads the staging JSONL files, deduplicates by URL, and inserts posts + comments into the database. Existing posts are updated (not duplicated).' },
    ],
  },
}

export default function HelpButton({ configTab, pipelinePhaseView } = {}) {
  const [open, setOpen] = useState(false)
  const location = useLocation()
  const path = location.pathname

  // Determine what help to show
  let content = null
  let title = 'Help'

  if (path === '/config' || path.startsWith('/config')) {
    // Config page — show sub-tab-specific or phase-specific help
    if (configTab === 'datasets' && pipelinePhaseView && pipelinePhaseHelp[pipelinePhaseView]) {
      content = pipelinePhaseHelp[pipelinePhaseView]
    } else if (configTab && configTabHelp[configTab]) {
      content = configTabHelp[configTab]
    } else {
      // Fallback: datasets tab help
      content = configTabHelp.datasets
    }
  } else {
    content = pageHelp[path] || pageHelp[Object.keys(pageHelp).find(k => path.startsWith(k))] || null
  }

  if (content) title = `Help: ${content.title}`

  return (
    <>
      <FloatButton
        icon={<QuestionCircleOutlined />}
        tooltip="Help"
        onClick={() => setOpen(true)}
        style={{ right: 24, bottom: 24 }}
      />
      <Drawer
        title={title}
        open={open}
        onClose={() => setOpen(false)}
        width={440}
      >
        {content ? (
          content.sections.map((s, i) => (
            <div key={i} style={{ marginBottom: 16 }}>
              <Title level={5} style={{ marginBottom: 4 }}>{s.heading}</Title>
              <Paragraph style={{ fontSize: 13, color: '#555', whiteSpace: 'pre-line' }}>{s.body}</Paragraph>
            </div>
          ))
        ) : (
          <Paragraph type="secondary">
            No specific help available for this page. Use the sidebar menu to navigate to different sections of the tool.
          </Paragraph>
        )}
        <div style={{ marginTop: 24, padding: '12px 16px', background: '#fafafa', borderRadius: 6, border: '1px solid #f0f0f0' }}>
          <Text strong style={{ fontSize: 12, display: 'block', marginBottom: 4 }}>General Workflow</Text>
          <Paragraph style={{ fontSize: 12, marginBottom: 0, color: '#666' }}>
            1. <b>Create a project</b> in Configuration → Projects{'\n'}
            2. <b>Add a dataset</b> in Datasets tab (specify subreddits/queries){'\n'}
            3. <b>Run the pipeline</b>: Discover → Fetch → Filter → Scrape → Combine{'\n'}
            4. <b>Tag threads</b> in Tags tab (optional, for filtering){'\n'}
            5. <b>Run analysis</b> in Analysis tab{'\n'}
            6. <b>Explore results</b> in the analysis pages (Trends, Sentiment, etc.)
          </Paragraph>
        </div>
      </Drawer>
    </>
  )
}
