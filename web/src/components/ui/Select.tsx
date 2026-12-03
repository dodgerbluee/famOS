import type { ComponentProps } from 'react';

export function Select({ className = '', children, ...props }: ComponentProps<'select'>) {
  return <select {...props} className={`horizon-select ${className}`}>{children}</select>;
}
