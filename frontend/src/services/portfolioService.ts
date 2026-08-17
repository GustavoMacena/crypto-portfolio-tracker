import { api } from "./api";
import type { PortfolioAsset, PortfolioAssetCreatePayload, PortfolioSummary } from "../types/portfolio";

export async function fetchPortfolio(): Promise<PortfolioSummary> {
  const response = await api.get<PortfolioSummary>("/api/portfolio");
  return response.data;
}

export async function addAsset(payload: PortfolioAssetCreatePayload): Promise<PortfolioAsset> {
  const response = await api.post<PortfolioAsset>("/api/portfolio/assets", payload);
  return response.data;
}

export async function removeAsset(assetId: number): Promise<void> {
  await api.delete(`/api/portfolio/assets/${assetId}`);
}
