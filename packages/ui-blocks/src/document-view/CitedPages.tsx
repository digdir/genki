import { Paragraph } from '@digdir/designsystemet-react';
import { useEffect, useRef, useState } from 'react';
import type { CitedPage, CitedPlaces } from './cited-boxes.js';
import { useT } from './i18n.js';
import { openPdf } from './pdfjs.js';
import type { SourceTarget } from '../sources/types.js';

export interface CitedPagesProps {
  /** The PDF's address, without a fragment. */
  url: string;
  title: string;
  places: CitedPlaces;
  /** The footnote followed: the view scrolls to its box once, also when the sources are read anew. */
  target: SourceTarget | undefined;
  /** Kept but not shown, while the reader looks at the whole PDF. */
  hidden: boolean;
  /** Every page is drawn. */
  onReady: () => void;
  /** The file or a page of it cannot be drawn: the host shows the browser's viewer instead. */
  onFail: () => void;
  /** The drawn pages are gone, so they must be drawn anew to be shown again. */
  onGone: () => void;
}

const percent = (fraction: number) => `${fraction * 100}%`;

/** Room for a page before its width is known, so its first drawing is sharp. */
const widthWithoutLayout = 800;

const Page = ({ title, page, boxes }: CitedPage & { title: string }) => {
  const t = useT();
  return (
    <div className="uib-document-view-sheet" data-color-scheme="light">
      <canvas
        data-page={page}
        role="img"
        aria-label={t('documentView.pageImage', { page, title })}
      />
      {boxes.map(({ box: [x0, y0, x1, y1], text }, i) => (
        <div
          key={i}
          className="uib-document-view-box"
          style={{
            left: percent(x0),
            top: percent(y0),
            width: percent(x1 - x0),
            height: percent(y1 - y0),
          }}
        >
          <span className="ds-sr-only">{text}</span>
        </div>
      ))}
    </div>
  );
};

/** The cited pages of a PDF, drawn by genki, with a box round each cited part (ADR 0095). */
export const CitedPages = ({
  url,
  title,
  places,
  target,
  hidden,
  onReady,
  onFail,
  onGone,
}: CitedPagesProps) => {
  const t = useT();
  const area = useRef<HTMLDivElement>(null);
  const told = useRef({ onReady, onFail, onGone });
  told.current = { onReady, onFail, onGone };
  const [drawn, setDrawn] = useState<string>();
  const { pages } = places;
  const key = `${url}\n${pages.map((p) => p.page).join(',')}`;
  const ready = drawn === key;

  useEffect(() => {
    let left = false;
    let close = () => {};
    const draw = async () => {
      const pdf = await openPdf(url);
      close = pdf.close;
      if (left) return pdf.close();
      const canvases = [...(area.current?.querySelectorAll('canvas') ?? [])];
      const width = (area.current?.clientWidth || widthWithoutLayout) * (devicePixelRatio || 1);
      for (const canvas of canvases) {
        await pdf.draw(Number(canvas.dataset.page), canvas, width);
        if (left) return;
      }
      setDrawn(key);
      told.current.onReady();
    };
    draw().catch(() => {
      if (!left) told.current.onFail();
    });
    return () => {
      left = true;
      close();
      told.current.onGone();
    };
  }, [key]);

  // First inside the area, then what is round it, only as far as a low window needs.
  useEffect(() => {
    const scroller = area.current;
    const box = scroller?.querySelector('.uib-document-view-box');
    if (!ready || !scroller || !box) return;
    const above = box.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    scroller.scrollTop += above - scroller.clientHeight / 4;
    box.scrollIntoView?.({ block: 'nearest' });
  }, [ready, target]);

  return (
    <div className="uib-document-view-cited-pages" hidden={hidden}>
      {ready ? null : (
        <Paragraph data-size="sm" className="uib-document-view-file-note">
          {t('documentView.fileLoading')}
        </Paragraph>
      )}
      <Paragraph data-size="xs" className="uib-document-view-selected" hidden={!ready}>
        {t(places.marks === 'cited' ? 'documentView.boxCited' : 'documentView.boxExcerpt')}
      </Paragraph>
      <div
        ref={area}
        className="uib-document-view-pages ds-focus"
        role="group"
        aria-label={t('documentView.citedPages', { title })}
        aria-busy={ready ? undefined : true}
        data-ready={ready || undefined}
        tabIndex={ready ? 0 : -1}
      >
        {pages.map((page) => (
          <div key={page.page}>
            {pages.length > 1 ? (
              <Paragraph data-size="xs" className="uib-document-view-page">
                {t('documentView.sheet', { page: page.page })}
              </Paragraph>
            ) : null}
            <Page title={title} {...page} />
          </div>
        ))}
      </div>
    </div>
  );
};
