'use strict';
// DICOM networking (TASK_PLAN 13, phase 3) with dcmjs-dimse: C-ECHO, C-FIND (studies), and C-GET or C-MOVE of whole
// studies as a client; and a listener (C-STORE SCP) that only the devices in the user's list can send to. Images
// are written to files as they arrive (storage.js). Runs in the DICOM network process (worker.js);
// test/network.test.mjs runs it in Node against a test PACS.
const crypto = require('node:crypto');
const dns = require('node:dns');
const { EventEmitter } = require('node:events');
const net = require('node:net');
const dimse = require('dcmjs-dimse');
const { Store } = require('./storage');
const { MAX_RESULTS, findKeys, studyRows } = require('./query');
const { IMPLEMENTATION_CLASS_UID, IMPLEMENTATION_VERSION, normalizeAddress } = require('./nodes');

const { Client, Implementation, Scp } = dimse;
const { CEchoRequest, CFindRequest, CGetRequest, CMoveRequest } = dimse.requests;
const { CEchoResponse, CFindResponse, CGetResponse, CMoveResponse, CStoreResponse } = dimse.responses;
const { PresentationContext } = dimse.association;
const { PresentationContextResult, RejectReason, RejectResult, RejectSource, SopClass, Status, TransferSyntax } = dimse.constants;

Implementation.setImplementationClassUid(IMPLEMENTATION_CLASS_UID);
Implementation.setImplementationVersion(IMPLEMENTATION_VERSION);

// Connecting and association, then the longest silence allowed while an operation runs. Some PACS send no
// progress during a C-MOVE, so it may be quiet for long.
const ASSOCIATE_MS = 15000;
const IDLE_MS = { echo: 15000, find: 60000, get: 5 * 60000, move: 30 * 60000 };
const MAX_ASSOCIATIONS = 8;
const ADDRESS_CACHE_MS = 30000;
const STORAGE_PREFIX = '1.2.840.10008.5.1.4.1.1.';

const UNCOMPRESSED = [TransferSyntax.ExplicitVRLittleEndian, TransferSyntax.ImplicitVRLittleEndian];
// Encapsulated transfer syntaxes the viewer decodes (cornerstone's DICOM image loader), lossless first.
const COMPRESSED = [
  TransferSyntax.JpegLossless,
  '1.2.840.10008.1.2.4.57',
  TransferSyntax.JpegLsLossless,
  TransferSyntax.Jpeg2000Lossless,
  TransferSyntax.HtJpeg2000Lossless,
  TransferSyntax.HtJpeg2000LosslessRpcl,
  TransferSyntax.RleLossless,
  TransferSyntax.JpegBaseline,
  '1.2.840.10008.1.2.4.51',
  TransferSyntax.JpegLsLossy,
  TransferSyntax.Jpeg2000Lossy,
  TransferSyntax.HtJpeg2000Lossy,
];
// What the listener accepts, in any order the sender proposes.
const RECEIVABLE = [...UNCOMPRESSED, TransferSyntax.DeflatedExplicitVRLittleEndian, TransferSyntax.ExplicitVRBigEndian, ...COMPRESSED];
// Image storage classes that also get a context with the compressed syntaxes in a C-GET, so that a PACS can send
// them as stored. The others come uncompressed. 22 contexts, with the 60 dcmjs-dimse proposes: 82 of 128.
const COMPRESSED_CLASSES = [
  '1.2.840.10008.5.1.4.1.1.2', // CT
  '1.2.840.10008.5.1.4.1.1.2.1', // Enhanced CT
  '1.2.840.10008.5.1.4.1.1.4', // MR
  '1.2.840.10008.5.1.4.1.1.4.1', // Enhanced MR
  '1.2.840.10008.5.1.4.1.1.1', // CR
  '1.2.840.10008.5.1.4.1.1.1.1', // DX for presentation
  '1.2.840.10008.5.1.4.1.1.1.1.1', // DX for processing
  '1.2.840.10008.5.1.4.1.1.1.2', // Mammography for presentation
  '1.2.840.10008.5.1.4.1.1.1.2.1', // Mammography for processing
  '1.2.840.10008.5.1.4.1.1.1.3', // Intra-oral X-ray
  '1.2.840.10008.5.1.4.1.1.13.1.3', // Breast tomosynthesis
  '1.2.840.10008.5.1.4.1.1.6.1', // Ultrasound
  '1.2.840.10008.5.1.4.1.1.3.1', // Ultrasound multi-frame
  '1.2.840.10008.5.1.4.1.1.20', // Nuclear medicine
  '1.2.840.10008.5.1.4.1.1.128', // PET
  '1.2.840.10008.5.1.4.1.1.12.1', // X-ray angiography
  '1.2.840.10008.5.1.4.1.1.12.2', // X-ray radiofluoroscopy
  '1.2.840.10008.5.1.4.1.1.7', // Secondary capture
  '1.2.840.10008.5.1.4.1.1.7.2', // Multi-frame grayscale byte SC
  '1.2.840.10008.5.1.4.1.1.7.3', // Multi-frame grayscale word SC
  '1.2.840.10008.5.1.4.1.1.7.4', // Multi-frame true colour SC
  '1.2.840.10008.5.1.4.1.1.77.1.4', // VL photographic
];

