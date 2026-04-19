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
      { heading: 'What is this page?', body: 'The Data Overview page gives you a high-level summary of all scraped and analyzed data in the selected project. It is the starting point for understanding your dataset before diving into specific analysis pages.' },
      { heading: 'Charts & panels', body: '• Mentions Timeline — a daily bar chart showing post volume over time. Spikes may indicate news events or product launches.\n• Volume by Source — a donut chart breaking down posts by source (subreddit, search query, etc.).\n• Word Cloud — the most frequent TF-IDF keywords sized by importance. Click a word to filter posts.\n• Topic Distribution — horizontal bars showing the percentage of posts in each discovered topic.\n• Executive Summary — an AI-generated narrative summarizing key themes, sentiment patterns, and notable findings.' },
      { heading: 'Filters', body: 'Use the header controls to filter all charts simultaneously:\n• Project — select which project to view (required).\n• Analysis Run — select which analysis run\'s results to display.\n• Date Range — narrow to a specific time window.\n• Subreddit / Entity — focus on a particular source or company.\n\nAll filters apply across every chart on the page.' },
      { heading: 'Prerequisites', body: 'This page requires:\n1. At least one completed dataset (all 5 pipeline phases done)\n2. At least one completed analysis run\n\nIf you see "No data", go to Configuration → Datasets to check your pipeline status, or Configuration → Analysis to run an analysis.' },
      { heading: 'Tips', body: '• The word cloud uses TF-IDF scoring, not raw frequency — words that are uniquely important to your dataset rank higher than common words.\n• The executive summary is generated during the Summarization step of analysis. If it\'s missing, re-run analysis with summarization enabled.\n• Hover over any chart element for exact counts and percentages.' },
    ],
  },
  '/analysis/trends': {
    title: 'Trends',
    sections: [
      { heading: 'What is this page?', body: 'The Trends page shows how post volume, sentiment, and topic mentions change over time. Use it to identify spikes, seasonal patterns, emerging issues, or shifts in public opinion.' },
      { heading: 'Charts', body: '• Mentions Over Time — bar chart of daily/weekly post counts. Look for spikes that correlate with external events.\n• Sentiment Trend — a dual-axis chart combining post volume (bars) with average sentiment score (line). The line ranges from -1 (very negative) to +1 (very positive).\n• Topic Trends — a stacked area chart showing what percentage of posts fall into each topic over time. Useful for seeing which topics grow or shrink.' },
      { heading: 'How to read it', body: '• A sentiment line dipping below 0 indicates a period of predominantly negative discussion.\n• A sudden spike in one topic area on the stacked chart may indicate a PR event, outage, or product launch.\n• Compare the sentiment line against volume bars — high volume + low sentiment often signals a crisis moment.' },
      { heading: 'Filters', body: 'Use the header to select an analysis run. Use the topic sidebar on the right to toggle specific topics on/off in the charts. Date range filters in the header narrow the time window.' },
      { heading: 'Tips', body: '• If the sentiment line looks flat at 0, you may not have enough posts per time bucket — try switching to weekly aggregation.\n• Topic trends only appear if you ran the "topics" step during analysis.\n• Click on a bar or data point to see the underlying posts for that time period.' },
    ],
  },
  '/analysis/sentiment': {
    title: 'Sentiment & Rating',
    sections: [
      { heading: 'What is this page?', body: 'Displays detailed sentiment analysis results — how people feel about your target company and what specific aspects they praise or criticize.' },
      { heading: 'Panels', body: '• Stat Cards — total analyzed posts, net sentiment score, and counts of positive/negative/neutral/mixed posts.\n• Distribution Pie — visual breakdown of sentiment labels. Hover for percentages.\n• Sentiment Trend — sentiment score over time (same dual-axis chart as Trends page, focused on sentiment).\n• Top Aspects — horizontal bar chart showing which aspects (e.g., customer_service, pricing, product) have the most positive or negative mentions.' },
      { heading: 'Understanding sentiment scores', body: '• Each post is scored from -1.0 (very negative) to +1.0 (very positive) by the LLM.\n• Labels: Positive (score > 0.2), Negative (score < -0.2), Neutral (-0.2 to 0.2), Mixed (conflicting signals).\n• The "Net Sentiment" stat card shows the average score across all posts — a quick health indicator.' },
      { heading: 'Aspect analysis', body: 'Toggle between "Negative aspects" and "Positive aspects" using the button above the bar chart. Aspects are the categories you defined in your project settings (e.g., customer_service, pricing, reliability).\n\n• Each bar shows how many posts mention that aspect with the selected stance.\n• A long "customer_service" bar in the negative view means many people are complaining about customer service.\n• Click a bar to see the actual posts for that aspect + stance combination.' },
      { heading: 'Filters', body: 'Select an analysis run in the header. Use subreddit/entity filters to compare sentiment across different communities or companies.' },
      { heading: 'Tips', body: '• If aspects are empty, check that your project has aspect categories defined (Configuration → Projects → edit project).\n• "Mixed" sentiment means the post contains both positive and negative opinions (e.g., "Great product but terrible support").\n• The LLM provides confidence scores for each aspect — low confidence means the LLM was uncertain about the classification.' },
    ],
  },
  '/analysis/heatmap': {
    title: 'Heat Map',
    sections: [
      { heading: 'What is this page?', body: 'A configurable cross-analysis heatmap that reveals relationships between two dimensions of your data. Use it to find which topics are discussed in which subreddits, or which keywords correlate with specific sentiments.' },
      { heading: 'How to configure', body: 'Use the X-axis and Y-axis dropdowns to choose what to compare:\n• X-axis options: Words (TF-IDF keywords), Phrases (2-3 word phrases), Topics\n• Y-axis options: Topics, Sentiment labels, Subreddits\n\nThe heatmap regenerates when you change axes.' },
      { heading: 'Reading the heatmap', body: '• Each cell shows a count of co-occurrences (e.g., how many posts mention keyword X AND belong to topic Y).\n• Darker/larger cells indicate stronger associations.\n• Hover over any cell to see the exact count.\n• Click a cell to drill down into the matching posts.' },
      { heading: 'Example use cases', body: '• Topics × Subreddits — Which subreddits discuss which topics most? Useful for finding niche communities.\n• Words × Sentiment — Which keywords appear most in negative vs. positive posts? Reveals pain points vs. praise triggers.\n• Phrases × Topics — Which multi-word phrases are associated with each topic?' },
      { heading: 'Prerequisites', body: 'Requires a completed analysis run with at least the sentiment step. Topics require the topics step. Keywords require the keywords step.' },
      { heading: 'Tips', body: '• Start with Topics × Sentiment for a quick view of which topics drive the most negativity.\n• The heatmap only shows the top N items per axis to keep it readable. Adjust the limit slider to show more or fewer items.\n• Export the heatmap as an image by right-clicking the chart.' },
    ],
  },
  '/analysis/comention': {
    title: 'Entity Co-Mention',
    sections: [
      { heading: 'What is this page?', body: 'Shows which entities (companies, products, people) are frequently mentioned together in the same threads. The co-mention analysis reveals competitive relationships, brand associations, and discussion patterns.' },
      { heading: 'Panels', body: '• Words — top TF-IDF single keywords, ranked by importance score.\n• Phrases — top 2-3 word phrases (e.g., "customer service", "interest rate"), ranked by TF-IDF.\n• Topics — topic distribution with post counts.\n\nEach panel shows a horizontal bar chart and a detail table with exact scores and occurrence counts.' },
      { heading: 'Co-mention matrix', body: 'If entity analysis was run, a matrix shows how often pairs of entities appear in the same posts. High co-mention counts indicate:\n• Competitive comparison (e.g., "Chase" + "Wells Fargo" mentioned together)\n• Product ecosystems (e.g., "iPhone" + "Apple" always appear together)\n• Brand confusion or association' },
      { heading: 'How to use it', body: '1. Select an analysis run that includes entity analysis.\n2. Browse the three columns for an overview of what people are talking about.\n3. Click any bar or matrix cell to see the underlying posts.\n4. Use this page to identify unexpected brand associations or competitive battlegrounds.' },
      { heading: 'Tips', body: '• TF-IDF scores prioritize terms that are distinctive to your dataset, not just frequent. Common English words are filtered out.\n• If the matrix is empty, make sure you ran the sentiment/entity step during analysis.\n• Run "Entity Name Consolidation" in Meta-Analysis to merge variant spellings (e.g., "WF" → "Wells Fargo") for cleaner results.' },
    ],
  },
  '/analysis/drilldown': {
    title: 'Phrase Co-Mention',
    sections: [
      { heading: 'What is this page?', body: 'Drill into phrase-level co-occurrence patterns. See which specific phrases and keywords appear together across posts, revealing thematic clusters in the discussion.' },
      { heading: 'How it works', body: 'The tool calculates which phrases co-occur most frequently in the same posts. For example, if "interest rate" and "savings account" consistently appear together, they form a strong co-mention pair.' },
      { heading: 'Controls', body: '• Minimum co-occurrence threshold — filters out weak associations. Start with a low threshold and increase to find only the strongest patterns.\n• Entity filter — focus on phrases that co-occur with a specific entity.\n• The network graph shows phrases as nodes and co-occurrence strength as edges between them.' },
      { heading: 'Use cases', body: '• Identify which product features are discussed together (e.g., "mobile app" + "login issues").\n• Find themes that span multiple topics.\n• Discover unexpected phrase associations that the topic model might miss.' },
      { heading: 'Tips', body: '• Phrases come from the TF-IDF keywords step — run that step during analysis first.\n• The network visualization works best with 20-50 phrases. Too many makes it unreadable; use the threshold to filter.\n• Click a node to highlight its connections and see the matching posts.' },
    ],
  },
  '/analysis/dimensions': {
    title: 'Dimensions',
    sections: [
      { heading: 'What is this page?', body: 'Displays multi-dimensional analysis results — how different aspects/dimensions of your target company compare across entities. This is the competitive analysis view.' },
      { heading: 'What are dimensions?', body: 'Dimensions are the aspect categories you defined in your project (e.g., "Customer Service", "Product Quality", "Pricing", "Digital Experience"). The LLM evaluates each post along these dimensions during sentiment analysis.' },
      { heading: 'Reading the visualization', body: '• Each row is a dimension, each column is an entity (your target company + competitors).\n• Cells show the average sentiment score for that entity on that dimension.\n• Color coding: green = positive sentiment, red = negative, gray = neutral.\n• Bubble size may indicate the number of posts contributing to that score.' },
      { heading: 'How to use it', body: '1. Select an analysis run.\n2. Compare your target company against competitors across each dimension.\n3. Identify dimensions where your company underperforms — these are opportunities.\n4. Click any cell to see the posts that contributed to that score.' },
      { heading: 'Prerequisites', body: '• Aspect categories must be defined in project settings.\n• Analysis must include the sentiment step (which extracts per-aspect sentiment).\n• For cleaner results, run "Dimension Consolidation" in Meta-Analysis to normalize LLM-generated dimension names to your canonical list.' },
      { heading: 'Tips', body: '• Dimensions with very few posts may have unreliable scores — check the post count per cell.\n• Add competitor entities to your project settings to enable the comparative view.\n• Run "Dimension Cell Summaries" in Meta-Analysis to generate per-cell narrative explanations.' },
    ],
  },
  '/analysis/entities': {
    title: 'Entities',
    sections: [
      { heading: 'What is this page?', body: 'Shows all entities (companies, products, people, locations, etc.) extracted from posts by the LLM. Each entity has a frequency count, average sentiment, and role classification.' },
      { heading: 'Entity table', body: '• Name — the canonical entity name (after consolidation, if run).\n• Type — company, product, person, location, concept, etc.\n• Mentions — how many posts reference this entity.\n• Sentiment — the average sentiment score when this entity is discussed.\n• Role — how the entity appears: subject, competitor, comparison, feature, etc.' },
      { heading: 'How to use it', body: '1. Sort by mentions to see the most-discussed entities.\n2. Sort by sentiment to find entities with the most positive or negative perception.\n3. Click an entity to see all posts that mention it.\n4. Compare your target entity\'s sentiment against competitors.' },
      { heading: 'Entity consolidation', body: 'The LLM often extracts the same entity with different spellings (e.g., "Wells Fargo", "WF", "Wells"). Run "Entity Name Consolidation" in Meta-Analysis to merge these into a single canonical entity for accurate counts.' },
      { heading: 'Tips', body: '• The entity list can be long — use the search box to find specific entities.\n• Entities are extracted during the sentiment analysis step. If this page is empty, run analysis with the sentiment step enabled.\n• Role classifications help distinguish when an entity is the subject of discussion vs. just mentioned in passing.' },
    ],
  },
  '/analysis/insights': {
    title: 'Insights',
    sections: [
      { heading: 'What is this page?', body: 'AI-generated insights and narrative summaries across your dataset. This is the "executive briefing" view — designed to be shared with stakeholders who don\'t want to explore charts themselves.' },
      { heading: 'Content', body: '• Executive Summary — a high-level narrative of the key findings across all topics.\n• Category Summaries — per-topic narrative summaries (one for each discovered topic).\n• Thread Summaries — individual thread-level takeaways for the most impactful threads.\n• Key Findings — cross-cutting themes, patterns, and recommendations extracted by the LLM.' },
      { heading: 'How summaries are generated', body: 'The tool uses a 3-level hierarchical summarization approach:\n1. Thread summaries — the LLM reads each thread and extracts key takeaways, debated points, and notable quotes.\n2. Category summaries — thread summaries are grouped by topic, and the LLM synthesizes themes across related threads.\n3. Executive summary — all category summaries are combined into a final narrative weighted by thread count.\n\nThis happens during the "summarization" step of analysis.' },
      { heading: 'Prerequisites', body: 'Summaries require the "summarization" step to be run during analysis. If this page is empty, go to Configuration → Analysis and re-run with summarization enabled.\n\nFor richer cross-thread insights, also run "Cross-Thread Summarization" in Meta-Analysis.' },
      { heading: 'Tips', body: '• Summaries are only as good as the underlying data — more posts generally give better insights.\n• You can customize the summarization prompts by editing the analysis guidance in your project settings.\n• Category summaries link back to their source threads. Click a summary to see the posts behind it.\n• The "Co-Mention Pairs" step in Meta-Analysis adds entity-pair comparisons to the insights.' },
    ],
  },
  '/analysis/comparison': {
    title: 'Period Comparison',
    sections: [
      { heading: 'What is this page?', body: 'Compare analysis metrics across two time periods to identify changes, improvements, or deterioration in sentiment, topic prevalence, and entity mentions.' },
      { heading: 'How to set up', body: '1. Select an analysis run from the header dropdown.\n2. Define Period A (e.g., "last quarter") and Period B (e.g., "this quarter") using the date pickers.\n3. The page automatically calculates deltas for each metric.' },
      { heading: 'What you can compare', body: '• Post volume — did discussion increase or decrease?\n• Sentiment — did overall sentiment improve or worsen?\n• Topic shifts — which topics grew in prevalence vs. declined?\n• Entity sentiment — did perception of specific entities change?\n\nEach comparison shows an absolute value + percentage change with green (↑ improvement) or red (↓ decline) indicators.' },
      { heading: 'Use cases', body: '• Before/after a product launch or PR campaign\n• Quarter-over-quarter trend monitoring\n• Measuring the impact of a crisis or service outage\n• Tracking whether improvement initiatives changed public perception' },
      { heading: 'Prerequisites', body: 'Requires an analysis run with enough posts in both time periods to be meaningful. Short periods with few posts may produce noisy comparisons.' },
      { heading: 'Tips', body: '• For meaningful comparisons, use periods of similar length (e.g., both 30 days).\n• The "Comparison Context" step in Meta-Analysis adds AI-generated explanations for why metrics changed between periods.\n• Export comparison results for stakeholder reports.' },
    ],
  },
  '/analysis/semantic-map': {
    title: 'Semantic Map',
    sections: [
      { heading: 'What is this page?', body: 'A 2D scatter plot visualization where each dot represents a post, positioned by semantic similarity. Posts about similar topics appear close together, forming visible clusters. This reveals the natural structure of your dataset.' },
      { heading: 'How it works', body: '1. Each post\'s text is converted to a vector using text embeddings (Azure OpenAI text-embedding-ada-002).\n2. UMAP dimensionality reduction projects the high-dimensional vectors into a 2D space.\n3. Posts with similar content land near each other on the map.' },
      { heading: 'Interacting with the map', body: '• Zoom — scroll wheel or pinch to zoom into clusters.\n• Pan — click and drag to move around.\n• Hover — see the post title and a snippet.\n• Color — dots are colored by topic or sentiment (use the color toggle).\n• Click — select a post to see its full content in a detail panel.' },
      { heading: 'What to look for', body: '• Tight clusters — groups of posts with very similar content (e.g., all about the same issue).\n• Outliers — isolated dots may be unique posts worth investigating.\n• Color patterns — if clusters are mostly red (negative), they represent problem areas.\n• Overlap — topics that overlap on the map are semantically related, even if categorized differently.' },
      { heading: 'Prerequisites', body: 'Requires the "Thread Content Index" and "Semantic Map" steps to be run in Meta-Analysis. These generate the embeddings and UMAP coordinates used for the visualization.' },
      { heading: 'Tips', body: '• The map works best with 100-5000 posts. Fewer posts may not form clear clusters; many more may become slow to render.\n• If the map looks random with no clusters, try running topic classification first — the topic labels help interpret the clusters.\n• UMAP has inherent randomness — running it again may produce a slightly different layout, but clusters should remain similar.\n• Use the Plotly toolbar (top-right of the chart) to download the map as a PNG image.' },
    ],
  },
  '/posts': {
    title: 'Posts',
    sections: [
      { heading: 'What is this page?', body: 'Browse, search, and review all posts in your project. Each post shows its full content, comments, and analysis results (sentiment, entities, topics, aspects). This is the ground-truth view where you can verify what the analysis pages are summarizing.' },
      { heading: 'Table columns', body: '• Title — the original post title. Click to expand the full post detail.\n• Source — icon indicating where the post came from (Reddit, CSV upload, etc.).\n• Subreddit — which subreddit the post was found in.\n• Score — Reddit upvotes (or equivalent metric).\n• Comments — number of comments on the post.\n• Sentiment — color-coded badge (green = positive, red = negative, gray = neutral, yellow = mixed).\n• Date — when the post was originally created.' },
      { heading: 'Filtering & search', body: '• Keyword search — searches post titles and bodies. Partial matches work.\n• Sentiment filter — show only positive, negative, neutral, or mixed posts.\n• Subreddit filter — narrow to a specific subreddit.\n• Topic filter — show posts classified into a specific topic.\n• Entity filter — show posts that mention a specific entity.\n• Date range — narrow to a specific time window.\n\nFilters combine with AND logic (all conditions must match).' },
      { heading: 'Post detail modal', body: 'Click any post title to open a detail modal showing:\n• Full post body text\n• All comments (nested by depth)\n• Sentiment score and label\n• Extracted entities with their roles and sentiment\n• Aspect analysis results\n• Topic classification\n• Key claims and narrative tags\n• Thread summary (if summarization was run)' },
      { heading: 'Tips', body: '• Use this page to spot-check analysis quality. If the LLM misclassified sentiment on some posts, you can identify patterns and adjust your analysis guidance.\n• The table supports pagination — adjust page size at the bottom for faster browsing.\n• Sort by sentiment score to quickly find the most negative or most positive posts.\n• Posts marked "Mixed" are often the most interesting — they contain nuanced opinions worth reading.' },
    ],
  },
  '/dashboard': {
    title: 'Pipeline Dashboard',
    sections: [
      { heading: 'What is this page?', body: 'A monitoring view showing the status of all scraping and analysis jobs in the current project. Use it to track long-running operations and diagnose failures.' },
      { heading: 'Job states', body: '• Pending — job created but not started.\n• Discovering — actively searching Reddit for thread URLs.\n• Fetching — downloading post content.\n• Filtering — LLM is evaluating thread relevance.\n• Scraping — downloading full comment trees.\n• Combining — inserting data into the database.\n• Done — job completed successfully.\n• Failed — job encountered an error (check logs).' },
      { heading: 'How to use it', body: '1. The dashboard auto-refreshes every few seconds while jobs are running.\n2. Click on a job row to see detailed progress (current phase, items processed, errors).\n3. If a job is stuck in "running" for too long, it may have crashed — use the Reset button or restart the API server.\n4. Failed jobs show error details — common causes are Reddit rate-limiting or LLM API errors.' },
      { heading: 'Tips', body: '• Long scraping jobs can be run "detached" from the Configuration → Datasets tab — these survive browser closes and API restarts.\n• If you need to stop a running job, use the Cancel button. The job can be resumed later from its last checkpoint.\n• For bulk monitoring, this page shows all jobs across all datasets in the project.' },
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
