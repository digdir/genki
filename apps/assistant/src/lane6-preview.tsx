import '@digdir/designsystemet-css';
import '@digdir/designsystemet-theme/digdir.css';
import '@genai/ui-blocks/styles.css';
import '@genai/ui-assembly/styles.css';
import './app.css';
import type { StreamEvent } from '@genai/client';
import { Assistant, type AssistantApi } from '@genai/ui-assembly';
import { fromTemplate, withSetting } from '@genai/ui-blocks';
import { createRoot } from 'react-dom/client';

const sources = [
  { index: 1, title: 'Årsrapport 2023', documentId: '1', document_type: 'Årsrapport', concerned_year: 2023, published_at: '2024-03-01', excerpts: [{ chunkId: 'c1', text: 'Digdir hadde 1000 årsverk.' }] },
  { index: 2, title: 'Tildelingsbrev 2023', documentId: '2', document_type: 'Tildelingsbrev', excerpts: [{ chunkId: 'c2', text: 'Del mer data.' }] },
];
const figure = {
  title: { nb: 'Årsverk', en: 'Full-time equivalents' },
  table: { columns: [{ key: 'n', label: { nb: 'Antall', en: 'Count' } }], rows: [{ n: 1000 }] },
  source: { cite: { nb: 'Kilde: årsrapporten.', en: 'Source: the annual report.' } },
};
const done = (answer: Record<string, unknown>): StreamEvent =>
  ({ type: 'done', answer: { id: 'a', text: '', sources: [], citations: [], noAnswer: false, taskId: `t${Math.random()}`, ...answer } }) as StreamEvent;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const memory = {
  load: async () => ({ offers: { about: true, learn: true }, about: { role: 'Rådgiver' }, remember: true, memories: [] }),
  saveAbout: async () => Promise.reject(new Error('500')),
  setRemember: async () => {},
  edit: async () => {},
  forget: async () => {},
  forgetAll: async () => {},
};

const api: AssistantApi = {
  loadModels: async () => [{ id: 'ka__default', _service: 'ka', _service_title: 'KA', _variant_title: 'Svar', _pickable: true, _chat: true, _datasets: [{ tenant: 'digdir', 'dataset-config-key': 'kudos', filters: [] }] }],
  loadThreads: async () => [],
  loadThread: async () => ({ title: 'Tråd', turns: [] }),
  loadCorpora: async () => [{ key: 'kudos', label: 'Kudos' }],
  loadFields: async () => [],
  loadFacets: async () => [],
  loadAbout: async () => undefined,
  memory,
  ask: async function* (params) {
    if (!params.conversationId) yield { type: 'conversation', conversationId: 't-new' };
    const q = params.question.toLowerCase();
    yield { type: 'step', step: { tool: 'search' } };
    yield { type: 'step', step: { tool: 'read_chunks' } };
    yield { type: 'step', step: { event: 'agent/turn-completed', 'tool-calls': [{ tool: 'read_chunks', args: { chunk_ids: ['a'] }, 'result-summary': 'There is nothing to read around chunk "a"' }] } };
    yield { type: 'step', step: { tool: 'generate_response' } };
    if (q.includes('kantina')) return void (yield done({ text: 'Kildene i Kudos dekker ikke dette.', noAnswer: true }));
    if (q.includes('feil')) throw new Error('model_error');
    if (q.includes('tabell')) return void (yield done({ text: 'Digdir hadde 1000 årsverk [1] (figur 1).', sources, figures: [figure] }));
    if (q.includes('stopp')) {
      yield { type: 'text', text: 'Digdir hadde 1000 årsverk i 2023 [1].' };
      yield { type: 'step', step: { stage: 'answer-written' } };
      yield { type: 'task', taskId: 'task-stop' };
      await new Promise((_, reject) => params.signal.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))));
    }
    yield { type: 'step', step: { stage: 'answer-discarded', reason: 'unsupported-claims' } };
    yield { type: 'step', step: { stage: 'time-budget', reason: 'finalize' } };
    await wait(300);
    yield done({
      text: 'Digdir hadde 1000 årsverk i 2023 [1], og skal dele mer data [2]. Et tapt merke [3] vises ikke.',
      sources: [...sources, { ...sources[0], index: 3, documentId: '3', title: 'Årsrapport 2022' }],
      markers: [{ marker: '1', chunkId: 'c1', documentId: '1' }, { marker: '2', chunkId: 'c2', documentId: '2' }, { marker: '4', chunkId: 'c1', documentId: '1' }],
    });
  },
};

const layout = withSetting(fromTemplate('knowledge-assistant'), 'chat', 'refine', true).layout;
createRoot(document.getElementById('root')!).render(
  <Assistant api={api} layout={layout} service="ka" tenant="digdir" profile={{ assistantName: 'KA', corpora: { kudos: { typePlurals: { Årsrapport: 'Årsrapporter' } } } }} />,
);
