import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

const [url, localIndex] = process.argv.slice(2);
const base = new URL(url);
const digest = data => createHash('sha256').update(data).digest('hex');
const expected = digest(await readFile(localIndex));
let matched = false;
for (let attempt = 0; attempt < 12 && !matched; attempt++) {
 const response = await fetch(new URL('?check=' + expected, base), {signal: AbortSignal.timeout(15000)});
 matched = response.ok && digest(Buffer.from(await response.arrayBuffer())) === expected;
 if (!matched) await delay(5000);
}
assert.ok(matched, 'The player URL must serve the expected release');

const profile = await mkdtemp(join(tmpdir(), 'hd2d-guest-'));
const chrome = spawn(process.env.CHROME_EXE || 'google-chrome', [
 '--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
 '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
], {stdio: 'ignore'});
const closed = new Promise(resolve => chrome.once('close', resolve));
let socket;
try {
 let port;
 for (let i = 0; !port && i < 60; i++) {
  await delay(200);
  port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(s => Number(s.split('\n')[0])).catch(() => 0);
 }
 assert.ok(port, 'Chrome did not start');
 const tab = await (await fetch('http://127.0.0.1:' + port + '/json/new?about:blank', {method: 'PUT'})).json();
 socket = new WebSocket(tab.webSocketDebuggerUrl);
 await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = fail; });
 const pending = new Map();
 let serial = 0;
 socket.onmessage = ({data}) => {
  const message = JSON.parse(data);
  pending.get(message.id)?.(message);
  pending.delete(message.id);
 };
 function send(method, params) {
  const id = ++serial;
  return new Promise((ok, fail) => {
   pending.set(id, m => m.error ? fail(Error(m.error.message)) : ok(m.result));
   socket.send(JSON.stringify({id, method, params}));
  });
 }
 async function evaluate(expression) {
  const result = await send('Runtime.evaluate', {expression, returnByValue: true});
  if (result.exceptionDetails) throw Error(result.exceptionDetails.text);
  return result.result.value;
 }
 async function waitFor(expression) {
  for (let i = 0; i < 180; i++) {
   const value = await evaluate(expression);
   if (value) return value;
   await delay(250);
  }
  throw Error('Chrome timed out waiting for ' + expression);
 }
 for (const act of [0, 6, 8, 12]) {
  await send('Page.navigate', {url: base.href});
  await waitFor("document.querySelector('[data-do=more]')?.click(), !!document.querySelector('[data-do=chapters]')");
  await evaluate("document.querySelector('[data-do=chapters]').click()");
  await waitFor("!!document.querySelector('.chapterHero h1')");
  await evaluate("for (let i=0;i<" + act + ";i++) document.querySelector('[data-do=chapterNext]').click()");
  const chapter = await evaluate("document.querySelector('.chapterHero h1').innerText");
  await evaluate("document.querySelector('[data-do=chapterOpen]').click()");
  await waitFor("!!document.querySelector('.stageChoices button:not([disabled])')");
  await evaluate("document.querySelector('.stageChoices button:not([disabled])').click()");
  await waitFor("document.querySelector('#stage')?.dataset.screen === 'story' && document.querySelector('#curtain')?.hidden");
  console.log('HD2D_GUEST', base.href, act, chapter);
 }
} finally {
 socket?.close();
 chrome.kill();
 await closed;
 await rm(profile, {recursive: true, force: true});
}
