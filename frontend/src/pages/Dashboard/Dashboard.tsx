import { useState } from "react";

import { AddAssetModal } from "../../components/AddAssetModal/AddAssetModal";
import { AssetTable } from "../../components/AssetTable/AssetTable";
import { Header } from "../../components/Header/Header";
import { PortfolioCard } from "../../components/PortfolioCard/PortfolioCard";
import { usePortfolio } from "../../hooks/usePortfolio";
import "./Dashboard.css";

export default function Dashboard() {
  const { summary, isLoading, error, addAsset, removeAsset, refetch } = usePortfolio();
  const [isModalOpen, setIsModalOpen] = useState(false);

  return (
    <div className="dashboard">
      <Header />

      <main className="dashboard__content">
        {isLoading && <div className="dashboard__status">Carregando portfólio...</div>}

        {!isLoading && error && (
          <div className="dashboard__status dashboard__status--error">
            <p>{error}</p>
            <button type="button" onClick={() => refetch()}>
              Tentar novamente
            </button>
          </div>
        )}

        {!isLoading && !error && summary && (
          <>
            <PortfolioCard summary={summary} />

            <div className="dashboard__assets-header">
              <h2>Ativos</h2>
              <button type="button" className="dashboard__add-button" onClick={() => setIsModalOpen(true)}>
                + Adicionar ativo
              </button>
            </div>

            <AssetTable assets={summary.assets} onRemove={removeAsset} />
          </>
        )}
      </main>

      {isModalOpen && <AddAssetModal onClose={() => setIsModalOpen(false)} onAdd={addAsset} />}
    </div>
  );
}
