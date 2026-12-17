import { describe, expect, it } from 'vitest';
import { noteStorage, type AssistantStorage } from './storage.js';

const storage: AssistantStorage = { read: () => undefined, write: () => {}, remove: () => {} };

describe('where the reader’s note is kept', () => {
  it('keeps each signed-in person’s note under their own key', () => {
    expect(noteStorage(storage, 'kari')).toEqual({ storage, key: 'notes.kari' });
    expect(noteStorage(storage, 'ola').key).not.toBe(noteStorage(storage, 'kari').key);
  });

  it('keeps the note only for the page when nobody is known, so readers never share one', () => {
    expect(noteStorage(storage, undefined).storage).toBeUndefined();
  });
});
