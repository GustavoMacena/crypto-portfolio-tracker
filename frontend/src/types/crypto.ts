export interface CoinSearchResult {
  id: string;
  name: string;
  symbol: string;
  image: string | null;
}

export interface CoinPrice {
  usd: number;
  brl: number;
}

export type CoinPriceMap = Record<string, CoinPrice>;
