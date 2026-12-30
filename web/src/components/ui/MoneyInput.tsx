import type { InputHTMLAttributes } from 'react';

/** Takes "1.50" and "1,50". A number field would drop the comma and give 150. */
export function MoneyInput(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} type="text" inputMode="decimal" autoComplete="off" />;
}
