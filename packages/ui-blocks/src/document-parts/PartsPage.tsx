import { Heading } from '@digdir/designsystemet-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { OpenPdf } from '../document-view/pdfjs.js';
import { Markdown } from '../markdown/Markdown.js';
import { useT, type T } from './i18n.js';
import { colourOf, piecesOf, shareChunk, type Frame, type PieceFrame } from './parts.js';
import type { DocumentPartItem, DocumentPartsUnitItem } from './types.js';

const percent = (fraction: number) => `${fraction * 100}%`;
const placed = ([x0, y0, x1, y1]: [number, number, number, number]) => ({
  left: percent(x0),
  top: percent(y0),
  width: percent(x1 - x0),
  height: percent(y1 - y0),
});
const short = (text: string) => {
  const line = text.replace(/\s+/g, ' ').trim();
  return line.length > 80 ? `${line.slice(0, 80)} …` : line;
};
export const frameText = (frame: Frame) => frame.parts.map((part) => part.text).join('\n');
export const frameName = (t: T, frame: Pick<Frame, 'name' | 'parts'>) => {
  const level = frame.parts[0]?.level;
  const name = t(`documentParts.name_${frame.name}`);
  return typeof level === 'number' ? t('documentParts.typeLevel', { name, level }) : name;
};
const pieceName = (t: T, piece: PieceFrame) => {
  const numbers = piece.positions.map((position) => position + 1);
  const [from = 0] = numbers;
  const to = numbers[numbers.length - 1] ?? from;
  return from === to
    ? t('documentParts.pieceN', { n: from })
    : t('documentParts.piecesN', { from, to });
};

/** The share of a page's width a letter of a name takes, with some to spare. */
const letter = 0.0095;
/** Where a name stands when the margin beside its frame has no room for it. */
const namePlace = (name: string, box: Frame['box']) => {
  if (!box || box[2] + name.length * letter <= 1) return undefined;
  return box[1] < 0.03 ? 'inside' : 'above';
};

interface FramesProps {
  frames: Frame[];
  selected: DocumentPartItem[];
  onSelect: (frame: Frame) => void;
  /** Whether each part's text is drawn in its frame: a PDF's page has it already. */
  text: boolean;
  /** Whether the page scrolls to the chosen part, as when it is chosen from a list. */
  follow: boolean;
}

const FrameItem = ({
  frame,
  selected,
  onSelect,
  text,
  follow,
}: Omit<FramesProps, 'frames'> & { frame: Frame }) => {
  const t = useT();
  const name = t(`documentParts.name_${frame.name}`);
  const keys = new Set(selected.map((part) => part.key));
  const current = frame.parts.some((part) => keys.has(part.key));
  const item = useRef<HTMLLIElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const scrolls = current && follow;
  useEffect(() => {
    if (!scrolls) return;
    item.current?.scrollIntoView?.({ block: 'nearest' });
    // The button in the list goes away with the part it was about.
    button.current?.focus({ preventScroll: true });
  }, [scrolls]);
  return (
    <li
      ref={item}
      className="uib-document-parts-frame"
      data-color={colourOf(frame.name)}
      data-name={frame.name}
      data-current={current || undefined}
      data-name-place={namePlace(name, frame.box)}
      data-mate={shareChunk(selected, frame.parts) || undefined}
      style={frame.box ? placed(frame.box) : undefined}
    >
      {text ? (
        <div className="uib-document-parts-text">
          {frame.name === 'table' ? <Markdown text={frameText(frame)} links={false} /> : frame.text}
        </div>
      ) : null}
      <span className="uib-document-parts-label" aria-hidden="true">
        {name}
      </span>
      {/* ds-ok: the whole frame is the button, over the page it is drawn on; no component is a see-through area. */}
      <button
        ref={button}
        type="button"
        className="uib-document-parts-choose ds-focus"
        aria-pressed={current}
        aria-label={t('documentParts.part', {
          name: frameName(t, frame),
          text: short(frameText(frame)),
        })}
        onClick={() => onSelect(frame)}
      />
    </li>
  );
};

interface PartsPageProps extends Omit<FramesProps, 'text'> {
  title: string;
  unit: DocumentPartsUnitItem;
  /** The open PDF; without it the parts' text is drawn on a blank page. */
  pdf?: OpenPdf | undefined;
  /** Whether a line is drawn round what each chunk holds. */
  pieces: boolean;
  onUndrawable: () => void;
}

/** A page is drawn at least this wide, so it stays sharp when a narrow window is widened. */
const leastDrawn = 1000;

