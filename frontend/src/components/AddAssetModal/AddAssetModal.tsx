import { useState, type FormEvent } from "react";

import { CryptoSearch } from "../CryptoSearch/CryptoSearch";
import { extractErrorMessage } from "../../services/api";
import type { CoinSearchResult } from "../../types/crypto";
import type { PortfolioAssetCreatePayload } from "../../types/portfolio";
import "./AddAssetModal.css";

interface AddAssetModalProps {
  onClose: () => void;
  onAdd: (payload: PortfolioAssetCreatePayload) => Promise<void>;
}

type InputMode = "quantity" | "amount";

export function AddAssetModal({ onClose, onAdd }: AddAssetModalProps) {
  const [selectedCoin, setSelectedCoin] = useState<CoinSearchResult | null>(null);
  const [mode, setMode] = useState<InputMode>("quantity");
  const [inputValue, setInputValue] = useState("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleModeChange = (nextMode: InputMode) => {
    setMode(nextMode);
    setInputValue("");
    setError(null);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedCoin) return;

    const numericValue = Number(inputValue);
    if (!Number.isFinite(numericValue) || numericValue <= 0) {
      setError(
        mode === "quantity"
          ? "Informe uma quantidade válida, maior que zero."
          : "Informe um valor investido válido, maior que zero."
      );
      return;
    }

    setIsSubmitting(true);
    setError(null);
    try {
      await onAdd({
        coin_id: selectedCoin.id,
        symbol: selectedCoin.symbol,
        name: selectedCoin.name,
        ...(mode === "quantity" ? { quantity: numericValue } : { invested_amount: numericValue }),
      });
      onClose();
    } catch (err) {
      setError(extractErrorMessage(err));
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="add-asset-modal__overlay" onClick={onClose}>
      <div className="add-asset-modal" onClick={(event) => event.stopPropagation()}>
        <div className="add-asset-modal__header">
          <h2>Adicionar ativo</h2>
          <button type="button" className="add-asset-modal__close" onClick={onClose} aria-label="Fechar">
            ×
          </button>
        </div>

        {!selectedCoin ? (
          <CryptoSearch onSelect={setSelectedCoin} />
        ) : (
          <form className="add-asset-modal__form" onSubmit={handleSubmit}>
            <div className="add-asset-modal__selected">
              {selectedCoin.image && <img src={selectedCoin.image} alt="" width={32} height={32} />}
              <div>
                <strong>{selectedCoin.name}</strong>
                <span>{selectedCoin.symbol.toUpperCase()}</span>
              </div>
              <button type="button" className="add-asset-modal__change" onClick={() => setSelectedCoin(null)}>
                Trocar
              </button>
            </div>

            <div className="add-asset-modal__mode" role="tablist" aria-label="Forma de informar a posição">
              <button
                type="button"
                role="tab"
                aria-selected={mode === "quantity"}
                className={`add-asset-modal__mode-option ${mode === "quantity" ? "is-active" : ""}`}
                onClick={() => handleModeChange("quantity")}
              >
                Quantidade comprada
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={mode === "amount"}
                className={`add-asset-modal__mode-option ${mode === "amount" ? "is-active" : ""}`}
                onClick={() => handleModeChange("amount")}
              >
                Valor investido (R$)
              </button>
            </div>

            <label className="add-asset-modal__field">
              <span>{mode === "quantity" ? `Quantidade de ${selectedCoin.symbol.toUpperCase()}` : "Valor investido (BRL)"}</span>
              <input
                type="number"
                inputMode="decimal"
                step="any"
                min="0"
                placeholder={mode === "quantity" ? "0.015" : "1000"}
                value={inputValue}
                onChange={(event) => setInputValue(event.target.value)}
                required
                autoFocus
              />
            </label>
            <p className="add-asset-modal__hint">
              {mode === "quantity"
                ? "Buscamos a cotação atual e calculamos o valor investido automaticamente."
                : "Buscamos a cotação atual e calculamos quantas unidades esse valor compra."}
            </p>

            {error && <p className="add-asset-modal__error">{error}</p>}

            <button type="submit" className="add-asset-modal__submit" disabled={isSubmitting}>
              {isSubmitting ? "Adicionando..." : "Adicionar ao portfólio"}
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
