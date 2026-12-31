import { beforeAll, describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { dataEn } from '../../mock/techniques-en';
import { plainDigdirTechnique } from './plain';

interface Seeded {
  id: string;
  name: string;
  purpose: string;
}

let seeded: Seeded[] = [];
beforeAll(async () => {
  const fs = (await import(/* @vite-ignore */ `node:${'fs'}`)) as {
    readdirSync: (path: URL) => string[];
    readFileSync: (path: URL, encoding: 'utf8') => string;
  };
  const dir = new URL('../../../../api/config/local/techniques/', import.meta.url);
  seeded = fs
    .readdirSync(dir)
    .filter((file) => file.endsWith('.yaml'))
    .map((file) => {
      const doc = parse(fs.readFileSync(new URL(file, dir), 'utf8')) as {
        metadata: { id: string; name: string };
        spec: { purpose: string };
      };
      return { id: doc.metadata.id, name: doc.metadata.name, purpose: doc.spec.purpose };
    });
});

describe('seeded Digdir techniques', () => {
  it('each have a plain name and line in bokmål and English', () => {
    const missing = seeded.flatMap((t) =>
      (['nb', 'en'] as const)
        .filter((locale) => !plainDigdirTechnique(t.id, locale))
        .map((locale) => `${t.id} ${locale}`),
    );
    expect(missing).toEqual([]);
  });

  it('the English data map turns the bokmål name and line of ka-agent and ka-svar into the English ones', () => {
    for (const id of ['ka-agent', 'ka-svar']) {
      const nb = plainDigdirTechnique(id, 'nb');
      const en = plainDigdirTechnique(id, 'en');
      expect([dataEn[nb?.name ?? ''], dataEn[nb?.line ?? '']], id).toEqual([en?.name, en?.line]);
    }
  });

  it('carry the plain bokmål name and line the portal shows', () => {
    const plain = seeded.filter((t) => plainDigdirTechnique(t.id, 'nb'));
    expect(plain.length).toBeGreaterThan(20);
    for (const technique of plain) {
      const nb = plainDigdirTechnique(technique.id, 'nb');
      expect({ id: technique.id, name: technique.name, purpose: technique.purpose }).toEqual({
        id: technique.id,
        name: nb?.name,
        purpose: nb?.line,
      });
    }
  });
});
