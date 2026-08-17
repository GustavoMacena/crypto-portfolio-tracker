import { useCallback, useEffect, useRef, useState } from "react";

import {
  PRICE_REFRESH_FALLBACK_MS,
  PRICE_REFRESH_GRACE_MS,
  PRICE_REFRESH_MIN_MS,
} from "../config/constants";
import { extractErrorMessage } from "../services/api";
import { addAsset as addAssetRequest, fetchPortfolio, removeAsset as removeAssetRequest } from "../services/portfolioService";
import type { PortfolioAssetCreatePayload, PortfolioSummary } from "../types/portfolio";

interface UsePortfolioResult {
  summary: PortfolioSummary | null;
  isLoading: boolean;
  isRefreshing: boolean;
  error: string | null;
  addAsset: (payload: PortfolioAssetCreatePayload) => Promise<void>;
  removeAsset: (assetId: number) => Promise<void>;
  refetch: () => Promise<void>;
}

/** Quando voltar a perguntar, dado o que o backend informou sobre seu cache. */
function nextRefreshDelayMs(expiresInSeconds: number | undefined): number {
  if (typeof expiresInSeconds !== "number" || !Number.isFinite(expiresInSeconds)) {
    return PRICE_REFRESH_FALLBACK_MS;
  }
  return Math.max(expiresInSeconds * 1000 + PRICE_REFRESH_GRACE_MS, PRICE_REFRESH_MIN_MS);
}

export function usePortfolio(): UsePortfolioResult {
  const [summary, setSummary] = useState<PortfolioSummary | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isFirstLoad = useRef(true);
  const isMounted = useRef(true);
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Quebra a referência circular entre load() e o timer que a reagenda.
  const loadRef = useRef<() => Promise<void>>();

  const load = useCallback(async () => {
    if (isFirstLoad.current) {
      setIsLoading(true);
    } else {
      setIsRefreshing(true);
    }

    let nextDelayMs = PRICE_REFRESH_FALLBACK_MS;

    try {
      const data = await fetchPortfolio();
      setSummary(data);
      setError(null);
      nextDelayMs = nextRefreshDelayMs(data.prices_expire_in_seconds);
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
      isFirstLoad.current = false;

      // O ciclo é reagendado a cada resposta, e não por um setInterval fixo:
      // assim a próxima requisição cai logo depois de o cache do backend
      // expirar - nem antes (devolveria o mesmo preço) nem muito depois.
      if (isMounted.current) {
        if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
        timeoutRef.current = setTimeout(() => void loadRef.current?.(), nextDelayMs);
      }
    }
  }, []);

  useEffect(() => {
    loadRef.current = load;
  }, [load]);

  useEffect(() => {
    isMounted.current = true;
    load();

    return () => {
      isMounted.current = false;
      if (timeoutRef.current !== null) clearTimeout(timeoutRef.current);
    };
  }, [load]);

  const addAsset = useCallback(
    async (payload: PortfolioAssetCreatePayload) => {
      await addAssetRequest(payload);
      await load();
    },
    [load]
  );

  const removeAsset = useCallback(
    async (assetId: number) => {
      await removeAssetRequest(assetId);
      await load();
    },
    [load]
  );

  return { summary, isLoading, isRefreshing, error, addAsset, removeAsset, refetch: load };
}
