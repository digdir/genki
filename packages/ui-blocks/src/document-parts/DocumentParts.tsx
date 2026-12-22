import {
  Alert,
  Button,
  Chip,
  Dialog,
  Field,
  Heading,
  Input,
  Label,
  Paragraph,
  Select,
  Spinner,
  ToggleGroup,
} from '@digdir/designsystemet-react';
import { useEffect, useId, useRef, useState } from 'react';
import { useT } from './i18n.js';
import { chunkTotal, framesOf, joined, shareChunk, type Frame } from './parts.js';
import { Legend, PartDetails, WholeDocument, type DocumentFacts } from './PartsDetails.js';
import { PartsPage } from './PartsPage.js';
import type {
  DocumentPartsChunkItem,
  DocumentPartsData,
  DocumentPartsUnitItem,
  PartsPlace,
} from './types.js';
import { usePdf, type BlankReason } from './usePdf.js';

export interface DocumentPartsProps {
  title: string;
  /** What the host knows of the document, for «Hele dokumentet»; a row without a value is left out. */
  facts: DocumentFacts;
  /** The document's fields as they are stored, shown when opened. */
  fields?: Record<string, unknown>;
  /** Reads one page or section of the document's parts. */
  load: (place: PartsPlace, signal?: AbortSignal) => Promise<DocumentPartsData>;
  /** Reads a file's PDF, with the host's login; a refusal may carry the API's `reason`. */
  loadPdf: (file: number, signal: AbortSignal) => Promise<Uint8Array<ArrayBuffer>>;
  /** Says why the parts cannot be read, when the host knows more than that they cannot. */
  explain?: (error: unknown) => string | undefined;
  onClose: () => void;
}

const blankTexts = {
  changed: 'documentParts.pdfChanged',
  'owner-only': 'documentParts.pdfOwnerOnly',
  'not-kept': 'documentParts.pdfNotKept',
  'not-listed': 'documentParts.pdfNotListed',
  'too-large': 'documentParts.pdfTooLarge',
  failed: 'documentParts.pdfFailed',
  undrawable: 'documentParts.pdfUndrawable',
} as const satisfies Record<BlankReason, string>;

type Chosen = Frame & {
  unit: number;
  chunks: DocumentPartsChunkItem[];
  /** Its page has more chunks than were read. */
  chunksCut: boolean;
};
const chosenOn = (unit: DocumentPartsUnitItem, frame: Frame): Chosen => ({
  ...frame,
  unit: unit.unit,
  chunks: unit.chunks,
  chunksCut: unit.chunksCut === true,
});
type Read =
  | { status: 'loading' }
  | { status: 'ready'; data: DocumentPartsData }
  | { status: 'failed'; error: unknown };