const Canvas = ({
  title,
  page,
  pdf,
  onDrawn,
  onUndrawable,
}: {
  title: string;
  page: number;
  pdf: OpenPdf;
  onDrawn: () => void;
  onUndrawable: () => void;
}) => {
  const t = useT();
  const canvas = useRef<HTMLCanvasElement>(null);
  const told = useRef({ onDrawn, onUndrawable });
  told.current = { onDrawn, onUndrawable };
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let left = false;
    const wide = Math.max(target.parentElement?.clientWidth ?? 0, leastDrawn);
    const width = wide * (devicePixelRatio || 1);
    pdf.draw(page, target, width).then(
      () => {
        if (!left) told.current.onDrawn();
      },
      () => {
        if (!left) told.current.onUndrawable();
      },
    );
    return () => {
      left = true;
      pdf.stop(target);
    };
  }, [pdf, page]);
  return (
    <canvas ref={canvas} role="img" aria-label={t('documentParts.pageImage', { n: page, title })} />
  );
};

/** A4 upright, for a page whose size is not stored. */
const pageShape = 210 / 297;

const Sheet = ({ title, unit, frames, pdf, pieces, onUndrawable, ...choice }: PartsPageProps) => {
  const t = useT();
  const [drawn, setDrawn] = useState<OpenPdf>();
  const ready = !pdf || drawn === pdf;
  const onPage = frames.filter((frame) => frame.box);
  const shape = unit.width && unit.height ? unit.width / unit.height : pageShape;
  return (
    <div
      className="uib-document-parts-sheet"
      data-color-scheme="light"
      data-blank={pdf ? undefined : true}
      data-ready={ready || undefined}
      aria-busy={ready ? undefined : true}
      style={ready && pdf ? undefined : { aspectRatio: shape }}
    >
      {pdf ? (
        <Canvas
          title={title}
          page={unit.unit}
          pdf={pdf}
          onDrawn={() => setDrawn(pdf)}
          onUndrawable={onUndrawable}
        />
      ) : null}
      {ready ? (
        <ul
          className="uib-document-parts-frames"
          aria-label={t('documentParts.partsOnPage', { n: unit.unit })}
        >
          {onPage.map((frame) => (
            <FrameItem key={frame.id} frame={frame} text={!pdf} {...choice} />
          ))}
        </ul>
      ) : null}
      {ready && pieces
        ? piecesOf(onPage).map((piece) =>
            piece.box ? (
              <div
                key={piece.id}
                className="uib-document-parts-piece"
                aria-hidden="true"
                style={placed(piece.box)}
              >
                <span className="uib-document-parts-piece-label">{pieceName(t, piece)}</span>
              </div>
            ) : null,
          )
        : null}
    </div>
  );
};

/** A section's frames in reading order, those of one chunk after another in one list. */
const Flow = ({
  frames,
  pieces,
  label,
  ...choice
}: Omit<FramesProps, 'text'> & { pieces: boolean; label: string }) => {
  const t = useT();
  const groups: { piece?: PieceFrame | undefined; frames: Frame[] }[] = [];
  const all = pieces ? piecesOf(frames) : [];
  for (const frame of frames) {
    const piece = all.find((p) => p.frames.includes(frame));
    const last = groups[groups.length - 1];
    if (last && last.piece === piece) last.frames.push(frame);
    else groups.push({ piece, frames: [frame] });
  }
  return (
    <div className="uib-document-parts-flow">
      {groups.map(({ piece, frames: held }) => (
        <div
          key={held[0]?.id}
          className="uib-document-parts-group"
          data-piece={piece ? true : undefined}
        >
          {piece ? (
            <span className="uib-document-parts-piece-label">{pieceName(t, piece)}</span>
          ) : null}
          <ul className="uib-document-parts-frames" aria-label={label}>
            {held.map((frame) => (
              <FrameItem key={frame.id} frame={frame} text {...choice} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
};

/** One page with a frame round each part, or one section's parts under each other. */
export const PartsPage = (props: PartsPageProps): ReactNode => {
  const t = useT();
  const { unit, frames, pieces, selected, onSelect, follow } = props;
  const choice = { selected, onSelect, pieces, follow };
  if (unit.kind === 'section')
    return <Flow frames={frames} label={t('documentParts.partsInSection')} {...choice} />;
  const unplaced = frames.filter((frame) => !frame.box);
  return (
    <>
      <Sheet key={unit.unit} {...props} />
      {unplaced.length > 0 ? (
        <>
          <Heading level={3} data-size="2xs">
            {t('documentParts.unplaced')}
          </Heading>
          <Flow frames={unplaced} label={t('documentParts.unplaced')} {...choice} />
        </>
      ) : null}
    </>
  );
};
