import type { SettingsAboutYouProps } from '@genai/ui-blocks';
import type { AssistantState } from './useAssistant.js';

/** What «Om deg» shows and saves beyond the sign-in; nothing until memory is wired. */
export const aboutYouProps: (a: AssistantState) => Partial<SettingsAboutYouProps> = () => ({});
