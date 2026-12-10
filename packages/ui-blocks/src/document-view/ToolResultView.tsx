import { List, Paragraph, Table } from '@digdir/designsystemet-react';

type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
type Fields = { [key: string]: Json };

const maxDepth = 6;
const maxColumns = 8;

const isFields = (value: Json): value is Fields =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isScalar = (value: Json) => value === null || typeof value !== 'object';

const scalarText = (value: Json) => (value === null ? '–' : String(value));

/** What a tool returned, read as JSON when it is an object or a list; undefined for other text. */
export const toolJson = (text: string): Json | undefined => {
  const trimmed = text.trim();
  if (!/^[[{]/.test(trimmed)) return undefined;
  try {
    return JSON.parse(trimmed) as Json;
  } catch {
    return undefined;
  }
};

/** The columns of a list whose items are all flat objects with few keys, else undefined. */
const columnsOf = (items: Json[]) => {
  if (items.length === 0 || !items.every(isFields)) return undefined;
  const rows = items as Fields[];
  if (!rows.every((row) => Object.values(row).every(isScalar))) return undefined;
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  return keys.length > 0 && keys.length <= maxColumns ? keys : undefined;
};

const Value = ({ value, depth }: { value: Json; depth: number }) => {
  if (isScalar(value)) return <>{scalarText(value)}</>;
  // Deeper than a reader follows: the rest as it came, as text.
  if (depth >= maxDepth) return <code>{JSON.stringify(value)}</code>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <>–</>;
    const columns = columnsOf(value);
    if (columns)
      return (
        <div className="uib-document-view-tool-table">
          <Table data-size="sm">
            <Table.Head>
              <Table.Row>
                {columns.map((key) => (
                  <Table.HeaderCell key={key} scope="col">
                    {key}
                  </Table.HeaderCell>
                ))}
              </Table.Row>
            </Table.Head>
            <Table.Body>
              {(value as Fields[]).map((row, i) => (
                <Table.Row key={i}>
                  {columns.map((key) => (
                    <Table.Cell key={key}>
                      {row[key] === undefined ? '' : scalarText(row[key])}
                    </Table.Cell>
                  ))}
                </Table.Row>
              ))}
            </Table.Body>
          </Table>
        </div>
      );
    return (
      <List.Unordered data-size="sm" className="uib-document-view-tool-list">
        {value.map((item, i) => (
          <List.Item key={i}>
            <Value value={item} depth={depth + 1} />
          </List.Item>
        ))}
      </List.Unordered>
    );
  }
  const entries = Object.entries(value);
  if (entries.length === 0) return <>–</>;
  return (
    <dl className="uib-document-view-tool-fields">
      {entries.map(([key, item]) => (
        <div key={key} className="uib-document-view-tool-field">
          <dt>{key}</dt>
          <dd>
            <Value value={item} depth={depth + 1} />
          </dd>
        </div>
      ))}
    </dl>
  );
};

/** A tool's parts as it joins them, by blank lines: the whole when it reads as JSON, else each piece. */
const piecesOf = (text: string) =>
  toolJson(text) === undefined ? text.split(/\n[ \t]*\n/).filter((piece) => piece.trim()) : [text];

/** A tool's result as labelled fields, lists and tables where it is JSON, else as plain text. */
export const ToolResultView = ({ text }: { text: string }) => (
  <div className="uib-document-view-tool">
    {piecesOf(text).map((piece, i) => {
      const json = toolJson(piece);
      return json === undefined ? (
        <Paragraph key={i} data-size="sm" className="uib-document-view-tool-text">
          {piece}
        </Paragraph>
      ) : (
        <Value key={i} value={json} depth={0} />
      );
    })}
  </div>
);
