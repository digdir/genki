import { Button, Heading, Tag } from '@digdir/designsystemet-react';
import type { BlockZone } from '@genai/contracts/blocks';
import { XMarkIcon } from '@navikt/aksel-icons';
import { useEffect, useRef, useState } from 'react';
import type { ApiClient } from '../../api';
import { CopyButton } from '../../components/CopyButton';
import { navigate } from '../../hooks';
import { useT, type T } from '../../i18n';
import { OpenClaude } from './ClaudeHandoff';
import { designPath, zoneKey } from './naming';

const places: BlockZone[] = ['main', 'secondary', 'primary'];

const artifactLink = /^https:\/\/\S+$/;

export const newElementPrompt = (
  t: T,
  zone: BlockZone,
  what: string,
  from: { shot?: boolean; html?: string } = {},
) => {
  const html = from.html?.trim() ?? '';
  return [
    t('studio.newPrompt', { zone: t(zoneKey[zone]) }),
    what.trim() ? t('studio.newPromptWhat', { what: what.trim() }) : '',
    from.shot ? t('studio.newPromptShot') : '',
    artifactLink.test(html)
      ? t('studio.newPromptLink', { link: html })
      : html
        ? t('studio.newPromptHtml', { html })
        : '',
  ]
    .filter(Boolean)
    .join(' ');
};

export const useNewArrival = (
  api: ApiClient,
  tenant: string,
  waiting: boolean,
  onArrive: (publisher: string, id: string) => void,
) => {
  const known = useRef<Set<string> | undefined>(undefined);
  useEffect(() => {
    if (!waiting) return undefined;
    let alive = true;
    const poll = async () => {
      const list = await api.design.list(tenant).catch(() => undefined);
      if (!alive || !list) return;
      const keys = list.map((b) => `${b.publisher}/${b.id}`);
      if (!known.current) {
        known.current = new Set(keys);
        return;
      }
      const fresh = list.find((b) => !known.current?.has(`${b.publisher}/${b.id}`));
      if (fresh) onArrive(fresh.publisher, fresh.id);
    };
    void poll();
    const timer = setInterval(() => void poll(), 5000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api, tenant, waiting, onArrive]);
};

const close = () => navigate('/design');
const arrive = (publisher: string, id: string) => navigate(designPath(publisher, id));

export const NewElement = ({ api, tenant }: { api: ApiClient; tenant: string }) => {
  const t = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const [shot, setShot] = useState<{ name: string; url: string } | null>(null);
  const [what, setWhat] = useState('');
  const [html, setHtml] = useState('');
  const [zone, setZone] = useState<BlockZone>('main');
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
  }, []);
  useEffect(
    () => () => {
      if (shot) URL.revokeObjectURL(shot.url);
    },
    [shot],
  );
  useNewArrival(api, tenant, waiting, arrive);
  const prompt = newElementPrompt(t, zone, what, { shot: Boolean(shot), html });
  const given = Boolean(shot || what.trim() || html.trim());
  const pick = (file: File | undefined) => {
    if (file && /^image\/(png|jpeg)$/.test(file.type))
      setShot({ name: file.name, url: URL.createObjectURL(file) });
  };
  return (
    <dialog
      ref={ref}
      className="ds-dialog studio-dialog"
      aria-labelledby="studio-new-h"
      onClose={close}
      onPaste={(e) => pick(e.clipboardData.files[0])}
    >
      <div className="studio-ph">
        <Heading level={2} data-size="xs" id="studio-new-h">
          {t('design.newElement')}
        </Heading>
        <Button
          variant="tertiary"
          data-size="sm"
          icon
          aria-label={t('studio.close')}
          onClick={close}
        >
          <XMarkIcon aria-hidden />
        </Button>
      </div>
      {waiting ? (
        <>
          <div className="studio-sec" role="status">
            <div className="studio-row">
              <strong>{t('studio.waiting')}</strong>
              <Tag data-size="sm" data-color="warning">
                {t('studio.stateWaiting')}
              </Tag>
            </div>
            <span>{t(shot ? 'studio.newWaitingShot' : 'studio.newWaiting')}</span>
            <pre className="studio-hand">{prompt}</pre>
            <div className="studio-row">
              <OpenClaude prompt={prompt} />
              <CopyButton text={prompt} label={t('studio.copy')} />
            </div>
          </div>
          <div className="studio-sec studio-row studio-end">
            <Button variant="tertiary" onClick={() => setWaiting(false)}>
              {t('studio.withdraw')}
            </Button>
          </div>
        </>
      ) : (
        <>
          <div className="studio-sec">
            <div className="studio-fld">
              <label htmlFor="studio-new-what">{t('studio.newWhat')}</label>
              <input
                id="studio-new-what"
                className="studio-cin"
                value={what}
                placeholder={t('studio.newWhatHint')}
                onChange={(e) => setWhat(e.target.value)}
              />
            </div>
            {shot ? (
              <div className="studio-shot">
                <img src={shot.url} alt={t('studio.shotAlt', { name: shot.name })} />
                <Button variant="tertiary" data-size="sm" onClick={() => setShot(null)}>
                  {t('studio.shotSwap')}
                </Button>
              </div>
            ) : (
              <div
                className="studio-drop"
                onDragOver={(e) => e.preventDefault()}
                onDrop={(e) => {
                  e.preventDefault();
                  pick(e.dataTransfer.files[0]);
                }}
              >
                <strong>{t('studio.shotDrop')}</strong>
                <span className="studio-sub">{t('studio.shotPaste')}</span>
                <Button variant="secondary" onClick={() => fileRef.current?.click()}>
                  {t('studio.shotPick')}
                </Button>
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/png,image/jpeg"
                  hidden
                  aria-label={t('studio.shotPick')}
                  onChange={(e) => pick(e.target.files?.[0])}
                />
              </div>
            )}
            <div className="studio-fld">
              <label htmlFor="studio-new-html">{t('studio.newHtml')}</label>
              <textarea
                id="studio-new-html"
                className="studio-cin"
                rows={3}
                value={html}
                onChange={(e) => setHtml(e.target.value)}
              />
            </div>
            <div className="studio-fld">
              <span className="studio-lbl" id="studio-new-zone">
                {t('studio.newWhere')}
              </span>
              <div className="studio-seg" role="group" aria-labelledby="studio-new-zone">
                {places.map((p) => (
                  <button
                    key={p}
                    type="button"
                    aria-pressed={zone === p}
                    onClick={() => setZone(p)}
                  >
                    {t(zoneKey[p])}
                  </button>
                ))}
              </div>
            </div>
            <span className="studio-sub">
              {t('studio.newHint')} <a href="#/design/import">{t('studio.pasteInstead')}</a>
            </span>
          </div>
          <div className="studio-sec studio-row studio-end">
            <Button variant="secondary" onClick={close}>
              {t('design.archiveCancel')}
            </Button>
            {given ? null : <span className="studio-sub">{t('studio.newNeedsOne')}</span>}
            <Button aria-disabled={!given || undefined} onClick={() => given && setWaiting(true)}>
              {t('studio.makeInClaude')}
            </Button>
          </div>
        </>
      )}
    </dialog>
  );
};
