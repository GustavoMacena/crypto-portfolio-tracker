from pydantic import BaseModel


class CoinSearchResult(BaseModel):
    id: str
    name: str
    symbol: str
    image: str | None = None


class CoinPrice(BaseModel):
    usd: float
    brl: float


# Mapping of coin_id -> price info, e.g. {"bitcoin": {"usd": 65000, "brl": 350000}}
CoinPriceMap = dict[str, CoinPrice]
