/** A library's error code, such as `UND_ERR_CONNECT_TIMEOUT` or SQLSTATE `57014`: one word. */
export const codeShape = /^\w[\w.-]{0,63}$/;
export const codeOf = (code: unknown) =>
  typeof code === 'number' && Number.isFinite(code)
    ? String(code)
    : typeof code === 'string' && codeShape.test(code)
      ? code
      : undefined;
export const deepestCause = 5;

/** Each code along an error's causes, outermost first; `named` puts its name in for no code. */
export const codesAlong = (error: unknown, named = false) => {
  const codes: string[] = [];
  let level: unknown = error;
  for (
    let depth = 0;
    depth < deepestCause && typeof level === 'object' && level !== null;
    depth++
  ) {
    // A DOMException's numeric code (23 for TimeoutError) says less than its name.
    const own =
      (level instanceof DOMException ? level.name : codeOf((level as { code?: unknown }).code)) ??
      (named && depth === 0 && level instanceof Error && codeShape.test(level.name)
        ? level.name
        : undefined);
    if (own) codes.push(own);
    level = (level as { cause?: unknown }).cause;
  }
  return codes;
};
