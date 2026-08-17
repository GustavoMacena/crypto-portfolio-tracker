import { api } from "./api";
import type { CoinPriceMap, CoinSearchResult } from "../types/crypto";

export async function searchCoins(query: string): Promise<CoinSearchResult[]> {
  const response = await api.get<CoinSearchResult[]>("/api/crypto/search", {
    params: { query },
  });
  return response.data;
}

export async function fetchPrices(coinIds: string[]): Promise<CoinPriceMap> {
  const response = await api.get<CoinPriceMap>("/api/crypto/prices", {
    params: { ids: coinIds.join(",") },
  });
  return response.data;
}
