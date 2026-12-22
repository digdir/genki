import { Alert, Button, Details, Heading, Paragraph, Tag } from '@digdir/designsystemet-react';
import { useFormat } from '@genai/i18n/react';
import { useState, type ReactNode } from 'react';
import { useT } from './i18n.js';
import {
  chunkIds,
  chunkTotal,
  colourOf,
  fileOf,
  isFurniture,
  nameOf,
  placesOf,
  rawText,
  type Frame,
} from './parts.js';
import { frameName } from './PartsPage.js';
import type {
  DocumentPartItem,
  DocumentPartsChunkItem,
  DocumentPartsData,
  PartsPlace,
} from './types.js';

/** What a host knows of the document itself, with its own words for it. */
export type DocumentFacts = readonly (readonly [label: string, value: string | undefined])[];

const Facts = ({ rows }: { rows: DocumentFacts }) => (
  <dl className="uib-document-parts-facts">
    {rows.map(([label, value]) =>
      value ? (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ) : null,
    )}
  </dl>
);

/** Closed until opened, and then the text as it is stored: never drawn as Markdown or HTML. */
const Raw = ({ title, children }: { title: string; children: () => ReactNode }) => {
  const [open, setOpen] = useState(false);
  return (
    <Details
      data-size="sm"
      open={open}
      onToggle={(event) => setOpen((event.currentTarget as HTMLDetailsElement).open)}
    >
      <Details.Summary>{title}</Details.Summary>
      <Details.Content>{open ? children() : null}</Details.Content>
    </Details>
  );
};
const Text = ({ children }: { children: string }) => (
  <pre className="uib-document-parts-raw ds-focus" tabIndex={0}>
    {children}
  </pre>
);

const spanOf = (from: number, to: number) => (from === to ? [from] : [from, to]);

const useRange = () => {
  const t = useT();
  const f = useFormat();
  return (from: number | null | undefined, to: number | null | undefined) => {
    if (typeof from !== 'number' || typeof to !== 'number') return undefined;
    const [first = 0, last] = spanOf(from, to);
    return last === undefined
      ? f.number(first)
      : t('documentParts.range', { from: f.number(first), to: f.number(last) });
  };
};

const Piece = ({
  chunk,
  data,
  parts = [],
}: {
  chunk: DocumentPartsChunkItem;
  data: DocumentPartsData;
  parts?: DocumentPartItem[];
}) => {
  const t = useT();
  const f = useFormat();
  const range = useRange();
  const n = chunk.position + 1;
  const held = parts.flatMap((part) => part.chunks.filter((link) => link.id === chunk.id));
  const [from, to] = [held[0]?.start, held[held.length - 1]?.end];
  const fields = Object.keys(chunk.metadata).length > 0;
  return (
    <div className="uib-document-parts-chunk">
      <Facts
        rows={[
          [t('documentParts.piece'), t('documentParts.pieceValue', { n, total: chunkTotal(data) })],
          [
            t('documentParts.takes'),
            from === undefined || to === undefined
              ? undefined
              : t('documentParts.takesSpan', {
                  from: f.number(from),
                  to: f.number(to),
                }),
          ],
          [t('documentParts.id'), chunk.id],
          [t('documentParts.headings'), chunk.headingPath.join(' › ')],
          [
            t('documentParts.length'),
            t('documentParts.characters', { number: f.number([...chunk.text].length) }),
          ],
          [t('documentParts.pages'), range(chunk.pageFrom, chunk.pageTo ?? chunk.pageFrom)],
        ]}
      />
      <Raw title={t('documentParts.rawPiece', { n })}>
        {() => (
          <>
            {chunk.contextLine ? (
              <>
                <Paragraph data-size="xs">{t('documentParts.contextLine')}</Paragraph>
                <Text>{chunk.contextLine}</Text>
              </>
            ) : null}
            <Text>{chunk.text}</Text>
          </>
        )}
      </Raw>
      {fields ? (
        <Raw title={t('documentParts.storedFields', { n })}>
          {() => <Text>{JSON.stringify(chunk.metadata, null, 2)}</Text>}
        </Raw>
      ) : null}
    </div>
  );
};

