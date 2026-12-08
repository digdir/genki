import type { LabelText, SchemaLabels } from '@genai/contracts';

const nb = {
  promptSections: {
    label: 'Endrede deler av standardinstruksjonene',
    help: 'Erstatter bare den delen du endrer. Tom tekst tar delen ut. Instruksjonene dine kommer etter delene.',
  },
  'promptSections.role': { label: 'Rolle' },
  'promptSections.reasoning': { label: 'Før verktøykall' },
  'promptSections.workflow': { label: 'Fremgangsmåte' },
  'promptSections.gate': { label: 'Kontroll' },
  generationPrompt: { label: 'Ledetekst for svaret', help: 'Tomt bruker den innebygde.' },
  budget: { label: 'Budsjett per oppgave' },
  'budget.searches': { label: 'Flest søk' },
  'budget.reads': { label: 'Flest dokumenter som leses' },
  'budget.readChars': { label: 'Flest tegn som leses' },
  'budget.chunksPerRead': {
    label: 'Flest tekstbiter per lesing',
    help: 'Så mange tekstbiter gir én lesing av et område. Ikke satt gir 10.',
  },
  'budget.seconds': {
    label: 'Lengste tid (sekunder)',
    help: 'Når tiden er brukt, svarer agenten med det den har lest. Ikke satt gir ingen tidsgrense.',
  },
  'budget.answerSeconds': {
    label: 'Tid satt av til svaret (sekunder)',
    help: 'Trekkes fra den lengste tiden. Når tiden er brukt, hoppes fotnoter og kontroll over. Ikke satt gir ingen egen tid.',
  },
  maxIterations: {
    label: 'Flest runder',
    help: 'Den siste runden er alltid et svar uten verktøy.',
  },
  temperature: { label: 'Temperatur mens agenten jobber' },
  synthesisTemperature: { label: 'Temperatur for svaret' },
  synthesisMaxTokens: { label: 'Lengste svar (tokens)' },
  maxOutputTokens: { label: 'Lengste svar per rolle (tokens)' },
  'maxOutputTokens.agent': { label: 'Agentens runder' },
  'maxOutputTokens.writer': { label: 'Svaret' },
  'maxOutputTokens.judge': { label: 'Egenvurderingen' },
  'maxOutputTokens.verifier': { label: 'Kontrollen til slutt' },
  effort: {
    label: 'Tenkning i agentens runder',
    help: 'Tenkningen teller med i lengden. Ikke satt gir ingen tenkning.',
    values: { low: 'Lite', medium: 'Middels', high: 'Mye' },
  },
  continueCutAnswers: {
    label: 'Fortsett et svar som ble kuttet',
    help: 'Et svar som når lengdegrensen, bes én gang om å fortsette der det stoppet.',
  },
  evaluatorTemperature: { label: 'Temperatur for egenvurderingen' },
  noToolCallRetry: {
    label: 'Krev søk før svar',
    help: 'Svarer modellen på et spørsmål uten å søke, bes den søke inntil to ganger. Gjør den det ikke, blir svaret at kildene ikke dekker spørsmålet. Et oppfølgingsspørsmål kan bygge på samtalen og slipper gjennom etter det. Hilsener og spørsmål om hva tjenesten kan hjelpe med besvares som vanlig.',
  },
  noAnswerText: {
    label: 'Svar når kildene ikke dekker spørsmålet',
    help: 'Erstatter modellens egen formulering når den søkte og ikke fant noe i kildene. Ikke satt lar modellen formulere det selv.',
  },
  instructionsInAnswer: {
    label: 'Gi instruksjonene også til svaret',
    help: 'Svaret skrives i et eget kall uten verktøy. Slått på følger det også tjenestens instruksjoner om innhold, kilder og form.',
  },
  citeBy: {
    label: 'Hva en fotnote peker på',
    help: 'Et utdrag gir én fotnote per avsnitt svaret bygger på.',
    values: { document: 'Et dokument', excerpt: 'Et utdrag' },
  },
  sources: {
    label: 'Kilder som følger svaret',
    help: 'Uten fotnoter i svaret følger alt som ble lest. Et oppslag i et verktøys egne data følger med.',
    values: { cited: 'De svaret viser til, og oppslag', read: 'Alt som ble lest' },
  },
  strictAnswers: {
    label: 'Strenge kildekrav til svaret',
    help: 'Et svar uten fotnoter får ingen kilder utenom oppslag i et verktøys egne data, et svar som ble kuttet sier det, og fotnotetegn i hevet skrift etter skilletegn eller et ord fjernes.',
  },
  search: { label: 'Søk' },
  'search.titleOverlapWeight': { label: 'Vekt på treff i tittelen' },
  'search.strategyQuota': { label: 'Treff sikret per søkemåte' },
  'search.autoReadTopK': { label: 'Dokumenter som leses automatisk' },
  'search.displayLimit': { label: 'Dokumenter som vises til modellen per side' },
  'search.snippets': { label: 'Vis utdrag i treffene' },
  ablate: {
    label: 'Steg som slås av',
    help: 'Bare for testing av kvalitet.',
    values: {
      'read-signal-eval': 'Vurdering av det som er lest',
      'sufficiency-gate': 'Sjekk av om grunnlaget er nok',
      'grounding-gate': 'Sjekk av at svaret har grunnlag',
      'response-validation': 'Kontroll av svaret',
    },
  },
  verification: {
    label: 'Kontroll av svaret',
    help: 'Underveis vurderer grunnlaget i hver runde. Til slutt sjekker hver påstand mot det som ble lest én gang etter at agenten er ferdig, og tar ut påstander uten støtte.',
    values: { cascade: 'Underveis', final: 'Til slutt' },
  },
  abstain: { label: 'Når kildene ikke dekker alt' },
  'abstain.partial': {
    label: 'Et delvis svar',
    help: 'Gjelder bare kontroll til slutt. Et svar uten noen påstand med støtte blir alltid at kildene ikke dekker spørsmålet.',
    values: {
      gaps: 'Vises med det som mangler',
      'not-covered': 'Blir at kildene ikke dekker spørsmålet',
    },
  },
  stopRule: {
    label: 'Stopperegel',
    values: { 'model-answers': 'Når modellen svarer', 'plan-covered': 'Når planen har kilder' },
  },
} satisfies Record<string, LabelText>;

