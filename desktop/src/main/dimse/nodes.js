'use strict';
// The DICOM network settings of Spectra Desktop (TASK_PLAN 13, phase 3): this computer's AE title and listener, and
// the PACS servers and devices the user adds. Every value from the page is checked here before it is saved or used.
// Also the plain wording of network errors. No Electron import; test/pacs.test.mjs.
const crypto = require('node:crypto');
const net = require('node:net');
const os = require('node:os');

const DEFAULT_AE_TITLE = 'SPECTRA';
const DEFAULT_PORT = 11112;
const MAX_NODES = 50;
// The implementation identity sent in every association (a UUID-derived UID, DICOM PS3.5 B.2).
const IMPLEMENTATION_CLASS_UID = '2.25.258520959262211354809293206786134607629';
const IMPLEMENTATION_VERSION = 'SPECTRA_DESKTOP';

const string = (value) => (typeof value === 'string' ? value.trim() : '');

/** An AE title: 1–16 characters, no backslash or control characters (DICOM PS3.5, VR AE). Outer spaces are not significant. */
function aeTitle(value) {
  const text = string(value);
  if (!text) return { error: 'Enter an AE title.' };
  if (text.length > 16) return { error: 'An AE title has at most 16 characters.' };
  if (!/^[\x20-\x7e]+$/.test(text) || text.includes('\\')) return { error: 'Use letters, digits and simple punctuation only, without a backslash.' };
  return { value: text };
}

/** An IP address or a computer name. */
function host(value) {
  let text = string(value);
  if (/^\[.+\]$/.test(text)) text = text.slice(1, -1);
  if (!text) return { error: 'Enter the IP address or name of the computer.' };
  if (net.isIP(text)) return { value: text };
  if (/^[\d.]+$/.test(text)) return { error: 'That is not a valid IP address.' };
  const labels = text.split('.');
  if (text.length > 253 || !labels.every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label))) {
    return { error: 'Enter an IP address such as 192.168.1.20, or a computer name.' };
  }
  return { value: text };
}

/** A TCP port, 1–65535. */
function port(value) {
  const number = typeof value === 'string' && /^\s*\d+\s*$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(number) || number < 1 || number > 65535) return { error: 'Enter a port from 1 to 65535.' };
  return { value: number };
}

/**
 * A PACS server or device from the page: { value } or { errors: { field: message } }. Fields: name, aeTitle, host,
 * port, query (search and retrieve from it), retrieve ('get' or 'move'), send (it may send studies to this
 * computer). A new node gets an id; an existing one keeps its id.
 */
function node(input, { ids = [] } = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const errors = {};
  const checked = {};
  for (const [field, check] of [
    ['aeTitle', aeTitle],
    ['host', host],
    ['port', port],
  ]) {
    const result = check(source[field]);
    if (result.error) errors[field] = result.error;
    else checked[field] = result.value;
  }
  const name = string(source.name).replace(/[\x00-\x1f]/g, '').slice(0, 64);
  const query = source.query === true;
  const send = source.send === true;
  if (!query && !send) errors.query = 'Choose what this server or device does.';
  if (Object.keys(errors).length) return { errors };
  const id = typeof source.id === 'string' && ids.includes(source.id) ? source.id : `node-${crypto.randomBytes(6).toString('hex')}`;
  return {
    value: {
      id,
      name: name || checked.aeTitle,
      aeTitle: checked.aeTitle,
      host: checked.host,
      port: checked.port,
      query,
      retrieve: source.retrieve === 'move' ? 'move' : 'get',
      send,
    },
  };
}

/** This computer's DICOM identity from the page: { value: { aeTitle, listen: { enabled, port } } } or { errors }. */
function local(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const listen = source.listen && typeof source.listen === 'object' ? source.listen : {};
  const errors = {};
  const title = aeTitle(source.aeTitle);
  if (title.error) errors.aeTitle = title.error;
  const listenPort = port(listen.port === undefined ? DEFAULT_PORT : listen.port);
  if (listenPort.error) errors.port = listenPort.error;
  if (Object.keys(errors).length) return { errors };
  return { value: { aeTitle: title.value, listen: { enabled: listen.enabled === true, port: listenPort.value } } };
}

/** The saved network settings, with anything invalid dropped: { local, nodes }. */
function readNetwork(saved) {
  const source = saved && typeof saved === 'object' ? saved : {};
  const checkedLocal = local(source.local || { aeTitle: DEFAULT_AE_TITLE });
  const nodes = [];
  for (const entry of Array.isArray(source.nodes) ? source.nodes.slice(0, MAX_NODES) : []) {
    const checked = node(entry, { ids: entry && typeof entry.id === 'string' ? [entry.id] : [] });
    if (checked.value && !nodes.some((other) => other.id === checked.value.id)) nodes.push(checked.value);
  }
  return {
    local: checkedLocal.value || { aeTitle: DEFAULT_AE_TITLE, listen: { enabled: false, port: DEFAULT_PORT } },
    nodes,
  };
}

