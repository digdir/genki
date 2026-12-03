/** One of the reader's projects, as the host maps it from the platform's `UserProject`. */
export interface ProjectItem {
  id: string;
  name: string;
  /** «Hva er målet med prosjektet?»: given to the model in every thread of the project. */
  goal: string;
  /** When the name or the goal last changed, in milliseconds; moving a thread does not change it. */
  updatedAt?: number | undefined;
  /** How many own documents it has, where the platform keeps them; counted on its card. */
  documents?: number | undefined;
}

/** A project's name and goal as the form gives them, with the threads picked to move in. */
export interface ProjectDraft {
  name: string;
  goal: string;
  /** Ids of threads «Tråder du har fra før» moves in; only when the project is made. */
  threads: string[];
  /** Files picked under «Egne dokumenter», uploaded once the project is made. */
  files: File[];
}

/** The platform's limits: a name of 1 to 100 characters, a goal of 1 to 4,000. */
export const projectLimits = { name: 100, goal: 4000 } as const;
