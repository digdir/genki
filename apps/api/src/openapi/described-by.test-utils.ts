// Test-only: checks an answer against the served OpenAPI with every object closed (#1492).

export type Schema = { [key: string]: unknown };
export interface OpenApiDocument {
  components?: { schemas?: Record<string, Schema> };
}

/** One way an answer differs from its schema, at a JSON path such as `$.items[0].engine`. */
export interface Gap {
  at: string;
  problem: string;
  fix: string;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const resolve = (doc: OpenApiDocument, schema: Schema): Schema => {
  let current = schema;
  for (let hops = 0; typeof current.$ref === 'string' && hops < 50; hops++) {
    const name = current.$ref.replace('#/components/schemas/', '');
    const found = doc.components?.schemas?.[name];
    if (!found) throw new Error(`the description has no schema ${current.$ref}`);
    const rest = { ...current };
    delete rest.$ref;
    current = { ...found, ...rest };
  }
  return current;
};

const typeOf = (value: unknown) =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : typeof value === 'number' && Number.isInteger(value)
        ? 'integer'
        : typeof value;

const fitsType = (declared: unknown, value: unknown) => {
  if (declared === undefined) return true;
  const types = Array.isArray(declared) ? (declared as string[]) : [declared as string];
  const actual = typeOf(value);
  return types.some((t) => t === actual || (t === 'number' && actual === 'integer'));
};

const key = (at: string, name: string) =>
  /^[A-Za-z_$][\w$]*$/.test(name) ? `${at}.${name}` : `${at}[${JSON.stringify(name)}]`;

/** Every gap between `value` and `schema`; empty when the answer is described. */
export const gapsIn = (
  doc: OpenApiDocument,
  schema: Schema,
  value: unknown,
  at = '$',
  open = false,
): Gap[] => {
  const s = resolve(doc, schema);
  const gaps: Gap[] = [];

  const branches = (s.anyOf ?? s.oneOf) as Schema[] | undefined;
  if (branches) {
    const tried = branches.map((branch) => gapsIn(doc, branch, value, at, open));
    if (tried.some((found) => found.length === 0)) return [];
    const closest = tried.reduce((a, b) => (b.length < a.length ? b : a));
    gaps.push(...closest);
  }

  const parts = s.allOf as Schema[] | undefined;
  if (parts) {
    // Each part is checked open, then all parts together decide which fields are described.
    for (const part of parts) gaps.push(...gapsIn(doc, part, value, at, true));
    const listed = fieldsOf(doc, s);
    if (!open && !listed.open && isObject(value) && listed.names.size > 0)
      for (const name of Object.keys(value))
        if (!listed.names.has(name)) gaps.push(undescribed(key(at, name)));
  }

  if (!fitsType(s.type, value)) {
    gaps.push({
      at,
      problem: `is ${typeOf(value)}, the description says ${JSON.stringify(s.type)}`,
      fix: 'correct the type in the response schema',
    });
    return gaps;
  }
  if (Array.isArray(s.enum) && !s.enum.some((allowed) => allowed === value))
    gaps.push({
      at,
      problem: `is ${JSON.stringify(value)}, not one of ${JSON.stringify(s.enum)}`,
      fix: 'add the value to the enum in the response schema',
    });

  if (isObject(value)) {
    const properties = (s.properties ?? {}) as Record<string, Schema>;
    for (const name of (s.required ?? []) as string[])
      if (!(name in value))
        gaps.push({
          at: key(at, name),
          problem: 'is required by the description but missing',
          fix: 'make it optional in the response schema, or answer it',
        });
    for (const [name, inner] of Object.entries(value)) {
      const described = properties[name];
      if (described) gaps.push(...gapsIn(doc, described, inner, key(at, name)));
      else if (isObject(s.additionalProperties))
        gaps.push(...gapsIn(doc, s.additionalProperties, inner, key(at, name)));
      else if (!open && s.properties && !parts && !opens(s)) gaps.push(undescribed(key(at, name)));
    }
  }

  if (Array.isArray(value)) {
    const tuple = s.prefixItems as Schema[] | undefined;
    value.forEach((item, index) => {
      const itemSchema = tuple?.[index] ?? (s.items as Schema | undefined);
      if (itemSchema) gaps.push(...gapsIn(doc, itemSchema, item, `${at}[${index}]`));
    });
  }
  return gaps;
};

const opens = (s: Schema) =>
  s.additionalProperties !== undefined && s.additionalProperties !== false;

/** The fields a schema lists through its $refs, allOf parts and anyOf branches, and whether it takes any other. */
const fieldsOf = (doc: OpenApiDocument, schema: Schema): { names: Set<string>; open: boolean } => {
  const s = resolve(doc, schema);
  const names = new Set(Object.keys((s.properties ?? {}) as object));
  const inner = [...((s.allOf ?? []) as Schema[]), ...((s.anyOf ?? s.oneOf ?? []) as Schema[])];
  let open = opens(s) || (s.type === 'object' && !s.properties && inner.length === 0);
  for (const part of inner) {
    const found = fieldsOf(doc, part);
    found.names.forEach((name) => names.add(name));
    open ||= found.open;
  }
  return { names, open };
};

const undescribed = (at: string): Gap => ({
  at,
  problem: 'is answered but not in the description',
  fix: "add it to the route's response schema",
});

/** One line per gap, so whoever's change it is sees the route, the field and what to change. */
export const describeGaps = (route: string, status: number, gaps: Gap[]) =>
  gaps.map((gap) => `${route} ${status} ${gap.at} ${gap.problem}: ${gap.fix}`);

/** A documented operation's answers, by status and content type. */
export interface Operation {
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
}

/** One answer a route gave, as the sweep calls it. */
export interface Answer {
  route: string;
  operation: Operation;
  status: number;
  type: string;
  body: unknown;
}

/** The gap lines for one answer against the schema its status and content type document. */
export const answerGaps = (doc: OpenApiDocument, answer: Answer): string[] => {
  const schema =
    answer.operation.responses?.[String(answer.status)]?.content?.[answer.type]?.schema;
  if (answer.body === undefined) return [];
  if (!schema)
    return [
      `${answer.route} ${answer.status} answers ${answer.type}, the description has no schema for it: describe its content`,
    ];
  return describeGaps(answer.route, answer.status, gapsIn(doc, schema, answer.body));
};