const isPending = (status) => status === Status.Pending || status === 0xff01;
const isWarning = (status) => (status & 0xf000) === 0xb000;
const failure = (code, extra = {}) => Object.assign({ code }, extra);
const count = (value) => (Number.isInteger(value) && value >= 0 ? value : null);
const SOCKET_CODES = /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|EADDRNOTAVAIL|ECONNRESET|EPIPE)\b/;

function codeFrom(error) {
  const message = String((error && error.message) || error || '');
  const match = SOCKET_CODES.exec(message);
  if (match) return match[1];
  return /timeout/i.test(message) ? 'timeout' : 'closed';
}

function compressedContexts() {
  return COMPRESSED_CLASSES.map((sopClass) => {
    const context = new PresentationContext(0, sopClass);
    COMPRESSED.forEach((syntax) => context.addTransferSyntaxUid(syntax));
    return context;
  });
}

/**
 * One association: connects to target ({ host, port, aeTitle }) as localAeTitle, performs the requests and releases.
 * Resolves to the accepted association; rejects with { code, … } (see nodes.js describeError). store: received
 * images in a C-GET ({ create, finish, complete }). onClient(client) gets the dcmjs-dimse client, for C-CANCEL.
 */
function associate(target, localAeTitle, { requests, idleMs, contexts = [], store, signal, onClient }) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(failure('cancelled'));
      return;
    }
    const client = new Client();
    requests.forEach((request) => client.addRequest(request));
    contexts.forEach((context) => client.addAdditionalPresentationContext(context, true));
    let problem = null;
    let accepted = null;
    let settled = false;
    let socketCode = null;
    const fail = (error) => {
      if (!problem) problem = error;
    };
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onCancel);
      if (problem) reject(problem);
      else resolve(accepted);
    };
    const stop = () => {
      try {
        client.abort();
      } catch {
        settle();
      }
    };
    const timer = setTimeout(() => {
      fail(failure(accepted ? 'timeout' : socketCode || 'connect-timeout'));
      stop();
      // A connection still being made is only destroyed; make sure the promise settles.
      setTimeout(settle, 2000);
    }, ASSOCIATE_MS);
    const onCancel = () => {
      fail(failure('cancelled'));
      stop();
      setTimeout(settle, 2000);
    };
    client.on('associationAccepted', (association) => {
      accepted = association;
      clearTimeout(timer);
    });
    client.on('associationRejected', (rejection) => fail(failure('rejected', { result: rejection.result, source: rejection.source, reason: rejection.reason })));
    client.on('abort', () => fail(failure('aborted')));
    client.on('networkError', (error) => fail(failure(socketCode || codeFrom(error))));
    client.on('closed', settle);
    if (store) {
      client.on('cStoreRequest', (request, callback) => {
        store.complete(request).then(
          (status) => {
            const response = CStoreResponse.fromRequest(request);
            response.setStatus(status);
            callback(response);
          },
          () => {
            const response = CStoreResponse.fromRequest(request);
            response.setStatus(0xa700);
            callback(response);
          }
        );
      });
    }
    if (signal) signal.addEventListener('abort', onCancel, { once: true });
    try {
      client.send(target.host, target.port, localAeTitle, target.aeTitle, { connectTimeout: idleMs, associationTimeout: ASSOCIATE_MS, pduTimeout: idleMs });
    } catch {
      fail(failure('closed'));
      settle();
      return;
    }
    const network = client.network;
    // Before the library's own listener, which reports the error without its code.
    if (network && network.socket) network.socket.prependListener('error', (error) => (socketCode = (error && error.code) || socketCode));
    if (store && network) {
      network.createStoreWritableStream = (context, request) => store.create(context, request);
      network.createDatasetFromStoreWritableStream = (writable, context, callback) => store.finish(writable, context, callback);
    }
    if (onClient) onClient(client);
  });
}

