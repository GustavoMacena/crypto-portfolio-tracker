import { CURRENCY, LOCALE } from "../config/constants";

export function formatCurrency(value: number): string {
  return new Intl.NumberFormat(LOCALE, { style: "currency", currency: CURRENCY }).format(value);
}

export function formatPercent(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

export function formatQuantity(value: number, symbol: string): string {
  return `${value.toLocaleString(LOCALE, { maximumFractionDigits: 8 })} ${symbol.toUpperCase()}`;
}
