import { formatCurrency, formatPercent } from "../../utils/format";
import type { PortfolioSummary } from "../../types/portfolio";
import "./PortfolioCard.css";

interface PortfolioCardProps {
  summary: PortfolioSummary;
}

export function PortfolioCard({ summary }: PortfolioCardProps) {
  const isPositive = summary.total_profit_loss >= 0;

  return (
    <section className="portfolio-card">
      <h1 className="portfolio-card__title">Meu Portfólio</h1>
      <div className="portfolio-card__grid">
        <div className="portfolio-card__metric">
          <span className="portfolio-card__label">Valor atual</span>
          <span className="portfolio-card__value">{formatCurrency(summary.total_current_value)}</span>
        </div>
        <div className="portfolio-card__metric">
          <span className="portfolio-card__label">Total investido</span>
          <span className="portfolio-card__value">{formatCurrency(summary.total_invested)}</span>
        </div>
        <div className="portfolio-card__metric">
          <span className="portfolio-card__label">Lucro / Prejuízo</span>
          <span className={`portfolio-card__value ${isPositive ? "is-positive" : "is-negative"}`}>
            {isPositive ? "+" : ""}
            {formatCurrency(summary.total_profit_loss)}
            <small>{formatPercent(summary.total_profit_loss_percent)}</small>
          </span>
        </div>
      </div>
    </section>
  );
}
