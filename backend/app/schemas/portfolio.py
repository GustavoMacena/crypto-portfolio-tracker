from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class PortfolioAssetCreate(BaseModel):
    """Entrada para adicionar um ativo.

    O usuário informa OU a quantidade comprada OU o valor investido em BRL,
    nunca os dois - o preço médio é sempre derivado da cotação atual da
    CoinGecko no momento em que o ativo é adicionado (ver portfolio_service.add_asset).
    """

    coin_id: str = Field(min_length=1, max_length=100)
    symbol: str = Field(min_length=1, max_length=20)
    name: str = Field(min_length=1, max_length=120)
    quantity: float | None = None
    invested_amount: float | None = None

    @field_validator("quantity")
    @classmethod
    def quantity_must_be_positive(cls, value: float | None) -> float | None:
        if value is not None and value <= 0:
            raise ValueError("A quantidade deve ser maior que zero.")
        return value

    @field_validator("invested_amount")
    @classmethod
    def invested_amount_must_be_positive(cls, value: float | None) -> float | None:
        if value is not None and value <= 0:
            raise ValueError("O valor investido deve ser maior que zero.")
        return value

    @model_validator(mode="after")
    def exactly_one_input_provided(self) -> "PortfolioAssetCreate":
        provided = [v for v in (self.quantity, self.invested_amount) if v is not None]
        if len(provided) != 1:
            raise ValueError("Informe a quantidade comprada OU o valor investido, não os dois.")
        return self


class PortfolioAssetOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    coin_id: str
    symbol: str
    name: str
    quantity: float
    average_buy_price: float
    created_at: datetime
    updated_at: datetime


class PortfolioAssetWithMarketData(BaseModel):
    """A portfolio asset enriched with live pricing and computed financials."""

    id: int
    coin_id: str
    symbol: str
    name: str
    quantity: float
    average_buy_price: float
    current_price: float | None
    invested_value: float
    current_value: float | None
    profit_loss: float | None
    profit_loss_percent: float | None
    price_unavailable: bool = False


class PortfolioSummary(BaseModel):
    total_current_value: float
    total_invested: float
    total_profit_loss: float
    total_profit_loss_percent: float
    assets: list[PortfolioAssetWithMarketData]

    # Em quantos segundos a cotação usada aqui expira no cache do backend.
    # Antes disso não existe preço novo para buscar, então o dashboard agenda
    # sua próxima leitura por este valor em vez de usar um intervalo fixo.
    prices_expire_in_seconds: float