// When a request got no final answer: the server did not accept its service, or the connection ended early.
function unanswered(association, request, service) {
  const context = association && association.getAcceptedPresentationContextFromRequest(request);
  return context ? failure('closed') : failure('no-service', { service });
}

/** C-ECHO: resolves to { ms }. */
async function echo(target, local, { signal } = {}) {
  const started = Date.now();
  const request = new CEchoRequest();
  let status = null;
  request.on('response', (response) => (status = response.getStatus()));
  const association = await associate(target, local.aeTitle, { requests: [request], idleMs: IDLE_MS.echo, signal });
  if (status === null) throw unanswered(association, request, 'echo');
  if (status !== Status.Success) throw failure('status', { status });
  return { ms: Date.now() - started };
}

/** C-FIND for studies: resolves to { studies, truncated, ms }. At most `limit` answers are kept. */
async function find(target, local, search, { signal, limit = MAX_RESULTS } = {}) {
  const started = Date.now();
  const request = CFindRequest.createStudyFindRequest(findKeys(search));
  const answers = [];
  let final = null;
  let truncated = false;
  let client = null;
  request.on('response', (response) => {
    const status = response.getStatus();
    if (!isPending(status)) {
      final = status;
      return;
    }
    if (!response.hasDataset()) return;
    if (answers.length < limit) {
      answers.push(response.getDataset().getElements());
      return;
    }
    if (truncated) return;
    // Enough: ask the server to stop (C-CANCEL), and end the association if it does not.
    truncated = true;
    try {
      client.cancel(request);
    } catch {
      // Already closing.
    }
    setTimeout(() => {
      if (final === null && client) {
        try {
          client.abort();
        } catch {
          // Already closed.
        }
      }
    }, 3000);
  });
  let association;
  try {
    association = await associate(target, local.aeTitle, { requests: [request], idleMs: IDLE_MS.find, signal, onClient: (value) => (client = value) });
  } catch (error) {
    if (!(truncated && (error.code === 'aborted' || error.code === 'closed'))) throw error;
  }
  if (final === null && !truncated) throw unanswered(association, request, 'find');
  if (final !== null && final !== Status.Success && final !== Status.Cancel && !truncated) throw failure('status', { status: final });
  return { studies: studyRows(answers, search), truncated, ms: Date.now() - started };
}

/**
 * C-GET (method 'get': the images come back on the same association) or C-MOVE ('move': the server sends them to
 * this computer's listener) of one study. Resolves to { status, completed, failed, warnings, stored }; onProgress
 * gets the server's counts, onStored each image received in a C-GET ({ file, studyUID, sopUID, size }).
 */
async function retrieve(target, local, studyUID, { method = 'get', dir, signal, onProgress, onStored } = {}) {
  const move = method === 'move';
  const request = move ? CMoveRequest.createStudyMoveRequest(local.aeTitle, studyUID) : CGetRequest.createStudyGetRequest(studyUID);
  let final = null;
  let counts = { remaining: null, completed: 0, failed: 0, warnings: 0 };
  let stored = 0;
  request.on('response', (response) => {
    const status = response.getStatus();
    counts = {
      remaining: count(response.getRemaining()),
      completed: count(response.getCompleted()) ?? counts.completed,
      failed: count(response.getFailures()) ?? counts.failed,
      warnings: count(response.getWarnings()) ?? counts.warnings,
    };
    if (isPending(status)) {
      if (onProgress) onProgress({ ...counts, stored });
    } else {
      final = status;
    }
  });
  let store = null;
  if (!move) {
    const files = new Store(dir, { sourceAeTitle: target.aeTitle });
    store = {
      create: (context, storeRequest) => files.create(context, storeRequest),
      finish: (writable, context, callback) => files.finish(writable, context, callback),
      complete: async (storeRequest) => {
        const result = await files.complete(storeRequest);
        if (result.file) {
          stored += 1;
          if (onStored) onStored({ file: result.file, studyUID: result.record.studyUID, sopUID: result.record.sopUID, size: result.size });
          if (onProgress) onProgress({ ...counts, stored });
        }
        return result.status;
      },
    };
  }
  const association = await associate(target, local.aeTitle, {
    requests: [request],
    idleMs: move ? IDLE_MS.move : IDLE_MS.get,
    contexts: move ? [] : compressedContexts(),
    store,
    signal,
  });
  if (final === null) throw unanswered(association, request, move ? 'move' : 'get');
  if (final === Status.Cancel) throw failure('cancelled');
  if (final !== Status.Success && !isWarning(final) && !(counts.completed > 0)) throw failure('status', { status: final });
  return { status: final, ...counts, stored };
}