const en: Record<keyof typeof nb, LabelText> = {
  promptSections: {
    label: 'Changed sections of the default instructions',
    help: 'Replaces only the section you change. An empty text leaves the section out. Your instructions come after the sections.',
  },
  'promptSections.role': { label: 'Role' },
  'promptSections.reasoning': { label: 'Before a tool call' },
  'promptSections.workflow': { label: 'Workflow' },
  'promptSections.gate': { label: 'Check' },
  generationPrompt: { label: 'Prompt for the answer', help: 'Empty uses the built-in one.' },
  budget: { label: 'Budget per task' },
  'budget.searches': { label: 'Most searches' },
  'budget.reads': { label: 'Most documents read' },
  'budget.readChars': { label: 'Most characters read' },
  'budget.chunksPerRead': {
    label: 'Most chunks per read',
    help: 'How many chunks one read of a range returns. Not set gives 10.',
  },
  'budget.seconds': {
    label: 'Longest time (seconds)',
    help: 'When the time is used up, the agent answers from what it has read. Not set means no time limit.',
  },
  'budget.answerSeconds': {
    label: 'Time kept for the answer (seconds)',
    help: 'Taken from the longest time. When the time is used up, footnotes and the check are skipped. Not set keeps no time apart.',
  },
  maxIterations: {
    label: 'Most rounds',
    help: 'The last round is always an answer without tools.',
  },
  temperature: { label: 'Temperature while the agent works' },
  synthesisTemperature: { label: 'Temperature for the answer' },
  synthesisMaxTokens: { label: 'Longest answer (tokens)' },
  maxOutputTokens: { label: 'Longest reply per role (tokens)' },
  'maxOutputTokens.agent': { label: "The agent's rounds" },
  'maxOutputTokens.writer': { label: 'The answer' },
  'maxOutputTokens.judge': { label: 'The self-check' },
  'maxOutputTokens.verifier': { label: 'The final check' },
  effort: {
    label: "Thinking in the agent's rounds",
    help: 'Thinking counts towards the length. Not set means no thinking.',
    values: { low: 'Little', medium: 'Medium', high: 'A lot' },
  },
  continueCutAnswers: {
    label: 'Continue an answer that was cut',
    help: 'An answer that reaches the length limit is asked once to continue where it stopped.',
  },
  evaluatorTemperature: { label: 'Temperature for the self-check' },
  noToolCallRetry: {
    label: 'Require a search before answering',
    help: 'When the model answers a question without searching, it is asked to search, up to twice. If it still does not, the answer is that the sources do not cover the question. A follow-up may rest on the conversation and passes after that. Greetings and questions about what the service can help with are answered as usual.',
  },
  noAnswerText: {
    label: 'Answer when the sources do not cover the question',
    help: "Replaces the model's own wording when it searched and found nothing in the sources. Not set lets the model put it in its own words.",
  },
  instructionsInAnswer: {
    label: 'Give the instructions to the answer too',
    help: "The answer is written in a call of its own, without tools. When on, it also follows the service's instructions on content, sources and form.",
  },
  citeBy: {
    label: 'What a footnote points to',
    help: 'An excerpt gives one footnote per passage the answer rests on.',
    values: { document: 'A document', excerpt: 'An excerpt' },
  },
  sources: {
    label: 'Sources returned with the answer',
    help: "An answer without footnotes returns everything read. A lookup in a tool's own data comes with it.",
    values: { cited: 'Those the answer cites, and lookups', read: 'Everything read' },
  },
  strictAnswers: {
    label: 'Strict source rules for the answer',
    help: "An answer without footnotes gets no sources but lookups in a tool's own data, a cut answer says so, and superscript footnote marks after punctuation or a word are removed.",
  },
  search: { label: 'Search' },
  'search.titleOverlapWeight': { label: 'Weight of matches in the title' },
  'search.strategyQuota': { label: 'Results kept per search method' },
  'search.autoReadTopK': { label: 'Documents read automatically' },
  'search.displayLimit': { label: 'Documents shown to the model per page' },
  'search.snippets': { label: 'Show excerpts in the results' },
  ablate: {
    label: 'Steps turned off',
    help: 'Only for quality testing.',
    values: {
      'read-signal-eval': 'Assessment of what was read',
      'sufficiency-gate': 'Check that the basis is enough',
      'grounding-gate': 'Check that the answer is grounded',
      'response-validation': 'Check of the answer',
    },
  },
  verification: {
    label: 'Check of the answer',
    help: 'Along the way judges the basis in every round. At the end checks each claim against what was read, once, after the agent is done, and removes claims without support.',
    values: { cascade: 'Along the way', final: 'At the end' },
  },
  abstain: { label: 'When the sources do not cover everything' },
  'abstain.partial': {
    label: 'A partial answer',
    help: 'Applies only to the check at the end. An answer with no supported claim always becomes that the sources do not cover the question.',
    values: {
      gaps: 'Is shown with what is missing',
      'not-covered': 'Becomes that the sources do not cover the question',
    },
  },
  stopRule: {
    label: 'Stop rule',
    values: {
      'model-answers': 'When the model answers',
      'plan-covered': 'When the plan has sources',
    },
  },
};

export const agentLoopSchemaLabels: SchemaLabels = {
  nb,
  en,
  meta: {
    promptSections: { 'x-advanced': true },
    generationPrompt: { 'x-widget': 'prompt', 'x-advanced': true },
    budget: { 'x-advanced': true },
    search: { 'x-advanced': true },
    ablate: { 'x-advanced': true, 'x-operator': true },
    evaluatorTemperature: { 'x-advanced': true },
    maxOutputTokens: { 'x-advanced': true },
    effort: { 'x-advanced': true },
    continueCutAnswers: { 'x-advanced': true },
    noToolCallRetry: { 'x-advanced': true },
    citeBy: { 'x-advanced': true },
    sources: { 'x-advanced': true },
    verification: { 'x-advanced': true },
    abstain: { 'x-advanced': true },
    stopRule: { 'x-advanced': true },
    strictAnswers: { 'x-advanced': true },
  },
  titles: { 'agent-loop': { nb: 'Agent (søker selv)', en: 'Agent (searches by itself)' } },
};
