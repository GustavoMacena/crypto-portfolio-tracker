export interface PortfolioAsset {
  id: number;
  coin_id: string;
  symbol: string;
  name: string;
  quantity: number;
  average_buy_price: number;
  created_at: string;
  updated_at: string;
}

// O usuário informa quantidade OU valor investido, nunca os dois - o backend
// deriva o campo que falta a partir da cotação atual da CoinGecko.
export type PortfolioAssetCreatePayload = {
  coin_id: string;
  symbol: string;
  name: string;
} & ({ quantity: number; invested_amount?: never } | { invested_amount: number; quantity?: never });

export interface PortfolioAssetWithMarketData {
  id: number;
  coin_id: string;
  symbol: string;
  name: string;
  quantity: number;
  average_buy_price: number;
  current_price: number | null;
  invested_value: number;
  current_value: number | null;
  profit_loss: number | null;
  profit_loss_percent: number | null;
  price_unavailable: boolean;
}

export interface PortfolioSummary {
  total_current_value: number;
  total_invested: number;
  total_profit_loss: number;
  total_profit_loss_percent: number;
  assets: PortfolioAssetWithMarketData[];
  // Em quantos segundos a cotação em cache expira no backend. O usePortfolio
  // agenda a próxima leitura por este valor - ver config/constants.ts.
  prices_expire_in_seconds: number;
}
