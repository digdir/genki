export const previewViewUri = 'ui://genki-design/preview';
export const previewViewMime = 'text/html;profile=mcp-app';

import { pageShell } from './preview-page.js';

const scriptString = (value: string) => JSON.stringify(value).replaceAll('<', '\\u003c');

let view: string | undefined;
export const previewView = () => {
  view ??= viewOf(pageShell());
  return view;
};

const viewOf = ([head, tail]: readonly [string, string]) => `<!doctype html>
<html lang="nb">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<style>html,body{margin:0}iframe{display:block;border:0;width:100%;height:640px}</style>
</head>
<body>
<iframe id="element" sandbox="" referrerpolicy="no-referrer" title="genki design element"></iframe>
<script>
const frame = document.getElementById('element');
const head = ${scriptString(head)};
const tail = ${scriptString(tail)};
const send = (message) => window.parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
window.addEventListener('message', (event) => {
  if (event.source !== window.parent) return;
  const message = event.data;
  if (!message || message.jsonrpc !== '2.0') return;
  if (message.id === 1 && message.result) send({ method: 'ui/notifications/initialized', params: {} });
  if (message.method === 'ui/notifications/tool-result') {
    const body = message.params && message.params.structuredContent && message.params.structuredContent.body;
    if (typeof body === 'string') frame.srcdoc = head + body + tail;
  }
});
send({
  id: 1,
  method: 'ui/initialize',
  params: {
    protocolVersion: '2026-01-26',
    appInfo: { name: 'genki-design-preview', version: '1.0.0' },
    appCapabilities: {},
  },
});
</script>
</body>
</html>`;