/** An address as the listener sees it: IPv4 addresses mapped into IPv6 become plain IPv4. */
function normalizeAddress(address) {
  const text = String(address || '').toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(text);
  return mapped ? mapped[1] : text;
}

/** This computer's IPv4 addresses on its networks, for the PACS administrator. */
function localAddresses(interfaces = os.networkInterfaces()) {
  const addresses = [];
  for (const list of Object.values(interfaces || {})) {
    for (const entry of list || []) {
      const family = typeof entry.family === 'number' ? (entry.family === 4 ? 'IPv4' : 'IPv6') : entry.family;
      if (family === 'IPv4' && !entry.internal && !addresses.includes(entry.address)) addresses.push(entry.address);
    }
  }
  return addresses;
}

const STATUS_TEXT = {
  0xa801: 'move-destination',
  0xa701: 'resources',
  0xa702: 'resources',
  0xa700: 'resources',
  0x0122: 'not-supported',
  0x0124: 'not-authorized',
  0xfe00: 'cancelled',
};

/**
 * The words for a network error ({ code, status, reason, source, result }) in a sentence the user can act on.
 * context: { host, port, aeTitle (the PACS), localAeTitle, listenPort, addresses }.
 */
function describeError(error, context = {}) {
  const code = error && error.code;
  const where = context.host ? `${context.host}${context.port ? `:${context.port}` : ''}` : 'the server';
  switch (code) {
    case 'ECONNREFUSED':
      return `Nothing answered at ${where}. Check the port, and that the DICOM service is running there.`;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return `The computer name ${context.host || ''} was not found. Check it, or use its IP address.`.replace('  ', ' ');
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'EADDRNOTAVAIL':
      return `This computer cannot reach ${where}. Check the network or VPN connection.`;
    case 'ETIMEDOUT':
    case 'connect-timeout':
      return `No answer from ${where}. Check the address, and that this computer can reach it (network, VPN or firewall).`;
    case 'ECONNRESET':
    case 'EPIPE':
    case 'closed':
      return 'The connection was closed before the operation finished. Try again.';
    case 'timeout':
      return 'The server stopped answering. Try again.';
    case 'aborted':
      return 'The server ended the connection.';
    case 'cancelled':
      return 'Cancelled.';
    case 'rejected':
      if (error.result === 2) return 'The server is busy. Try again in a moment.';
      if (error.source === 1 && error.reason === 3) {
        return `The server does not accept this computer's AE title (${context.localAeTitle || DEFAULT_AE_TITLE}). Ask its administrator to add it, or change the AE title in DICOM network settings.`;
      }
      if (error.source === 1 && error.reason === 7) return `The server does not use the AE title ${context.aeTitle || ''}. Check the AE title.`.replace('  ', ' ');
      return 'The server refused the connection.';
    case 'no-service':
      return error.service === 'get'
        ? 'This server does not offer C-GET. Choose C-MOVE for it in DICOM network settings.'
        : `This server does not offer ${String(error.service || '').toUpperCase().replace(/^(FIND|MOVE|ECHO)$/, 'C-$1') || 'this service'}.`;
    case 'listener-off':
      return 'C-MOVE needs this computer to receive studies. Turn on "Receive studies" in DICOM network settings, or choose C-GET for this server.';
    case 'EADDRINUSE':
      return `Port ${context.listenPort || ''} is used by another program. Choose another port.`.replace('  ', ' ');
    case 'EACCES':
      return `Spectra Desktop is not allowed to use port ${context.listenPort || ''}. Choose a port above 1024.`.replace('  ', ' ');
    case 'worker':
      return 'The DICOM network service stopped unexpectedly. Try again.';
    case 'status': {
      const kind = STATUS_TEXT[error.status];
      if (kind === 'move-destination') {
        const addresses = (context.addresses || []).join(', ') || 'this computer';
        return `The server does not know where to send the images. Ask its administrator to add this computer as a destination: AE title ${context.localAeTitle || DEFAULT_AE_TITLE}, address ${addresses}, port ${context.listenPort || DEFAULT_PORT}.`;
      }
      if (kind === 'resources') return 'The server could not do this now (out of resources). Narrow the search, or try again later.';
      if (kind === 'not-supported') return 'The server does not support this request.';
      if (kind === 'not-authorized') return 'The server did not allow this request.';
      if (kind === 'cancelled') return 'Cancelled.';
      return `The server could not do this (status ${Number(error.status || 0).toString(16).toUpperCase().padStart(4, '0')}).`;
    }
    default:
      return 'The operation failed.';
  }
}

module.exports = {
  DEFAULT_AE_TITLE,
  DEFAULT_PORT,
  IMPLEMENTATION_CLASS_UID,
  IMPLEMENTATION_VERSION,
  MAX_NODES,
  aeTitle,
  describeError,
  host,
  local,
  localAddresses,
  node,
  normalizeAddress,
  port,
  readNetwork,
};