/**
 * The listener (C-STORE SCP). Only devices in its list can send: a connection is closed unless it comes from the
 * address of a listed device, and an association is rejected unless the calling AE title is that device's and the
 * called AE title is this computer's. It accepts storage of any image or document class, and C-ECHO, and nothing
 * else. Events: 'stored' { key, device, file, studyUID, sopUID, size }, 'association' { event: 'start' | 'end', key,
 * device, address, received }, 'refused' { address, aeTitle, reason: 'address' | 'calling' | 'called' | 'busy' }.
 */
class Listener extends EventEmitter {
  constructor({ dir }) {
    super();
    this.dir = dir;
    this.aeTitle = '';
    this.devices = [];
    this.server = null;
    this.scps = new Set();
    this.addresses = new Map();
  }

  /** The AE title and the devices that may send: [{ id, name, aeTitle, host }]. Takes effect for new connections. */
  configure({ aeTitle, devices }) {
    this.aeTitle = String(aeTitle || '').trim();
    this.devices = (devices || []).map((device) => ({ id: device.id, name: device.name, aeTitle: String(device.aeTitle || '').trim(), host: device.host }));
    this.addresses.clear();
  }

  async addressesOf(host) {
    const cached = this.addresses.get(host);
    if (cached && Date.now() - cached.at < ADDRESS_CACHE_MS) return cached.list;
    let list = [];
    if (net.isIP(host)) list = [normalizeAddress(host)];
    else {
      try {
        list = (await dns.promises.lookup(host, { all: true })).map((entry) => normalizeAddress(entry.address));
      } catch {
        list = [];
      }
    }
    this.addresses.set(host, { at: Date.now(), list });
    return list;
  }

  /** The listed devices at an address. */
  async devicesAt(address) {
    const found = [];
    for (const device of this.devices) if ((await this.addressesOf(device.host)).includes(address)) found.push(device);
    return found;
  }

  /** Starts listening on port (on every interface, or only on host): resolves to { port }; rejects with { code }. */
  start({ port, host }) {
    return new Promise((resolve, reject) => {
      const server = net.createServer((socket) => this.accept(socket));
      server.maxConnections = MAX_ASSOCIATIONS * 2;
      server.once('error', (error) => reject(failure((error && error.code) || 'listen')));
      server.listen({ port, host: host || undefined }, () => {
        server.removeAllListeners('error');
        server.on('error', () => {});
        this.server = server;
        resolve({ port: server.address().port });
      });
    });
  }

  stop() {
    return new Promise((resolve) => {
      for (const scp of this.scps) scp.close();
      this.scps.clear();
      if (!this.server) {
        resolve();
        return;
      }
      const server = this.server;
      this.server = null;
      server.close(() => resolve());
    });
  }

  accept(socket) {
    socket.on('error', () => {});
    socket.pause();
    const address = normalizeAddress(socket.remoteAddress);
    if (this.scps.size >= MAX_ASSOCIATIONS) {
      socket.destroy();
      this.emit('refused', { address, aeTitle: '', reason: 'busy' });
      return;
    }
    this.devicesAt(address).then((devices) => {
      if (socket.destroyed) return;
      if (!devices.length) {
        socket.destroy();
        this.emit('refused', { address, aeTitle: '', reason: 'address' });
        return;
      }
      const scp = new ListenerScp(socket, {
        connectTimeout: 60000,
        associationTimeout: 20000,
        pduTimeout: 60000,
        customOptions: { listener: this, address, devices },
      });
      // The library starts these clocks on a client's "connect", which an accepted socket never emits.
      scp.connected = true;
      scp.connectedTime = Date.now();
      this.scps.add(scp);
      scp.on('networkError', () => scp.close());
      scp.on('close', () => {
        this.scps.delete(scp);
        scp.finishAssociation('closed');
      });
      socket.resume();
    });
  }
}

