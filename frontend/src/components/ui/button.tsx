import { cva, type VariantProps } from 'class-variance-authority';
import type { ButtonHTMLAttributes } from 'react';
import { cn } from '@/lib/utils';

const buttonVariants = cva(
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg px-4 text-base font-semibold disabled:opacity-50',
  {
    variants: {
      variant: {
        default: 'bg-blue-700 text-white hover:bg-blue-800',
        outline: 'border border-slate-400 bg-white text-slate-900 hover:bg-slate-50',
        pill: 'rounded-full border border-slate-400 bg-white text-slate-900 hover:bg-slate-50',
        pillActive: 'rounded-full border-2 border-slate-900 bg-slate-900 text-white',
        pillOutline: 'rounded-full border-2 border-slate-900 bg-white text-slate-900 hover:bg-slate-50',
      },
    },
    defaultVariants: { variant: 'default' },
  },
);

export interface ButtonProps
  extends ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export function Button({ className, variant, ...props }: ButtonProps) {
  return <button className={cn(buttonVariants({ variant }), className)} {...props} />;
}
