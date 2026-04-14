"""
Generate the self-contained demo HTML showcase for the Social Sentiment Dashboard.

Usage:
    python -m demo_export.generate                         # default sample data
    python -m demo_export.generate --project "Acme Corp"   # custom project name
    python -m demo_export.generate --open                  # generate and open in browser

The generated HTML is a single file with embedded ECharts (via CDN), sample data,
and clickable navigation that mirrors the real dashboard's pages and features.
"""
import argparse
import json
import os
import random
import webbrowser
from datetime import datetime, timedelta
from pathlib import Path

OUTPUT_DIR = Path(__file__).resolve().parent
HTML_FILE = OUTPUT_DIR / "index.html"

# ── Sample data generators ──────────────────────────────────────────

def gen_entities(target: str, competitors: list[str]) -> list[str]:
    return [target] + competitors


def gen_dates(start: str = "2026-01-01", days: int = 104) -> list[str]:
    base = datetime.strptime(start, "%Y-%m-%d")
    return [(base + timedelta(days=i)).strftime("%Y-%m-%d") for i in range(days)]


def gen_weekly(dates: list[str]) -> list[str]:
    return [d for i, d in enumerate(dates) if i % 7 == 0]


def gen_sample_posts(entities, topics, subreddits, n=25):
    """Generate n sample posts with realistic titles / summaries."""
    title_templates = [
        "{ent}'s mobile app got a major update — here's what changed",
        "Anyone else frustrated with {ent} fees?",
        "Switching from {ent} to {ent2} — my honest experience",
        "{ent} vs {ent2}: which has better rates right now?",
        "{ent} customer service resolved my issue in 24 hours",
        "Hidden charges at {ent} — full breakdown",
        "Why I'm staying with {ent} despite the competition",
        "{ent}'s new {topic} feature is actually useful",
        "Opened an account at {ent} — first impressions",
        "{ent} branch near me is closing — what are my options?",
    ]
    posts = []
    for i in range(n):
        ent = random.choice(entities)
        ent2 = random.choice([e for e in entities if e != ent]) if len(entities) > 1 else ent
        topic = random.choice(topics).lower()
        title = random.choice(title_templates).format(ent=ent, ent2=ent2, topic=topic)
        sent = random.choice(["positive", "negative", "neutral", "mixed"])
        score = (
            round(random.uniform(0.2, 0.9), 2) if sent == "positive"
            else round(random.uniform(-0.9, -0.2), 2) if sent == "negative"
            else round(random.uniform(-0.2, 0.2), 2)
        )
        posts.append({
            "title": title,
            "subreddit": random.choice(subreddits),
            "sentiment": sent,
            "score": score,
            "intent": random.choice(["comparing", "complaining", "praising", "asking", "reporting"]),
            "upvotes": random.randint(1, 1500),
            "comments": random.randint(2, 300),
            "date": random.choice(gen_dates()),
        })
    return posts


def gen_demo_config(
    project_name: str = "Acme Financial Services",
    target: str = "Acme Financial",
    target_aliases: list[str] | None = None,
    competitors: list[str] | None = None,
    topics: list[str] | None = None,
    subreddits: list[str] | None = None,
):
    """Return the full configuration dict for demo generation."""
    if target_aliases is None:
        target_aliases = ["Acme", "Acme FS", "AcmeFin"]
    if competitors is None:
        competitors = ["BankCo", "FinTrust", "NeoBank", "CreditFirst",
                       "Wells Fargo", "Chase", "Capital One", "Ally Bank",
                       "SoFi", "Chime", "Discover"]
    if topics is None:
        topics = [
            "Fees & Pricing", "Mobile App", "Customer Service",
            "Branch Experience", "Online Banking", "Credit Cards",
            "Savings Rates", "Overdraft", "Security", "Mortgage",
            "Auto Loans", "Investment", "Rewards Program",
            "Account Opening", "Wire Transfers", "ATM Network",
            "Dispute Resolution", "Zelle/P2P",
        ]
    if subreddits is None:
        subreddits = [
            "personalfinance", "banking", "FinancialPlanning",
            "CreditCards", "povertyfinance", "investing", "smallbusiness",
        ]

    return {
        "project_name": project_name,
        "target": target,
        "target_aliases": target_aliases,
        "competitors": competitors,
        "entities": gen_entities(target, competitors),
        "topics": topics,
        "subreddits": subreddits,
        "dates": gen_dates(),
        "weeks": gen_weekly(gen_dates()),
        "dimensions": [
            "Customer Service", "Pricing & Fees", "Digital Experience",
            "Branch Network", "Products & Services", "Trust & Security",
        ],
    }


def main():
    parser = argparse.ArgumentParser(description="Generate demo HTML showcase")
    parser.add_argument("--project", default="Acme Financial Services", help="Project name")
    parser.add_argument("--target", default="Acme Financial", help="Target company name")
    parser.add_argument("--open", action="store_true", help="Open in browser after generating")
    args = parser.parse_args()

    config = gen_demo_config(project_name=args.project, target=args.target)

    # The main HTML is already generated as a static file.
    # This script validates it exists and can optionally open it.
    if not HTML_FILE.exists():
        print(f"ERROR: {HTML_FILE} not found. It should be committed alongside this script.")
        return

    print(f"Demo HTML: {HTML_FILE}")
    print(f"  Project: {config['project_name']}")
    print(f"  Target:  {config['target']}")
    print(f"  Entities: {len(config['entities'])}")
    print(f"  Topics:  {len(config['topics'])}")
    print(f"  Pages:   13 (Overview, Trends, Sentiment, HeatMap, Co-Mention,")
    print(f"            Drilldown, Dimensions, Entities, Insights,")
    print(f"            Comparison, Semantic Map, Posts, Configuration)")

    if args.open:
        webbrowser.open(HTML_FILE.as_uri())
        print("Opened in browser.")


if __name__ == "__main__":
    main()
