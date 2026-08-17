import { useState } from "react";

import { formatCurrency, formatPercent, formatQuantity } from "../../utils/format";
import type { PortfolioAssetWithMarketData } from "../../types/portfolio";
import "./AssetTable.css";

interface AssetTableProps {
  assets: PortfolioAssetWithMarketData[];
  onRemove: (assetId: number) => Promise<void>;
}

export function AssetTable({ assets, onRemove }: AssetTableProps) {
  const [removingId, setRemovingId] = useState<number | null>(null);

  if (assets.length === 0) {
    return (
      <div className="asset-table__empty">
        <p>Você ainda não adicionou nenhum ativo.</p>
        <span>Clique em "Adicionar ativo" para começar a acompanhar seu portfólio.</span>
      </div>
    );
  }

  const handleRemove = async (assetId: number) => {
    setRemovingId(assetId);
    try {
      await onRemove(assetId);
    } finally {
      setRemovingId(null);
    }
  };

  return (
    <div className="asset-table__wrapper">
      <table className="asset-table">
        <thead>
          <tr>
            <th>Ativo</th>
            <th>Quantidade</th>
            <th>Preço atual</th>
            <th>Valor investido</th>
            <th>Valor atual</th>
            <th>Lucro/Prejuízo</th>
            <th>Variação %</th>
            <th aria-label="Ações" />
          </tr>
        </thead>
        <tbody>
          {assets.map((asset) => {
            const isPositive = (asset.profit_loss ?? 0) >= 0;
            return (
              <tr key={asset.id}>
                <td>
                  <div className="asset-table__asset">
                    <span className="asset-table__asset-name">{asset.name}</span>
                    <span className="asset-table__asset-symbol">{asset.symbol}</span>
                  </div>
                </td>
                <td>{formatQuantity(asset.quantity, asset.symbol)}</td>
                <td>
                  {asset.price_unavailable || asset.current_price === null ? (
                    <span className="asset-table__unavailable">indisponível</span>
                  ) : (
                    formatCurrency(asset.current_price)
                  )}
                </td>
                <td>{formatCurrency(asset.invested_value)}</td>
                <td>
                  {asset.current_value === null ? (
                    <span className="asset-table__unavailable">—</span>
                  ) : (
                    formatCurrency(asset.current_value)
                  )}
                </td>
                <td className={asset.profit_loss === null ? "" : isPositive ? "is-positive" : "is-negative"}>
                  {asset.profit_loss === null
                    ? "—"
                    : `${isPositive ? "+" : ""}${formatCurrency(asset.profit_loss)}`}
                </td>
                <td className={asset.profit_loss_percent === null ? "" : isPositive ? "is-positive" : "is-negative"}>
                  {asset.profit_loss_percent === null ? "—" : formatPercent(asset.profit_loss_percent)}
                </td>
                <td>
                  <button
                    type="button"
                    className="asset-table__remove"
                    onClick={() => handleRemove(asset.id)}
                    disabled={removingId === asset.id}
                  >
                    {removingId === asset.id ? "Removendo..." : "Remover"}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
