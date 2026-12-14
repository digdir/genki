import { docxType, pdfType } from '@genai/adapter-openai';
import {
  HttpError,
  ownerOf,
  type ConversationAuthenticator,
  type ConversationStore,
} from '@genai/conversations';
import { Hono } from 'hono';
import {
  answerDocumentOf,
  answerFileName,
  answerIn,
  answerMarkdown,
  answerRenderMax,
  answerTitleMax,
  type AnswerDocument,
  type AnswerWords,
} from './answer-document.js';
import { answerDocx } from './answer-docx.js';
import { answerPdf } from './answer-pdf.js';
import { requestLocale, t } from './i18n/index.js';

export const answerDocumentType = 'urn:genai:problem:answer-document';

export const answerWords = (): AnswerWords => ({
  sources: t('answerDocuments.sources'),
  page: (page) => t('answerDocuments.page', { page }),
  untitled: t('answerDocuments.untitled'),
  figure: (n) => t('answerDocuments.figure', { n }),
  extracted: t('answerDocuments.extracted'),
  locale: requestLocale() === 'en' ? 'en' : 'nb',
});

export const answerFormats = {
  docx: { mediaType: docxType, render: answerDocx },
  pdf: { mediaType: pdfType, render: answerPdf },
  md: {
    mediaType: 'text/markdown; charset=utf-8',
    render: (document: AnswerDocument, words: AnswerWords) =>
      new TextEncoder().encode(answerMarkdown(document, words)),
  },
} as const;

export type AnswerFormat = keyof typeof answerFormats;

const isFormat = (value: string | undefined): value is AnswerFormat =>
  value !== undefined && Object.hasOwn(answerFormats, value);

const attachment = (name: string) => {
  const ascii = name.replace(/[^A-Za-z0-9._-]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
};

export const answerDocumentRoutes = ({
  conversations,
  auth,
}: {
  conversations: ConversationStore;
  auth: ConversationAuthenticator;
}) => {
  const app = new Hono();
  app.get('/api/conversations/:id/answers/:task/document', async (c) => {
    const problem = (
      status: 400 | 401 | 403 | 404 | 413 | 500 | 503,
      title: string,
      extra: { code?: string } = {},
    ) =>
      c.json({ type: answerDocumentType, title, status, ...extra }, status, {
        'content-type': 'application/problem+json',
      });
    try {
      const found = await auth.authenticate(c.req.raw);
      if (!found) return problem(401, 'Unauthorized');
      const { owner } = ownerOf(found, c.req.raw);
      const format = c.req.query('format') ?? 'docx';
      if (!isFormat(format))
        return problem(400, t('problems.answerFormat'), { code: 'invalid_format' });
      const title = c.req.query('title');
      if (title !== undefined && title.length > answerTitleMax)
        return problem(400, t('problems.answerTitleTooLong', { max: answerTitleMax }), {
          code: 'invalid_request',
        });
      const answer = await answerIn(conversations, owner, c.req.param('id'), c.req.param('task'));
      if (!answer) return problem(404, t('problems.answerNotFound'), { code: 'answer_not_found' });
      const words = answerWords();
      const document = answerDocumentOf(answer, words, title);
      if (format !== 'md' && document.body.length > answerRenderMax)
        return problem(413, t('problems.answerTooLong'), { code: 'answer_too_long' });
      const { mediaType, render } = answerFormats[format];
      const body = render(document, words);
      return c.body(new Uint8Array(body), 200, {
        'content-type': mediaType,
        'content-length': String(body.byteLength),
        'content-disposition': attachment(answerFileName(document.title, format)),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'",
        'cache-control': 'private, no-store',
      });
    } catch (error) {
      if (error instanceof HttpError)
        return problem(error.status, error.message, { code: error.code ?? 'forbidden' });
      return problem(500, t('problems.answerDocumentFailed'), { code: 'internal_error' });
    }
  });
  return app;
};
