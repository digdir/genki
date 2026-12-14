import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const poolLabel = 'genki-pool';
export const githubHosted = 'ubuntu-latest';
export const poolHours = { from: { hour: 7, minute: 15 }, until: { hour: 17, minute: 30 } };

const weekdays = new Set(['Mon', 'Tue', 'Wed', 'Thu', 'Fri']);

export const osloClock = (now: Date) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Oslo',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return { weekday: part('weekday'), minutes: Number(part('hour')) * 60 + Number(part('minute')) };
};

export const poolIsUp = (now: Date) => {
  const { weekday, minutes } = osloClock(now);
  const from = poolHours.from.hour * 60 + poolHours.from.minute;
  const until = poolHours.until.hour * 60 + poolHours.until.minute;
  return weekdays.has(weekday) && minutes >= from && minutes < until;
};

export const route = (options: {
  switchValue: string | undefined;
  trusted: string | undefined;
  now: Date;
}) =>
  options.switchValue === 'on' && options.trusted === 'true' && poolIsUp(options.now)
    ? poolLabel
    : githubHosted;

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const runner = route({
    switchValue: process.env.CI_AZURE_RUNNERS,
    trusted: process.env.TRUSTED,
    now: new Date(),
  });
  console.log(`runner=${runner}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `runner=${runner}\n`);
}
