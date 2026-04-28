"""
Co-mention and keyword extraction using TF-IDF.
Keywords are enriched with the post's sentiment context for heatmap net-sentiment.
"""
import logging
import re
import unicodedata
from sklearn.feature_extraction.text import TfidfVectorizer
from ..db.models import get_session, Keyword, RawPost, PostAnalysis

logger = logging.getLogger(__name__)

STOP_WORDS = {
    "a", "al", "algo", "algun", "alguna", "algunas", "alguno", "algunos",
    "alguien", "ante", "antes", "aqui", "asi", "aunque", "banco", "bancos",
    "cada", "como", "con",
    "contra", "cual", "cuando", "de", "del", "desde", "donde", "dos",
    "el", "ella", "ellas", "ellos", "en", "entre", "era", "eres", "es",
    "esa", "esas", "ese", "eso", "esos", "esta", "estan", "estar",
    "este", "esto", "estos", "fue", "ha", "hacer", "hace", "hay", "la",
    "las", "le", "les", "lo", "los", "mas", "me", "mi", "mis", "muy",
    "hola", "mexico", "no", "nos", "o", "para", "pero", "por", "porque",
    "puede", "puedo", "que", "se", "sera", "si", "sin", "sobre", "solo",
    "son", "su", "sus", "te", "tener", "tengo", "todos", "tu", "un",
    "una", "uno", "unos", "y", "ya", "yo",
    "the", "and", "for", "with", "from", "that", "this", "you", "your",
    "are", "was", "were", "have", "has", "had", "but", "not", "in",
}


def extract_keywords(project_id: int = None, max_words: int = 50, max_phrases: int = 30,
                     min_df: int = 2, max_df: float = 0.8, analysis_run_id: int = None,
                     allowed_post_ids: set[int] = None):
    """
    Extract top keywords and phrases from all posts using TF-IDF.
    Stores results in the keywords table with per-post sentiment context.
    """
    session = get_session()

    # Scope posts to project via ScrapeJob
    if project_id:
        from ..db.models import ScrapeJob
        query = (
            session.query(RawPost)
            .join(ScrapeJob, RawPost.scrape_job_id == ScrapeJob.id)
            .filter(ScrapeJob.project_id == project_id)
        )
    else:
        query = session.query(RawPost)
    if allowed_post_ids is not None:
        query = query.filter(RawPost.id.in_(allowed_post_ids))
    posts = query.all()

    if not posts:
        session.close()
        return 0

    # Build a lookup of post_id -> sentiment_label for enrichment
    sentiment_lookup = {}
    if analysis_run_id:
        for pa in session.query(PostAnalysis).filter(PostAnalysis.analysis_run_id == analysis_run_id).all():
            sentiment_lookup[pa.raw_post_id] = pa.sentiment_label
    elif project_id:
        for pa in session.query(PostAnalysis).filter(PostAnalysis.project_id == project_id).all():
            sentiment_lookup[pa.raw_post_id] = pa.sentiment_label

    texts = []
    post_ids = []
    for p in posts:
        text = _clean_text(f"{p.title} {p.snippet}")
        if text.strip():
            texts.append(text)
            post_ids.append(p.id)

    if not texts:
        session.close()
        return 0

    logger.info(f"Running TF-IDF keyword extraction on {len(texts)} posts (no LLM needed)...")

    # Single-word TF-IDF
    word_vec = TfidfVectorizer(
        max_features=max_words, stop_words=sorted(STOP_WORDS),
        min_df=min_df, max_df=max_df, ngram_range=(1, 1)
    )
    word_matrix = word_vec.fit_transform(texts)
    word_names = word_vec.get_feature_names_out()

    # Phrase TF-IDF (2-3 grams)
    phrase_vec = TfidfVectorizer(
        max_features=max_phrases, stop_words=sorted(STOP_WORDS),
        min_df=min_df, max_df=max_df, ngram_range=(2, 3)
    )
    phrase_matrix = phrase_vec.fit_transform(texts)
    phrase_names = phrase_vec.get_feature_names_out()

    # Clear existing keywords for this run (or legacy un-run-scoped keywords for these posts)
    if analysis_run_id:
        session.query(Keyword).filter(
            Keyword.raw_post_id.in_(post_ids),
            Keyword.analysis_run_id == analysis_run_id,
        ).delete(synchronize_session=False)
    else:
        session.query(Keyword).filter(
            Keyword.raw_post_id.in_(post_ids),
            Keyword.analysis_run_id.is_(None),
        ).delete(synchronize_session=False)

    count = 0
    for idx, post_id in enumerate(post_ids):
        sent_ctx = sentiment_lookup.get(post_id, "")
        # Words
        row = word_matrix[idx].toarray()[0]
        for wi, score in enumerate(row):
            if score > 0:
                session.add(Keyword(
                    raw_post_id=post_id, word=word_names[wi],
                    tfidf_score=float(score), is_phrase=False,
                    sentiment_context=sent_ctx,
                    analysis_run_id=analysis_run_id,
                ))
                count += 1

        # Phrases
        row = phrase_matrix[idx].toarray()[0]
        for pi, score in enumerate(row):
            if score > 0:
                session.add(Keyword(
                    raw_post_id=post_id, phrase=phrase_names[pi],
                    tfidf_score=float(score), is_phrase=True,
                    sentiment_context=sent_ctx,
                    analysis_run_id=analysis_run_id,
                ))
                count += 1

    session.commit()
    session.close()
    logger.info(f"Extracted {count} keyword entries across {len(post_ids)} posts.")
    return count


def _clean_text(text: str) -> str:
    """Basic text cleaning for TF-IDF."""
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = re.sub(r"https?://\S+", "", text)
    text = re.sub(r"[^a-zA-Z0-9\s]", " ", text)
    text = re.sub(r"\s+", " ", text)
    return text.strip().lower()
