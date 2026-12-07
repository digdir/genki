import type { SettingsAboutYouProps, SettingsMemory } from '@genai/ui-blocks';
import { translator } from './i18n.js';
import type { RememberedItem } from './memory.js';
import type { AssistantState } from './useAssistant.js';

/** «Om deg» from the reader's memory in the service; nothing when the service has memory off. */
export const aboutYouProps = (a: AssistantState): Partial<SettingsAboutYouProps> => {
  const memory = a.memory;
  if (!memory) return {};
  const t = translator(a.language === 'en' ? 'en' : 'nb');
  const titleOf = (thread: string | null) =>
    thread ? a.threads?.find((one) => one.id === thread)?.title : undefined;
  const itemOf = (m: RememberedItem): SettingsMemory => ({
    id: m.id,
    text: m.text,
    thread: titleOf(m.thread),
  });
  const groups = new Map<string, SettingsMemory[]>();
  for (const m of memory.memories) {
    const title = m.project
      ? (a.projectList?.find((p) => p.id === m.project)?.name ?? t('assembly.memoryFromThreads'))
      : t('assembly.memoryFromThreads');
    groups.set(title, [...(groups.get(title) ?? []), itemOf(m)]);
  }
  const about = memory.about;
  return {
    ...(memory.offers.about
      ? {
          role: { value: about.role ?? '', onChange: (role) => memory.changeAbout({ role }) },
          subjects: {
            values: about.subjects ?? [],
            onAdd: (subject) =>
              memory.changeAbout({ subjects: [...(about.subjects ?? []), subject] }, 0),
            onRemove: (subject) =>
              memory.changeAbout(
                { subjects: (about.subjects ?? []).filter((s) => s !== subject) },
                0,
              ),
          },
          note: { value: about.note ?? '', onChange: (note) => memory.changeAbout({ note }) },
        }
      : {}),
    ...(memory.offers.learn
      ? {
          remember: { on: memory.remember, onChange: memory.setRemember },
          ...(memory.memories.length > 0
            ? {
                memories: {
                  groups: [...groups].map(([title, items]) => ({ title, items })),
                  onForget: (id) => void memory.forget(id),
                  onEdit: memory.edit,
                  onForgetAll: memory.forgetAll,
                },
              }
            : {}),
        }
      : {}),
  };
};
