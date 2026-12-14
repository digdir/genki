import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(import.meta.dirname, '..');

export const imagesIn = (sources: string[]): string[] => {
  const images = new Set<string>();
  const pattern = /new\s+(?:PostgreSqlContainer|GenericContainer)\(\s*['"]([^'"]+)['"]/g;
  for (const source of sources) {
    for (const match of source.matchAll(pattern)) if (match[1]) images.add(match[1]);
  }
  return [...images].sort();
};

export const ryukIn = (sources: string[]): string | undefined => {
  for (const source of sources) {
    const match = /testcontainers\/ryuk:[\w.-]+/.exec(source);
    if (match) return match[0];
  }
  return undefined;
};

const testcontainersBuild = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testcontainersBuild(path));
    else if (entry.name.endsWith('.js')) out.push(readFileSync(path, 'utf8'));
  }
  return out;
};

export const testImages = (): string[] => {
  const files = execFileSync('git', ['ls-files', '*.ts', '*.tsx'], { cwd: root, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const images = imagesIn(files.map((file) => readFileSync(join(root, file), 'utf8')));
  if (images.length === 0) throw new Error('no test container images found');
  const ryuk = ryukIn(testcontainersBuild(join(root, 'node_modules/testcontainers/build')));
  if (!ryuk) throw new Error('the Ryuk image of testcontainers was not found; run npm ci first');
  return [...images, ryuk];
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  console.log(testImages().join('\n'));
}