class ListenerScp extends Scp {
  constructor(socket, opts) {
    super(socket, opts);
    this.context = opts.customOptions;
    this.key = crypto.randomUUID();
    this.device = null;
    this.store = null;
    this.received = 0;
    this.started = false;
    this.ended = false;
  }

  associationRequested(association) {
    this.association = association;
    const { listener, address, devices } = this.context;
    const called = String(association.getCalledAeTitle() || '').trim();
    const calling = String(association.getCallingAeTitle() || '').trim();
    if (called !== listener.aeTitle) {
      listener.emit('refused', { address, aeTitle: calling, reason: 'called' });
      this.sendAssociationReject(RejectResult.Permanent, RejectSource.ServiceUser, RejectReason.CalledAeNotRecognized);
      return;
    }
    const device = devices.find((entry) => entry.aeTitle === calling);
    if (!device) {
      listener.emit('refused', { address, aeTitle: calling, reason: 'calling' });
      this.sendAssociationReject(RejectResult.Permanent, RejectSource.ServiceUser, RejectReason.CallingAeNotRecognized);
      return;
    }
    this.device = device;
    this.store = new Store(listener.dir, { sourceAeTitle: calling });
    for (const { id } of association.getPresentationContexts()) {
      const context = association.getPresentationContext(id);
      const abstract = context.getAbstractSyntaxUid();
      const allowed = abstract === SopClass.Verification ? UNCOMPRESSED : abstract.startsWith(STORAGE_PREFIX) ? RECEIVABLE : null;
      const chosen = allowed && context.getTransferSyntaxUids().find((syntax) => allowed.includes(syntax));
      if (!allowed) context.setResult(PresentationContextResult.RejectAbstractSyntaxNotSupported);
      else if (!chosen) context.setResult(PresentationContextResult.RejectTransferSyntaxesNotSupported);
      else context.setResult(PresentationContextResult.Accept, chosen);
    }
    this.sendAssociationAccept();
    this.started = true;
    listener.emit('association', { event: 'start', key: this.key, device: this.publicDevice(), address });
  }

  publicDevice() {
    return this.device ? { id: this.device.id, name: this.device.name, aeTitle: this.device.aeTitle } : null;
  }

  createStoreWritableStream(context, request) {
    return this.store.create(context, request);
  }

  createDatasetFromStoreWritableStream(writable, context, callback) {
    this.store.finish(writable, context, callback);
  }

  cEchoRequest(request, callback) {
    const response = CEchoResponse.fromRequest(request);
    response.setStatus(Status.Success);
    callback(response);
  }

  cStoreRequest(request, callback) {
    const { listener } = this.context;
    this.store.complete(request).then(
      (result) => {
        if (result.file) {
          this.received += 1;
          listener.emit('stored', {
            key: this.key,
            device: this.publicDevice(),
            file: result.file,
            studyUID: result.record.studyUID,
            sopUID: result.record.sopUID,
            size: result.size,
          });
        }
        const response = CStoreResponse.fromRequest(request);
        response.setStatus(result.status);
        callback(response);
      },
      () => {
        const response = CStoreResponse.fromRequest(request);
        response.setStatus(0xa700);
        callback(response);
      }
    );
  }

  // Not offered: their contexts are rejected at association, so these only answer a peer that sends them anyway.
  cFindRequest(request, callback) {
    const response = CFindResponse.fromRequest(request);
    response.setStatus(Status.SopClassNotSupported);
    callback([response]);
  }

  cMoveRequest(request, callback) {
    const response = CMoveResponse.fromRequest(request);
    response.setStatus(Status.SopClassNotSupported);
    callback([response]);
  }

  cGetRequest(request, callback) {
    const response = CGetResponse.fromRequest(request);
    response.setStatus(Status.SopClassNotSupported);
    callback([response]);
  }

  associationReleaseRequested() {
    this.sendAssociationReleaseResponse();
    this.finishAssociation('released');
  }

  abort() {
    this.finishAssociation('aborted');
  }

  finishAssociation(how) {
    if (!this.started || this.ended) return;
    this.ended = true;
    this.context.listener.emit('association', { event: 'end', key: this.key, device: this.publicDevice(), address: this.context.address, received: this.received, how });
  }
}

module.exports = { COMPRESSED, COMPRESSED_CLASSES, IDLE_MS, Listener, RECEIVABLE, compressedContexts, echo, find, retrieve };
