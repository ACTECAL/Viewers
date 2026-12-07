'use strict';
// The DICOM network process of Spectra Desktop: an Electron utility process started by service.js. Everything that
// reads data from the network runs here (network.js), so a malformed message or a crash cannot take down the window
// or the library; the main process restarts this one. It writes received images to the folder it is given and
// tells the main process, which imports them into the library.
// Messages in: { type: 'config', dir } first; then { id, type: 'echo' | 'find' | 'retrieve', … }, { type: 'cancel',
// id }, { type: 'listen', aeTitle, port, host, devices } and { type: 'unlisten' }. Messages out: { type: 'result', id,
// ok, value | error }, { type: 'progress', id, … }, { type: 'stored', id?, … } and the listener's events.
// It also runs under Node's child_process (process.send), for test/service.test.mjs.
const network = require('./network');

const parent = process.parentPort || {
  on: (event, listener) => process.on(event, (data) => listener({ data })),
  postMessage: (message) => process.send(message),
};
const post = (message) => parent.postMessage(message);

let dir = null;
let listener = null;
let listening = null;
const jobs = new Map();

const errorOf = (error) => {
  if (error && typeof error.code === 'string') {
    const { code, status, result, source, reason, service } = error;
    return { code, status, result, source, reason, service };
  }
  return { code: 'closed' };
};

async function run(id, work) {
  const controller = new AbortController();
  jobs.set(id, controller);
  try {
    post({ type: 'result', id, ok: true, value: await work(controller.signal) });
  } catch (error) {
    post({ type: 'result', id, ok: false, error: errorOf(error) });
  } finally {
    jobs.delete(id);
  }
}

function ensureListener() {
  if (listener) return listener;
  listener = new network.Listener({ dir });
  listener.on('stored', (event) => post({ type: 'stored', ...event }));
  listener.on('association', (event) => post({ type: 'association', ...event }));
  listener.on('refused', (event) => post({ type: 'refused', ...event }));
  return listener;
}

async function listen({ aeTitle, port, host, devices }) {
  const instance = ensureListener();
  instance.configure({ aeTitle, devices });
  const wanted = `${host || ''}:${port}`;
  if (listening === wanted && instance.server) {
    post({ type: 'listener', state: 'listening', port });
    return;
  }
  await instance.stop();
  listening = null;
  try {
    const result = await instance.start({ port, host });
    listening = wanted;
    post({ type: 'listener', state: 'listening', port: result.port });
  } catch (error) {
    post({ type: 'listener', state: 'error', port, error: errorOf(error) });
  }
}

parent.on('message', (event) => {
  const message = (event && event.data) || {};
  switch (message.type) {
    case 'config':
      dir = message.dir;
      break;
    case 'echo':
      run(message.id, (signal) => network.echo(message.target, message.local, { signal }));
      break;
    case 'find':
      run(message.id, (signal) => network.find(message.target, message.local, message.search, { signal, limit: message.limit }));
      break;
    case 'retrieve':
      run(message.id, (signal) =>
        network.retrieve(message.target, message.local, message.studyUID, {
          method: message.method,
          dir,
          signal,
          onProgress: (progress) => post({ type: 'progress', id: message.id, ...progress }),
          onStored: (stored) => post({ type: 'stored', id: message.id, ...stored }),
        })
      );
      break;
    case 'cancel': {
      const controller = jobs.get(message.id);
      if (controller) controller.abort();
      break;
    }
    case 'listen':
      listen(message).catch(() => post({ type: 'listener', state: 'error', port: message.port, error: { code: 'listen' } }));
      break;
    case 'unlisten':
      listening = null;
      (listener ? listener.stop() : Promise.resolve()).then(() => post({ type: 'listener', state: 'stopped' }));
      break;
    default:
      break;
  }
});

post({ type: 'ready' });
