import { display } from './display.ts';

/** Amounts travel as whole cents. */
export function formatMoney(cents: number) {
  return `${cents < 0 ? '−' : ''}${display().currencySymbol}${(Math.abs(cents) / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function signedMoney(cents: number) {
  return cents > 0 ? `+${formatMoney(cents)}` : formatMoney(cents);
}

/** Reads "1.50", "1,50" and "1,250.00". Anything unclear is 0, which no form accepts. */
export function parseMoney(value: string) {
  let text = value.trim();
  if (/^-?\d*,\d{1,2}$/.test(text)) text = text.replace(',', '.');
  else if (/^-?\d{1,3}(,\d{3})+(\.\d*)?$/.test(text)) text = text.replaceAll(',', '');
  return /^-?(\d+\.?\d*|\.\d+)$/.test(text) ? Math.round(Number(text) * 100) : 0;
}
