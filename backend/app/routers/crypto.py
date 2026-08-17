from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.dependencies.auth import get_current_user
from app.models.user import User
from app.schemas.crypto import CoinPrice, CoinSearchResult
from app.services.coingecko_service import CoinGeckoServiceError, coingecko_service

router = APIRouter(prefix="/api/crypto", tags=["crypto"])


@router.get("/search", response_model=list[CoinSearchResult])
async def search_coins(
    query: str = Query(min_length=1, max_length=100),
    _current_user: User = Depends(get_current_user),
) -> list[CoinSearchResult]:
    try:
        return await coingecko_service.search_coins(query)
    except CoinGeckoServiceError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc


@router.get("/prices", response_model=dict[str, CoinPrice])
async def get_prices(
    ids: str = Query(min_length=1, description="Comma-separated CoinGecko coin ids"),
    _current_user: User = Depends(get_current_user),
) -> dict[str, CoinPrice]:
    coin_ids = [coin_id for coin_id in ids.split(",") if coin_id.strip()]
    if not coin_ids:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Informe ao menos um ativo.")

    try:
        return await coingecko_service.get_prices(coin_ids)
    except CoinGeckoServiceError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
