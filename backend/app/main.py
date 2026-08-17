import logging

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from app.core.config import settings
from app.core.database import Base, engine
from app.routers import auth, crypto, portfolio

logger = logging.getLogger("crypto_portfolio")

app = FastAPI(title="Crypto Portfolio Tracker API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins_list,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(crypto.router)
app.include_router(portfolio.router)


@app.on_event("startup")
def on_startup() -> None:
    # V1 uses simple metadata.create_all instead of migrations for simplicity.
    # A future version should replace this with Alembic (see README Roadmap).
    Base.metadata.create_all(bind=engine)


@app.exception_handler(Exception)
async def unhandled_exception_handler(_request: Request, exc: Exception) -> JSONResponse:
    logger.exception("Unhandled error while processing request", exc_info=exc)
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Ocorreu um erro interno. Tente novamente em instantes."},
    )


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok"}
