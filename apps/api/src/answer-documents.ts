import { docxType, pdfType } from '@genai/adapter-openai';
import {
  fail,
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
import { t } from './i18n/index.js';

export const answerWords = (): AnswerWords => ({
  sources: t('answerDocuments.sources'),
  page: (page) => t('answerDocuments.page', { page }),
  untitled: t('answerDocuments.untitled'),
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
    try {
      const found = await auth.authenticate(c.req.raw);
      if (!found) throw new HttpError(401, 'Unauthorized');
      const { owner } = ownerOf(found, c.req.raw);
      const format = c.req.query('format') ?? 'docx';
      if (!isFormat(format))
        throw new HttpError(400, t('problems.answerFormat'), undefined, 'invalid_format');
      const title = c.req.query('title');
      if (title !== undefined && title.length > answerTitleMax)
        throw new HttpError(
          400,
          t('problems.answerTitleTooLong', { max: answerTitleMax }),
          undefined,
          'invalid_request',
        );
      const answer = await answerIn(conversations, owner, c.req.param('id'), c.req.param('task'));
      if (!answer)
        throw new HttpError(404, t('problems.answerNotFound'), undefined, 'answer_not_found');
      if (format !== 'md' && answer.message.text.length > answerRenderMax)
        return c.json(
          {
            type: 'about:blank',
            title: t('problems.answerTooLong'),
            status: 413,
            code: 'answer_too_long',
          },
          413,
          { 'content-type': 'application/problem+json' },
        );
      const words = answerWords();
      const document = answerDocumentOf(answer, words, title);
      const { mediaType, render } = answerFormats[format];
      const body = render(document, words);
      return c.body(body.slice().buffer, 200, {
        'content-type': mediaType,
        'content-length': String(body.byteLength),
        'content-disposition': attachment(answerFileName(document.title, format)),
        'x-content-type-options': 'nosniff',
        'content-security-policy': "sandbox; default-src 'none'",
        'cache-control': 'private, no-store',
      });
    } catch (error) {
      return fail(c, error, t('problems.answerDocumentFailed'));
    }
  });
  return app;
};
