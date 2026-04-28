"""
FastAPI application — main entry point.
"""
import os
import logging
import traceback
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response, JSONResponse
from ..db.models import init_db
from ..db.store import ensure_dirs
from .routes import projects, overview, analysis, posts, jobs, topics, upload

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")
logger = logging.getLogger("api")


# Serve built frontend in production (when frontend/dist exists)
FRONTEND_DIR = Path(__file__).parent.parent.parent / "frontend" / "dist"


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    init_db()
    ensure_dirs()
    _recover_stuck_jobs()
    yield
    # Shutdown — nothing to clean up


def _recover_stuck_jobs():
    """Mark any jobs left in active states as failed on server restart."""
    from ..db.models import get_session, ScrapeJob
    active_statuses = ("pending", "discovering", "fetching", "filtering", "scraping", "combining", "running")
    session = get_session()
    try:
        stuck = session.query(ScrapeJob).filter(ScrapeJob.status.in_(active_statuses)).all()
        for job in stuck:
            old_status = job.status
            job.status = "failed"
            job.error_message = f"Server restarted while {old_status} — use Resume to continue"
            # Keep phase so frontend knows which resume action to offer
        if stuck:
            session.commit()
            print(f"[startup] Recovered {len(stuck)} stuck job(s) → failed")
    finally:
        session.close()


app = FastAPI(
    title="Social Sentiment Dashboard",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("CORS_ORIGINS", "http://localhost:5205,http://127.0.0.1:5205,http://localhost:5173,http://127.0.0.1:5173,http://localhost:3000").split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Global exception handler — catches ANY unhandled error in routes ──
@app.exception_handler(Exception)
async def global_exception_handler(request: Request, exc: Exception):
    """Return a JSON error instead of crashing / returning HTML 500."""
    tb = traceback.format_exc()
    logger.error("Unhandled exception on %s %s: %s\n%s", request.method, request.url.path, exc, tb)
    return JSONResponse(
        status_code=500,
        content={"detail": f"Internal server error: {type(exc).__name__}: {exc}"},
    )


# ── Request guard middleware — cleans up DB sessions, logs slow requests ──
@app.middleware("http")
async def request_guard(request: Request, call_next):
    import time
    from ..db.models import remove_session
    start = time.time()
    try:
        response = await call_next(request)
    except Exception as exc:
        # Safety net — should rarely fire since FastAPI handles most errors above
        logger.error("Middleware caught exception on %s: %s", request.url.path, exc)
        return JSONResponse(status_code=500, content={"detail": "Internal server error"})
    finally:
        # Always clean up the thread-local DB session, even on errors
        try:
            remove_session()
        except Exception:
            pass
    elapsed = time.time() - start
    if elapsed > 30 and request.url.path.startswith("/api"):
        logger.warning("Slow request: %s %s took %.1fs", request.method, request.url.path, elapsed)
    return response

app.include_router(projects.router, prefix="/api/projects", tags=["projects"])
app.include_router(overview.router, prefix="/api/overview", tags=["overview"])
app.include_router(analysis.router, prefix="/api/analysis", tags=["analysis"])
app.include_router(posts.router, prefix="/api/posts", tags=["posts"])
app.include_router(jobs.router, prefix="/api/jobs", tags=["jobs"])
app.include_router(topics.router, prefix="/api/topics", tags=["topics"])
app.include_router(upload.router, prefix="/api/upload", tags=["upload"])

from .routes import tags as tags_routes
app.include_router(tags_routes.router, prefix="/api/tags", tags=["tags"])

from .routes import export_html
app.include_router(export_html.router, prefix="/api/export", tags=["export"])


@app.get("/api/health")
def health():
    import time
    uptime = time.time() - _start_time
    # Quick DB connectivity check
    try:
        from ..db.models import get_session
        s = get_session()
        s.execute(__import__('sqlalchemy').text("SELECT 1"))
        db_ok = True
    except Exception:
        db_ok = False
    return {"status": "ok", "db": db_ok, "uptime_s": round(uptime)}


_start_time = __import__('time').time()


if FRONTEND_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIR / "assets")), name="static")

    @app.get("/", response_class=FileResponse)
    def serve_index():
        return FileResponse(
            str(FRONTEND_DIR / "index.html"),
            headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
        )

    # SPA fallback middleware — serves index.html for non-API, non-static requests
    # that don't match any route, instead of a catch-all route that interferes
    # with FastAPI's redirect_slashes behavior.
    @app.middleware("http")
    async def spa_fallback(request: Request, call_next):
        response: Response = await call_next(request)
        path = request.url.path
        # If no API/static route matched (404) and it's not an /api or /assets path,
        # serve the SPA index.html
        if response.status_code == 404 and not path.startswith(("/api", "/assets")):
            return FileResponse(
                str(FRONTEND_DIR / "index.html"),
                headers={"Cache-Control": "no-cache, no-store, must-revalidate"},
            )
        return response
