import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { propsMissingFromPage } from '../docs-props.test-utils.js';

const read = (path: string) => readFileSync(`${import.meta.dirname}/${path}`, 'utf8');
const page = read('../../../../docs/components/projects.html');

describe('the Projects page', () => {
  it.each([
    ['types.ts', 'ProjectItem'],
    ['types.ts', 'ProjectDraft'],
    ['Projects.tsx', 'ProjectsProps'],
    ['ProjectList.tsx', 'ProjectListProps'],
    ['ProjectList.tsx', 'ProjectListEntry'],
    ['ProjectForm.tsx', 'ProjectFormProps'],
    ['ProjectPage.tsx', 'ProjectPageProps'],
    ['ProjectPage.tsx', 'DeleteProjectDialogProps'],
    ['MoveThread.tsx', 'MoveThreadProps'],
  ])('names every field of %s’s %s', (file, name) => {
    expect(propsMissingFromPage(read(file), name, page)).toEqual([]);
  });

  it('lists every variable the projects sheet reads', () => {
    const names = new Set(read('projects.css').match(/--genai-[a-z]+(?:-[a-z]+)+/g));
    expect(names.size).toBeGreaterThan(10);
    expect([...names].filter((name) => !page.includes(`<code>${name}</code>`))).toEqual([]);
  });
});
