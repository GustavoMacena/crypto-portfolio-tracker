import { useEffect, useState } from "react";

import { SEARCH_DEBOUNCE_MS } from "../../config/constants";
import { useDebouncedValue } from "../../hooks/useDebouncedValue";
import { extractErrorMessage } from "../../services/api";
import { searchCoins } from "../../services/cryptoService";
import type { CoinSearchResult } from "../../types/crypto";
import "./CryptoSearch.css";

interface CryptoSearchProps {
  onSelect: (coin: CoinSearchResult) => void;
}

export function CryptoSearch({ onSelect }: CryptoSearchProps) {
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<CoinSearchResult[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const debouncedQuery = useDebouncedValue(query, SEARCH_DEBOUNCE_MS);

  useEffect(() => {
    const trimmed = debouncedQuery.trim();
    if (!trimmed) {
      setResults([]);
      setError(null);
      return;
    }

    let cancelled = false;
    setIsLoading(true);
    setError(null);

    searchCoins(trimmed)
      .then((data) => {
        if (!cancelled) setResults(data);
      })
      .catch((err) => {
        if (!cancelled) setError(extractErrorMessage(err));
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [debouncedQuery]);

  return (
    <div className="crypto-search">
      <input
        type="text"
        className="crypto-search__input"
        placeholder="Pesquisar criptomoeda..."
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        autoFocus
      />

      {isLoading && <p className="crypto-search__status">Buscando...</p>}
      {error && <p className="crypto-search__status crypto-search__status--error">{error}</p>}
      {!isLoading && !error && query.trim() && results.length === 0 && (
        <p className="crypto-search__status">Nenhuma criptomoeda encontrada.</p>
      )}

      {results.length > 0 && (
        <ul className="crypto-search__results">
          {results.map((coin) => (
            <li key={coin.id} className="crypto-search__result">
              <div className="crypto-search__result-info">
                {coin.image && <img src={coin.image} alt="" width={28} height={28} />}
                <div>
                  <span className="crypto-search__result-name">{coin.name}</span>
                  <span className="crypto-search__result-symbol">{coin.symbol.toUpperCase()}</span>
                </div>
              </div>
              <button type="button" onClick={() => onSelect(coin)}>
                Selecionar
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
