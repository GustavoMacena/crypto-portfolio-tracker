"""Integration layer for the CoinGecko public API.

All outbound HTTP calls to CoinGecko live here so routers/controllers never
talk to the external API directly. Responses are normalized into our own
Pydantic schemas and short-lived results are cached to avoid unnecessary
requests when the frontend polls every few seconds.
"""

import httpx

from app.core.config import settings
from app.schemas.crypto import CoinPrice, CoinSearchResult
from app.services.cache import TTLCache

_REQUEST_TIMEOUT_SECONDS = 8.0


class CoinGeckoServiceError(Exception):
    """Raised whenever CoinGecko can't be reached or returns something unusable."""


class CoinGeckoService:
    def __init__(self) -> None:
        self._base_url = settings.coingecko_api_url
        self._cache = TTLCache()
        self._cache_ttl = settings.coingecko_cache_ttl_seconds

    async def search_coins(self, query: str) -> list[CoinSearchResult]:
        query = query.strip()
        if not query:
            return []

        cache_key = f"search:{query.lower()}"
        cached = self._cache.get(cache_key)
        if cached is not None:
            return cached

        data = await self._get("/search", params={"query": query})
        coins = data.get("coins", [])[:20]

        results = [
            CoinSearchResult(
                id=coin["id"],
                name=coin["name"],
                symbol=coin["symbol"],
                image=coin.get("large") or coin.get("thumb"),
            )
            for coin in coins
            if coin.get("id") and coin.get("name") and coin.get("symbol")
        ]

        self._cache.set(cache_key, results, self._cache_ttl)
        return results

    @property
    def cache_ttl_seconds(self) -> float:
        """How long a freshly fetched price stays valid. Exposed so callers can
        fall back to it when there is no cache entry to report a TTL for."""
        return float(self._cache_ttl)

    async def get_prices(self, coin_ids: list[str]) -> dict[str, CoinPrice]:
        prices, _ = await self.get_prices_with_ttl(coin_ids)
        return prices

    async def get_prices_with_ttl(self, coin_ids: list[str]) -> tuple[dict[str, CoinPrice], float]:
        """Preços e por quantos segundos eles ainda valem.

        O segundo elemento existe para que o cliente possa pedir a próxima
        atualização exatamente quando ela passa a fazer diferença, em vez de
        adivinhar um intervalo fixo - ver PortfolioSummary.prices_expire_in_seconds.
        """
        unique_ids = sorted({coin_id.strip() for coin_id in coin_ids if coin_id.strip()})
        if not unique_ids:
            return {}, self.cache_ttl_seconds

        cache_key = f"prices:{','.join(unique_ids)}"
        cached = self._cache.get_with_ttl(cache_key)
        if cached is not None:
            return cached

        data = await self._get(
            "/simple/price",
            params={"ids": ",".join(unique_ids), "vs_currencies": "usd,brl"},
        )

        prices: dict[str, CoinPrice] = {}
        for coin_id, values in data.items():
            if "usd" not in values or "brl" not in values:
                continue
            prices[coin_id] = CoinPrice(usd=values["usd"], brl=values["brl"])

        self._cache.set(cache_key, prices, self._cache_ttl)
        return prices, self.cache_ttl_seconds

    async def _get(self, path: str, params: dict[str, str]) -> dict:
        url = f"{self._base_url}{path}"
        try:
            async with httpx.AsyncClient(timeout=_REQUEST_TIMEOUT_SECONDS) as client:
                response = await client.get(url, params=params)
        except httpx.TimeoutException as exc:
            raise CoinGeckoServiceError("A CoinGecko demorou demais para responder.") from exc
        except httpx.HTTPError as exc:
            raise CoinGeckoServiceError("Não foi possível conectar à CoinGecko.") from exc

        if response.status_code == 429:
            raise CoinGeckoServiceError("Limite de requisições da CoinGecko atingido. Tente novamente em instantes.")
        if response.status_code >= 400:
            raise CoinGeckoServiceError("A CoinGecko retornou um erro inesperado.")

        try:
            return response.json()
        except ValueError as exc:
            raise CoinGeckoServiceError("Resposta inválida recebida da CoinGecko.") from exc


coingecko_service = CoinGeckoService()
