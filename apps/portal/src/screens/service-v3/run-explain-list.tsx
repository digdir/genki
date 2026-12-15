import { Link } from '@digdir/designsystemet-react';
import type { ExplainLine } from './run-explain';

export const ExplainList = ({ lines, label }: { lines: ExplainLine[]; label: string }) => (
  <ol className="v3-run-explain" aria-label={label}>
    {lines.map((line, i) => (
      <li key={`${i}-${line.text}`} data-deciding={line.deciding || undefined}>
        <span className="v3-run-explain-n" aria-hidden="true">
          {i + 1}
        </span>
        <span>
          {line.text}{' '}
          {line.link ? (
            <Link href={line.link.href} className="v3-run-explain-link">
              {line.link.label}
            </Link>
          ) : null}
        </span>
      </li>
    ))}
  </ol>
);
