import { Currency } from '../types';

/**
 * Форматує суму в обраній валюті.
 *
 * Раніше сума завжди відкидалась до цілого (Math.floor), тому товари,
 * дешевші за 1 USD/грн, показувались як «0 USD». Тепер показуємо центи
 * й копійки, якщо вони є в ціні, а для цілих сум лишаємо короткий вигляд.
 */
const numberFormatters = new Map<string, Intl.NumberFormat>();

const getNumberFormatter = (currency: Currency, fractionDigits: number): Intl.NumberFormat => {
  const key = `${currency}:${fractionDigits}`;
  let formatter = numberFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat('uk-UA', {
      style: 'currency',
      currency,
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    });
    numberFormatters.set(key, formatter);
  }
  return formatter;
};

export const formatCurrency = (amount: number, currency: Currency): string => {
  const safeAmount = Number.isFinite(amount) ? amount : 0;
  const roundedAmount = Math.round(safeAmount * 100) / 100;
  const fractionDigits = Number.isInteger(roundedAmount) ? 0 : 2;
  return getNumberFormatter(currency, fractionDigits).format(roundedAmount);
};
