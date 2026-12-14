'use client';

import { useFormStatus } from 'react-dom';

/**
 * Submit button for the checkout / credit-pack forms. Reads the parent form's
 * pending state (`useFormStatus`) to disable itself and swap its label while the
 * server action runs, preventing a double-submit (double Checkout session).
 */
export function SubmitButton({
  className,
  label,
  pendingLabel,
  disabled = false,
}: {
  className: string;
  label: string;
  pendingLabel: string;
  disabled?: boolean;
}): React.ReactElement {
  const { pending } = useFormStatus();
  return (
    <button type="submit" disabled={disabled || pending} className={className} aria-busy={pending}>
      {pending ? pendingLabel : label}
    </button>
  );
}
