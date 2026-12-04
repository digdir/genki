import type { Tx } from '../techniques/text';

export const when = (iso: string, x: Tx) =>
  new Date(iso).toLocaleString(x.en ? 'en-GB' : 'nb-NO', {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