/** A document with a frame round each part genki split it into, in a window over the screen. */
export const DocumentParts = ({
  title,
  facts,
  fields,
  load,
  loadPdf,
  explain,
  onClose,
}: DocumentPartsProps) => {
  const t = useT();
  const headingId = useId();
  const pageId = useId();
  const [opener] = useState(() => document.activeElement);
  const [place, setPlace] = useState({ file: 1, unit: 1 });
  const [read, setRead] = useState<Read>({ status: 'loading' });
  /** The last answer, so the bar stays while the next page is read. */
  const [known, setKnown] = useState<DocumentPartsData>();
  const [attempt, setAttempt] = useState(0);
  const [adding, setAdding] = useState<'loading' | 'failed'>();
  const [chosen, setChosen] = useState<Chosen>();
  const [wanted, setWanted] = useState<string>();
  /** The part was chosen from a list, so the page scrolls to it. */
  const [follow, setFollow] = useState(false);
  const [pieces, setPieces] = useState(false);
  const [furniture, setFurniture] = useState(false);
  /** The pages pdf.js could not draw: the others are drawn all the same. */
  const [undrawn, setUndrawn] = useState<ReadonlySet<string>>(new Set());
  const [tab, setTab] = useState<'part' | 'document'>('part');
  const [typed, setTyped] = useState<string>();
  const loads = useRef(load);
  loads.current = load;
  const held = useRef(new Map<string, DocumentPartsData>());
  const placeKey = `${place.file}/${place.unit}`;
  const shownKey = useRef(placeKey);
  shownKey.current = placeKey;

  useEffect(
    () => () => {
      if (opener instanceof HTMLElement) opener.focus();
    },
    [opener],
  );

  const show = (data: DocumentPartsData) => {
    setRead({ status: 'ready', data });
    setKnown(data);
  };

  useEffect(() => {
    setAdding(undefined);
    const before = held.current.get(placeKey);
    if (before) return show(before);
    const leaving = new AbortController();
    setRead({ status: 'loading' });
    loads.current({ ...place, from: 0 }, leaving.signal).then(
      (data) => {
        if (leaving.signal.aborted) return;
        held.current.set(placeKey, data);
        show(data);
      },
      (error: unknown) => {
        if (!leaving.signal.aborted) setRead({ status: 'failed', error });
      },
    );
    return () => leaving.abort();
  }, [placeKey, attempt]);

  // After a turn, the page left behind is still what was last read.
  const here = (d: DocumentPartsData) =>
    d.file === place.file && (d.unit === undefined || d.unit.unit === place.unit);
  const data = read.status === 'ready' && here(read.data) ? read.data : undefined;
  const unit = data?.unit;
  const file = known && known.files.find((f) => f.number === place.file);
  const source = file?.source;
  const pdf = usePdf(file, loadPdf);
  const frames = unit ? framesOf(unit, furniture, source) : [];
  const why = pdf.state.status === 'blank' ? pdf.state.why : undefined;
  const blank = why ?? (undrawn.has(placeKey) ? 'undrawable' : undefined);
  const drawAgain = () => {
    if (why) return pdf.retry();
    setUndrawn((before) => new Set([...before].filter((key) => key !== placeKey)));
  };
  const units = file?.units ?? 1;
  const paged = file?.unitKind === 'page';
  const untied = source === 'newest' || source === 'pages';

  const more = async () => {
    if (!unit || unit.next === undefined || adding === 'loading') return;
    setAdding('loading');
    try {
      const next = await loads.current({ ...place, from: unit.next });
      if (shownKey.current !== placeKey || !data) return;
      const all = { ...data, ...(next.unit ? { unit: joined(unit, next.unit) } : {}) };
      held.current.set(placeKey, all);
      show(all);
      setAdding(undefined);
    } catch {
      if (shownKey.current === placeKey) setAdding('failed');
    }
  };

  const choose = (frame: Frame) => {
    if (unit) setChosen(chosenOn(unit, frame));
    setTab('part');
  };

  useEffect(() => {
    if (!unit) return;
    if (wanted !== undefined) {
      const found = frames.find((frame) => frame.parts.some((part) => part.key === wanted));
      if (!found && unit.next !== undefined) {
        if (adding === undefined) void more();
        return;
      }
      setWanted(undefined);
      if (found) return choose(found);
    }
    const kept = chosen?.parts ?? [];
    const keys = new Set(kept.map((part) => part.key));
    // The text of an unsplit page has the same key on every page.
    const left = source === 'pages' && chosen?.unit !== unit.unit;
    const stays =
      !left &&
      frames.some(
        ({ parts }) => parts.some((part) => keys.has(part.key)) || shareChunk(kept, parts),
      );
    const body = frames.filter(({ parts }) => parts[0]?.layer === 'body');
    const first = body.find(({ name }) => name === 'table') ?? body[0];
    // More of the page may have been read since: a list grows, and its chunks with it.
    const now = chosen?.unit === unit.unit && frames.find(({ id }) => id === chosen.id);
    if (stays && !now) return;
    const next = stays && now ? now : first;
    setChosen(next && chosenOn(unit, next));
  }, [unit, wanted, adding]);

  const goTo = (next: number) => {
    setTyped(undefined);
    setFollow(false);
    setWanted(undefined);
    if (next >= 1 && next <= units) setPlace({ file: place.file, unit: next });
  };
  const goToTyped = () => {
    if (typed === undefined) return;
    const n = Number(typed);
    if (Number.isInteger(n)) goTo(n);
    else setTyped(undefined);
  };

  const [first, last] = [unit?.chunks[0], unit?.chunks[unit.chunks.length - 1]];
  const where =
    source === 'chunks'
      ? first && last && known
        ? t(first === last ? 'documentParts.piecePlace' : 'documentParts.piecesPlace', {
            from: first.position + 1,
            to: last.position + 1,
            total: chunkTotal(known),
          })
        : ''
      : t('documentParts.section', { n: place.unit, total: units });

  const cut = known?.chunking?.strategy as { kind?: unknown } | undefined;
  const whole = frames.length > 0 && frames.every(({ name }) => name === 'wholePage');
  const notes = [
    ...(whole
      ? [
          t(
            source === 'pages' && file?.conversion?.converter === 'docling'
              ? 'documentParts.noteWholePages'
              : 'documentParts.noteWhole',
          ),
        ]
      : []),
    ...(source === 'chunks'
      ? [t('documentParts.noteChunks')]
      : file?.unitKind === 'section'
        ? [
            t(
              file.conversion?.derivation === 'markdown-parts'
                ? 'documentParts.noteText'
                : 'documentParts.noteSection',
            ),
          ]
        : []),
    ...(untied
      ? [
          t(
            !paged
              ? 'documentParts.noteUntiedSection'
              : cut?.kind === 'page'
                ? 'documentParts.noteUntied'
                : 'documentParts.noteUntiedOther',
          ),
        ]
      : []),
  ];

  const page = () => {
    if (read.status === 'failed')
      return (
        <div className="uib-document-parts-message">
          <Alert data-color="danger" role="alert">
            {explain?.(read.error) ?? t('documentParts.failed')}
          </Alert>
          <Button variant="secondary" data-size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {t('documentParts.retry')}
          </Button>
        </div>
      );
    const waiting = !data
      ? paged
        ? t('documentParts.loadingPage', { n: place.unit })
        : t('documentParts.loadingSection')
      : pdf.state.status === 'loading' || (paged && pdf.state.status === 'none')
        ? t('documentParts.pdfLoading')
        : undefined;
    if (waiting)
      return (
        <Paragraph data-size="sm" className="uib-document-parts-waiting" role="status">
          <Spinner aria-hidden="true" data-size="xs" />
          {waiting}
        </Paragraph>
      );
    if (!unit) return <Paragraph>{t('documentParts.noPartsInFile')}</Paragraph>;
    return (
      <>
        {blank ? (
          <Alert data-color="warning" data-size="sm">
            {t(blankTexts[blank])} {t('documentParts.blank')}
            {blank === 'failed' || blank === 'undrawable' ? (
              <Button variant="tertiary" data-size="sm" onClick={drawAgain}>
                {t('documentParts.retry')}
              </Button>
            ) : null}
          </Alert>
        ) : null}
        {notes.map((note) => (
          <Alert key={note} data-color="info" data-size="sm">
            {note}
          </Alert>
        ))}
        {unit.parts.length === 0 ? (
          <Paragraph data-size="sm">{t('documentParts.noParts')}</Paragraph>
        ) : null}
        <PartsPage
          title={title}
          unit={unit}
          frames={frames}
          selected={chosen?.parts ?? []}
          onSelect={(frame) => {
            setFollow(false);
            choose(frame);
          }}
          follow={follow}
          pieces={pieces && !untied}
          pdf={pdf.state.status === 'ready' && !blank ? pdf.state.pdf : undefined}
          onUndrawable={() => setUndrawn((before) => new Set([...before, placeKey]))}
        />
        {adding === 'failed' ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            {t('documentParts.morePartsFailed')}
          </Alert>
        ) : null}
        {unit.next !== undefined ? (
          <Button
            variant="secondary"
            data-size="sm"
            aria-disabled={adding === 'loading' || undefined}
            onClick={() => void more()}
          >
            {t('documentParts.moreParts')}
          </Button>
        ) : null}
      </>
    );
  };

  return (
    <Dialog
      open
      onClose={onClose}
      closedby="closerequest"
      closeButton={t('documentParts.close')}
      aria-labelledby={headingId}
      data-color="neutral"
      className="uib-document-parts"
    >
      <Dialog.Block className="uib-document-parts-head">
        <Heading level={2} data-size="xs" id={headingId}>
          {title}
        </Heading>
        {known ? (
          <div className="uib-document-parts-bar">
            {known.files.length > 1 ? (
              <Select
                data-size="sm"
                width="auto"
                aria-label={t('documentParts.file')}
                value={String(place.file)}
                onChange={(event) => {
                  setTyped(undefined);
                  setChosen(undefined);
                  setWanted(undefined);
                  setPlace({ file: Number(event.currentTarget.value), unit: 1 });
                }}
              >
                {known.files.map(({ number, name }) => (
                  <Select.Option key={number} value={String(number)}>
                    {name
                      ? t('documentParts.fileNamed', { n: number, name })
                      : t('documentParts.fileN', { n: number })}
                  </Select.Option>
                ))}
              </Select>
            ) : null}
            <Button
              variant="secondary"
              data-size="sm"
              aria-disabled={place.unit <= 1 || undefined}
              onClick={() => goTo(place.unit - 1)}
            >
              {t('documentParts.previous')}
            </Button>
            {paged ? (
              <Field className="uib-document-parts-number" data-size="sm">
                <Label htmlFor={pageId}>{t('documentParts.page')}</Label>
                <Input
                  id={pageId}
                  inputMode="numeric"
                  size={4}
                  value={typed ?? String(place.unit)}
                  onChange={(event) => setTyped(event.currentTarget.value)}
                  onBlur={goToTyped}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') goToTyped();
                  }}
                />
                <span>{t('documentParts.ofPages', { total: units })}</span>
              </Field>
            ) : (
              <span>{where}</span>
            )}
            <Button
              variant="secondary"
              data-size="sm"
              aria-disabled={place.unit >= units || undefined}
              onClick={() => goTo(place.unit + 1)}
            >
              {t('documentParts.next')}
            </Button>
            {untied ? null : (
              <Chip.Checkbox
                data-size="sm"
                checked={pieces}
                onChange={(event) => setPieces(event.currentTarget.checked)}
              >
                {t('documentParts.showPieces')}
              </Chip.Checkbox>
            )}
            <Chip.Checkbox
              data-size="sm"
              checked={furniture}
              onChange={(event) => setFurniture(event.currentTarget.checked)}
            >
              {t('documentParts.showFurniture')}
            </Chip.Checkbox>
          </div>
        ) : null}
      </Dialog.Block>
      <Dialog.Block className="uib-document-parts-body">
        <div className="uib-document-parts-page">{page()}</div>
        {known ? (
          <aside className="uib-document-parts-panel" aria-label={t('documentParts.details')}>
            <Legend frames={frames} />
            <ToggleGroup
              data-size="sm"
              aria-label={t('documentParts.details')}
              value={tab}
              onChange={(value) => setTab(value === 'document' ? 'document' : 'part')}
            >
              <ToggleGroup.Item value="part">{t('documentParts.selectedPart')}</ToggleGroup.Item>
              <ToggleGroup.Item value="document">
                {t('documentParts.wholeDocument')}
              </ToggleGroup.Item>
            </ToggleGroup>
            {tab === 'document' ? (
              <WholeDocument
                title={title}
                data={{ ...known, file: place.file }}
                facts={facts}
                fields={fields}
                read={load}
              />
            ) : chosen ? (
              <PartDetails
                key={chosen.id}
                data={{ ...known, file: place.file }}
                selected={chosen}
                onGoTo={(to, key) => {
                  setTyped(undefined);
                  setWanted(key);
                  setFollow(true);
                  setPlace({ file: place.file, unit: to });
                }}
              />
            ) : (
              <Paragraph data-size="sm">{t('documentParts.choosePart')}</Paragraph>
            )}
            {unit?.chunksCut ? (
              <Paragraph data-size="sm">{t('documentParts.piecesCut')}</Paragraph>
            ) : null}
          </aside>
        ) : null}
      </Dialog.Block>
    </Dialog>
  );
};
