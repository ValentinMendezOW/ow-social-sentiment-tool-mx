"""
FastAPI application — main entry point.
"""
import os
import logging
from contextlib import asynccontextmanager
from pathlib import Path
from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from fastapi.responses import FileResponse, Response
from ..db.models import init_db
from ..db.store import ensure_dirs
from .routes import projects, overview, analysis, posts, jobs, topics, upload

logging.basicConfig(level=logging.INFO, format="%(asctime)s [%(levelname)s] %(name)s: %(message)s")


# Serve built frontend in production (when frontend/dist exists)
FRONTEND_DIR = Path(__file__).parent.parent.parent / "frontend" / "dist"


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Startup
    init_db()
    ensure_dirs()
    yield
    # Shutdown — nothing to clean up


app = FastAPI(
    title="Social Sentiment Dashboard",
    version="0.1.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=os.environ.get("CORS_ORIGINS", "http://localhost:5205,http://localhost:5173,http://localhost:3000").split(","),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(projects.router, prefix="/api/projects", tags=["projects"])
app.include_router(overview.router, prefix="/api/overview", tags=["overview"])
app.include_router(analysis.router, prefix="/api/analysis", tags=["analysis"])
app.include_router(posts.router, prefix="/api/posts", tags=["posts"])
app.include_router(jobs.router, prefix="/api/jobs", tags=["jobs"])
app.include_router(topics.router, prefix="/api/topics", tags=["topics"])
app.include_router(upload.router, prefix="/api/upload", tags=["upload"])


@app.get("/api/health")
def health():
    return {"status": "ok"}


if FRONTEND_DIR.exists():
    app.mount("/assets", StaticFiles(directory=str(FRONTEND_DIR / "assets")), name="static")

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
            return FileResponse(str(FRONTEND_DIR / "index.html"))
        return response
