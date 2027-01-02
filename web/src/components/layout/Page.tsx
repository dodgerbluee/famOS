import type { HTMLAttributes } from 'react';

export function Page({ className, ...props }: HTMLAttributes<HTMLDivElement>) {
  return <div className={`flex min-h-full flex-col gap-[var(--card-gap)] p-[var(--page-gutter)] ${className ?? ''}`} {...props} />;
}
