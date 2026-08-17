from sqlalchemy.orm import Session

from app.models.portfolio import PortfolioAsset
from app.models.user import User
from app.schemas.crypto import CoinPrice
from app.schemas.portfolio import PortfolioAssetCreate, PortfolioAssetWithMarketData, PortfolioSummary
from app.services.coingecko_service import CoinGeckoServiceError, coingecko_service


class PortfolioError(Exception):
    """Raised for user-facing portfolio operation failures."""


def list_assets(db: Session, user: User) -> list[PortfolioAsset]:
    return db.query(PortfolioAsset).filter(PortfolioAsset.user_id == user.id).order_by(PortfolioAsset.created_at).all()


async def add_asset(db: Session, user: User, payload: PortfolioAssetCreate) -> PortfolioAsset:
    """Cria o ativo usando a cotação atual da CoinGecko como preço médio.

    O usuário informa quantidade OU valor investido (nunca os dois - garantido
    pelo schema). O campo que falta é derivado da cotação em BRL no momento do
    cadastro, então a posição é sempre registrada "como se comprada agora".
    """
    prices = await coingecko_service.get_prices([payload.coin_id])
    price = prices.get(payload.coin_id)
    if price is None:
        raise PortfolioError("Não foi possível obter a cotação atual desta moeda. Tente novamente.")

    current_price = price.brl
    quantity = payload.quantity if payload.quantity is not None else payload.invested_amount / current_price

    asset = PortfolioAsset(
        user_id=user.id,
        coin_id=payload.coin_id,
        symbol=payload.symbol.upper(),
        name=payload.name,
        quantity=quantity,
        average_buy_price=current_price,
    )
    db.add(asset)
    db.commit()
    db.refresh(asset)
    return asset


def remove_asset(db: Session, user: User, asset_id: int) -> None:
    asset = (
        db.query(PortfolioAsset)
        .filter(PortfolioAsset.id == asset_id, PortfolioAsset.user_id == user.id)
        .first()
    )
    if not asset:
        raise PortfolioError("Ativo não encontrado no seu portfólio.")

    db.delete(asset)
    db.commit()


def _calculate_asset_financials(
    asset: PortfolioAsset, price: CoinPrice | None
) -> PortfolioAssetWithMarketData:
    quantity = float(asset.quantity)
    average_buy_price = float(asset.average_buy_price)
    invested_value = quantity * average_buy_price

    if price is None:
        return PortfolioAssetWithMarketData(
            id=asset.id,
            coin_id=asset.coin_id,
            symbol=asset.symbol,
            name=asset.name,
            quantity=quantity,
            average_buy_price=average_buy_price,
            current_price=None,
            invested_value=invested_value,
            current_value=None,
            profit_loss=None,
            profit_loss_percent=None,
            price_unavailable=True,
        )

    current_price = price.brl
    current_value = quantity * current_price
    profit_loss = current_value - invested_value
    profit_loss_percent = (profit_loss / invested_value * 100) if invested_value > 0 else 0.0

    return PortfolioAssetWithMarketData(
        id=asset.id,
        coin_id=asset.coin_id,
        symbol=asset.symbol,
        name=asset.name,
        quantity=quantity,
        average_buy_price=average_buy_price,
        current_price=current_price,
        invested_value=invested_value,
        current_value=current_value,
        profit_loss=profit_loss,
        profit_loss_percent=profit_loss_percent,
        price_unavailable=False,
    )


async def build_portfolio_summary(db: Session, user: User) -> PortfolioSummary:
    assets = list_assets(db, user)

    prices: dict[str, CoinPrice] = {}
    # Sem ativos, ou com a CoinGecko fora, não há entrada de cache vigente para
    # reportar: o cliente volta a perguntar no intervalo padrão do cache.
    prices_expire_in_seconds = coingecko_service.cache_ttl_seconds
    if assets:
        try:
            prices, prices_expire_in_seconds = await coingecko_service.get_prices_with_ttl(
                [asset.coin_id for asset in assets]
            )
        except CoinGeckoServiceError:
            # Preços indisponíveis não devem quebrar o dashboard - os ativos
            # aparecem com price_unavailable=True e o frontend trata isso.
            prices = {}

    enriched = [_calculate_asset_financials(asset, prices.get(asset.coin_id)) for asset in assets]

    total_current_value = sum(a.current_value for a in enriched if a.current_value is not None)
    total_invested = sum(a.invested_value for a in enriched)
    total_profit_loss = total_current_value - total_invested
    total_profit_loss_percent = (total_profit_loss / total_invested * 100) if total_invested > 0 else 0.0

    return PortfolioSummary(
        total_current_value=total_current_value,
        total_invested=total_invested,
        total_profit_loss=total_profit_loss,
        total_profit_loss_percent=total_profit_loss_percent,
        assets=enriched,
        prices_expire_in_seconds=prices_expire_in_seconds,
    )
