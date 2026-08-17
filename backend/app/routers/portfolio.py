from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.core.database import get_db
from app.dependencies.auth import get_current_user
from app.models.user import User
from app.schemas.portfolio import PortfolioAssetCreate, PortfolioAssetOut, PortfolioSummary
from app.services.coingecko_service import CoinGeckoServiceError
from app.services.portfolio_service import (
    PortfolioError,
    add_asset,
    build_portfolio_summary,
    remove_asset,
)

router = APIRouter(prefix="/api/portfolio", tags=["portfolio"])


@router.get("", response_model=PortfolioSummary)
async def get_portfolio(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PortfolioSummary:
    return await build_portfolio_summary(db, current_user)


@router.post("/assets", response_model=PortfolioAssetOut, status_code=status.HTTP_201_CREATED)
async def create_asset(
    payload: PortfolioAssetCreate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PortfolioAssetOut:
    try:
        asset = await add_asset(db, current_user, payload)
    except PortfolioError as exc:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(exc)) from exc
    except CoinGeckoServiceError as exc:
        raise HTTPException(status_code=status.HTTP_503_SERVICE_UNAVAILABLE, detail=str(exc)) from exc
    return PortfolioAssetOut.model_validate(asset)


@router.delete("/assets/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_asset(
    asset_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> None:
    try:
        remove_asset(db, current_user, asset_id)
    except PortfolioError as exc:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail=str(exc)) from exc
