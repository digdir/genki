import { Button } from '@digdir/designsystemet-react';
import { CheckmarkIcon, FilesIcon } from '@navikt/aksel-icons';
import { useEffect, useState, type ReactNode } from 'react';
import { Tooltip } from '../tooltip/Tooltip.js';

/** How long the button says the text was copied before it offers to copy again. */
export const CODE_COPIED_MS = 2500;

/** The words on the copy button of a code block: its name and what it says once copied. */
export interface CodeCopy {
  label: string;
  done: string;
}

/** A code block with a button that copies its text as written. */
export const CodeBlock = ({
  text,
  copy,
  children,
}: {
  /** What the button copies: the block's text as written. */
  text: string;
  copy: CodeCopy;
  /** The block's text as drawn, with any search marks. */
  children: ReactNode;
}) => {
  const [copied, setCopied] = useState(0);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(0), CODE_COPIED_MS);
    return () => clearTimeout(timer);
  }, [copied]);
  const put = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied((n) => n + 1);
    } catch {
      // The clipboard refused; the button stays as it was.
    }
  };
  const label = copied ? copy.done : copy.label;
  return (
    <div className="uib-markdown-code">
      <pre>
        <code>{children}</code>
      </pre>
      <Tooltip content={label}>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={label}
          className="uib-markdown-code-copy"
          onClick={() => void put()}
        >
          {copied ? <CheckmarkIcon aria-hidden /> : <FilesIcon aria-hidden />}
        </Button>
      </Tooltip>
    </div>
  );
};