interface PartDetailsProps {
  data: DocumentPartsData;
  /** The frame the reader chose, which may be on a page left behind. */
  selected: Frame & { unit: number; chunks: DocumentPartsChunkItem[] };
  /** The page has more chunks than were read. */
  chunksCut: boolean | undefined;
  onGoTo: (unit: number, key: string) => void;
}

/** What genki stored about a part, and the chunks it is in. */
export const PartDetails = ({ data, selected, chunksCut, onGoTo }: PartDetailsProps) => {
  const t = useT();
  const f = useFormat();
  const range = useRange();
  const { parts } = selected;
  const [first] = parts;
  const last = parts[parts.length - 1];
  if (!first || !last) return null;
  const file = fileOf(data);
  const paged = file?.unitKind === 'page';
  const tied = file?.source === 'index' || file?.source === 'chunks';
  const ids = chunkIds(parts);
  const chunks = tied ? selected.chunks.filter((chunk) => ids.has(chunk.id)) : [];
  const places = placesOf(parts).map((region) =>
    region.box
      ? t('documentParts.placeBox', {
          page: region.unit,
          box: region.box.map((side) => f.decimal(side, 2)).join(' '),
        })
      : 'locator' in region
        ? region.locator?.value
        : undefined,
  );
  const { searched } = first;
  // A page with no parts stored has no kind or number of its own.
  const unsplit = file?.source === 'pages';
  // Text that was not split into parts has no headings stored, so nothing is known of its place.
  const top =
    file?.source === 'chunks' || selected.name === 'wholePage' ? undefined : t('documentParts.top');
  const heading =
    chunks.length < 2
      ? t('documentParts.pieceOfPart')
      : chunksCut
        ? t('documentParts.piecesOfCut')
        : t(first.kind === 'table' ? 'documentParts.piecesOfTable' : 'documentParts.piecesOfPart', {
            count: chunks.length,
          });
  const pagesAsParts = file?.conversion?.derivation === 'text-layer-parts';
  const keys = new Set(parts.map((part) => part.key));
  const mates = [
    ...new Map(chunks.flatMap((chunk) => chunk.parts).map((part) => [part.key, part])).values(),
  ];
  return (
    <>
      <Heading level={3} data-size="2xs">
        {t('documentParts.partHeading')}
      </Heading>
      <Facts
        rows={[
          [t('documentParts.type'), frameName(t, selected)],
          [
            t('documentParts.storedAs'),
            unsplit
              ? undefined
              : parts.length > 1
                ? t('documentParts.storedAsParts', { kind: first.kind, count: parts.length })
                : first.kind,
          ],
          [t('documentParts.order'), unsplit ? undefined : range(first.seq, last.seq)],
          [
            t('documentParts.under'),
            isFurniture(first) ? undefined : first.headingPath.join(' › ') || top,
          ],
          [
            t('documentParts.inSearch'),
            searched === undefined
              ? undefined
              : t(searched ? 'documentParts.yes' : 'documentParts.no'),
          ],
          [t('documentParts.span'), range(first.start, last.end)],
          [t('documentParts.place'), places.filter(Boolean).join(', ')],
        ]}
      />
      <Raw title={t('documentParts.rawPart')}>
        {() => <Text>{parts.map((part) => part.text).join('\n\n')}</Text>}
      </Raw>
      {first.html ? (
        <Raw title={t('documentParts.rawTable')}>{() => <Text>{first.html ?? ''}</Text>}</Raw>
      ) : null}
      {tied ? (
        <>
          <Heading level={3} data-size="2xs">
            {chunks.length > 0 ? heading : t('documentParts.pieceHeading')}
          </Heading>
          {chunks.length > 0 ? (
            chunks.map((chunk) => <Piece key={chunk.id} chunk={chunk} data={data} parts={parts} />)
          ) : (
            <Paragraph data-size="sm">
              {t(searched === false ? 'documentParts.notInSearch' : 'documentParts.pieceNotShown')}
            </Paragraph>
          )}
        </>
      ) : paged ? (
        <>
          <Heading level={3} data-size="2xs">
            {t('documentParts.piecesOnPage', { n: selected.unit })}
          </Heading>
          <Paragraph data-size="sm">
            {t(
              selected.chunks.length > 0
                ? 'documentParts.piecesOnPageNote'
                : 'documentParts.noPiecesOnPage',
            )}
          </Paragraph>
          {selected.chunks.map((chunk) => (
            <Piece key={chunk.id} chunk={chunk} data={data} />
          ))}
        </>
      ) : null}
      {mates.length > 0 ? (
        <>
          <Heading level={3} data-size="2xs">
            {t('documentParts.partsInPiece', { count: chunks.length })}
          </Heading>
          <ul className="uib-document-parts-mates">
            {mates.map((part) => {
              const name = pagesAsParts
                ? 'wholePage'
                : nameOf({ ...part, layer: 'body', regions: [] });
              const label = t(`documentParts.name_${name}`);
              const text = part.text.replace(/\s+/g, ' ').trim();
              return (
                <li key={part.key} data-color={colourOf(name)}>
                  <Button
                    variant="tertiary"
                    data-size="sm"
                    aria-current={keys.has(part.key) || undefined}
                    onClick={() => onGoTo(part.unit, part.key)}
                  >
                    {paged
                      ? t('documentParts.partOnPage', { name: label, page: part.unit, text })
                      : t('documentParts.part', { name: label, text })}
                  </Button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
    </>
  );
};

/** The names of the frames shown, each with its colour and how many there are. */
export const Legend = ({ frames }: { frames: Frame[] }) => {
  const t = useT();
  const counts = new Map<Frame['name'], number>();
  for (const { name } of frames) counts.set(name, (counts.get(name) ?? 0) + 1);
  return (
    <div className="uib-document-parts-legend">
      {[...counts].map(([name, count]) => (
        <Tag key={name} data-size="sm" data-color={colourOf(name)}>
          {t('documentParts.counts', { name: t(`documentParts.name_${name}`), count })}
        </Tag>
      ))}
    </div>
  );
};

/** The document's stored text, read a page or section at a time once it is opened. */
const WholeText = ({
  data,
  read,
}: {
  data: DocumentPartsData;
  read: (place: PartsPlace) => Promise<DocumentPartsData>;
}) => {
  const t = useT();
  const file = fileOf(data);
  const [pieces, setPieces] = useState<string[]>([]);
  const [next, setNext] = useState<Omit<PartsPlace, 'file'> | undefined>({ unit: 1, from: 0 });
  const [state, setState] = useState<'new' | 'loading' | 'ready' | 'failed'>('new');
  if (!file) return null;
  const more = async () => {
    if (state === 'loading') return;
    setState('loading');
    try {
      let place = next;
      let texts: string[] = [];
      // Pages with no text, such as a cover, are passed by, a few at a time.
      for (let pages = 0; place && texts.length === 0 && pages < 5; pages += 1) {
        const { unit } = await read({ file: file.number, ...place });
        texts = unit ? rawText(unit, file.source).filter(Boolean) : [];
        place =
          unit?.next !== undefined
            ? { unit: place.unit, from: unit.next }
            : place.unit < (file.units ?? 1)
              ? { unit: place.unit + 1, from: 0 }
              : undefined;
      }
      setPieces((before) => [...before, ...texts]);
      setNext(place);
      setState('ready');
    } catch {
      setState('failed');
    }
  };
  return (
    <Details
      data-size="sm"
      onToggle={(event) => {
        if ((event.currentTarget as HTMLDetailsElement).open && state === 'new') void more();
      }}
    >
      <Details.Summary>{t('documentParts.rawDocument')}</Details.Summary>
      <Details.Content>
        {file.source === 'chunks' ? (
          <Paragraph data-size="xs">{t('documentParts.rawFromPieces')}</Paragraph>
        ) : null}
        {pieces.length > 0 ? <Text>{pieces.join('\n\n')}</Text> : null}
        {state === 'loading' ? (
          <Paragraph data-size="sm" role="status">
            {t('documentParts.loadingText')}
          </Paragraph>
        ) : null}
        {state === 'failed' ? (
          <Alert data-color="danger" data-size="sm" role="alert">
            {t('documentParts.textFailed')}
          </Alert>
        ) : null}
        {next && state !== 'new' ? (
          <Button
            variant="secondary"
            data-size="sm"
            aria-disabled={state === 'loading' || undefined}
            onClick={() => void more()}
          >
            {t(state === 'failed' ? 'documentParts.retry' : 'documentParts.moreText')}
          </Button>
        ) : null}
      </Details.Content>
    </Details>
  );
};

const numberIn = (value: unknown, key: string) => {
  const found = (value as Record<string, unknown> | null | undefined)?.[key];
  return typeof found === 'number' ? found : undefined;
};

/** The document's record of the file genki read, found by its sha256. */
const listedFile = (fields: Record<string, unknown> | undefined, sha256: string | null) => {
  if (sha256 === null || !Array.isArray(fields?.files)) return undefined;
  const found = (fields.files as unknown[]).find(
    (file) => (file as { sha256?: unknown } | null)?.sha256 === sha256,
  );
  const { mimetype } = (found ?? {}) as { mimetype?: unknown };
  const size = numberIn(found, 'size');
  return {
    ...(typeof mimetype === 'string' ? { type: mimetype } : {}),
    ...(size === undefined ? {} : { size }),
  };
};

interface WholeDocumentProps {
  title: string;
  data: DocumentPartsData;
  facts: DocumentFacts;
  fields?: Record<string, unknown> | undefined;
  read: (place: PartsPlace) => Promise<DocumentPartsData>;
}

/** What the collection holds about the document, how genki read it, and its text. */
export const WholeDocument = ({ title, data, facts, fields, read }: WholeDocumentProps) => {
  const t = useT();
  const f = useFormat();
  const file = fileOf(data);
  const listed = file && listedFile(fields, file.sha256);
  const strategy = data.chunking?.strategy as { kind?: unknown } | undefined;
  const most = numberIn(data.chunking, 'maximumLength') ?? numberIn(strategy, 'splitMaxLength');
  // Without parts when it was indexed, the file was cut another way than its collection says.
  const otherwise =
    (file?.source === 'newest' || file?.source === 'pages') &&
    typeof strategy?.kind === 'string' &&
    strategy.kind.startsWith('parts-');
  const cutting = [
    typeof strategy?.kind === 'string' ? strategy.kind : undefined,
    most === undefined ? undefined : t('documentParts.atMost', { number: f.number(most) }),
  ].filter(Boolean);
  const counted = (value: number | undefined) =>
    value === undefined ? undefined : f.number(value);
  return (
    <>
      <Heading level={3} data-size="2xs">
        {t('documentParts.fromDataset')}
      </Heading>
      <Facts rows={[[t('documentParts.title'), title], ...facts]} />
      {fields && Object.keys(fields).length > 0 ? (
        <Raw title={t('documentParts.documentFields')}>
          {() => <Text>{JSON.stringify(fields, null, 2)}</Text>}
        </Raw>
      ) : null}
      <Heading level={3} data-size="2xs">
        {t('documentParts.readHeading')}
      </Heading>
      {file ? (
        <Facts
          rows={[
            [t('documentParts.file'), file.name],
            [t('documentParts.fileType'), listed?.type],
            [
              t('documentParts.fileSize'),
              listed?.size === undefined ? undefined : f.bytes(listed.size),
            ],
            [t('documentParts.sha256'), file.sha256 ?? undefined],
            [
              t(
                file.unitKind === 'page' ? 'documentParts.pageCount' : 'documentParts.sectionCount',
              ),
              file.source === 'chunks' ? undefined : counted(file.units),
            ],
            [
              t(
                file.source === 'newest' ? 'documentParts.partsReadWith' : 'documentParts.readWith',
              ),
              file.source === 'chunks'
                ? t('documentParts.readNow', { converter: 'markdown-parts 1' })
                : file.conversion && t('documentParts.readerVersion', { ...file.conversion }),
            ],
            [t('documentParts.cutting'), otherwise ? undefined : cutting.join(', ')],
            [t('documentParts.parts'), counted(file.parts)],
            [t('documentParts.pieces'), counted(file.chunks)],
          ]}
        />
      ) : null}
      <WholeText key={file?.number} data={data} read={read} />
    </>
  );
};
