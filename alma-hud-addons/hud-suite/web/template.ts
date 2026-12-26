import fs from 'node:fs';
import path from 'node:path';

const navigationCss = `
  body[data-view="goals"] #pane-goals { display:flex; overflow:auto; overscroll-behavior:contain }
  #mainSeg { min-width:0; flex-shrink:1; overflow-x:auto; scrollbar-width:none }
  #mainSeg::-webkit-scrollbar { display:none }
  #navBack { cursor:pointer; border-radius:99px; color:var(--text);
    background:var(--shade); padding:5px 10px; border:1px solid var(--edge); font-size:12px }
  #navBack { flex:none; align-self:flex-start; margin:4px 8px }
  #navBack:hover { background:var(--hover) }
`;

export function buildInlineHtml(webDir: string, inlineAvatars: Record<string, string>, bootObj: Record<string, unknown>): string {
  const css = fs.readFileSync(path.join(webDir, 'styles.css'), 'utf8');
  const goalsCss = fs.readFileSync(path.join(webDir, 'goals.css'), 'utf8');
  const workbookCss = fs.readFileSync(path.join(webDir, 'workbook.css'), 'utf8');
  const workbookJs = fs.readFileSync(path.join(webDir, 'workbook.js'), 'utf8');
  const goalsJs = fs.readFileSync(path.join(webDir, 'goals.js'), 'utf8');
  const js = fs.readFileSync(path.join(webDir, 'app.js'), 'utf8');
  const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, '\\u003c');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Alma × HUD 三合一工作台</title>
  <style>${css}</style>
  <style>${goalsCss.replace(/<\/style/gi, '<\\/style')}</style>
  <style>${workbookCss.replace(/<\/style/gi, '<\\/style')}</style>
  <style>${navigationCss}</style>
</head>
<body data-palette="linen" data-theme="light" data-power="ac" data-view="hudchat" data-flow-layout="vertical">
  <div id="app"></div>
  <script>window.__HUD_BOOT__ = ${safeJson(bootObj)}; window.__HUD_AVATARS__ = ${safeJson(inlineAvatars)};</script>
  <script>${goalsJs.replace(/<\/script/gi, '<\\/script')}</script>
  <script>${workbookJs.replace(/<\/script/gi, '<\\/script')}</script>
  <script>${js}</script>
</body>
</html>`;
}

export function buildHttpHtml(bootJson: string): string {
  const safeBoot = bootJson.replace(/</g, '\\u003c');
  const tok = encodeURIComponent(JSON.parse(bootJson).token || '');
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Alma × HUD 三合一工作台</title>
  <link rel="stylesheet" href="/styles.css?token=${tok}" />
  <link rel="stylesheet" href="/goals.css?token=${tok}" />
  <link rel="stylesheet" href="/workbook.css?token=${tok}" />
  <style>${navigationCss}</style>
</head>
<body data-palette="linen" data-theme="light" data-power="ac" data-view="hudchat" data-flow-layout="vertical">
  <div id="app"></div>
  <script>window.__HUD_BOOT__ = ${safeBoot};</script>
  <script src="/goals.js?token=${tok}"></script>
  <script src="/workbook.js?token=${tok}"></script>
  <script src="/app.js?token=${tok}"></script>
</body>
</html>`;
}
