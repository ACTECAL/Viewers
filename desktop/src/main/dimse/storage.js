'use strict';
// Images received over the network (C-STORE, during C-GET and C-MOVE, and from devices that send to this computer):
// each one is written straight to a file as it arrives, behind a file meta header made from the C-STORE command and
// the accepted transfer syntax. The image is therefore stored exactly as sent, never decoded or re-encoded, and a
// large one is never held in memory. The file is checked before the sender is told it was stored.
// Used by network.js in the DICOM network process; test/network.test.mjs.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const dcmjs = require('dcmjs');
const { Dataset } = require('dcmjs-dimse');
const { readHeader } = require('../dicomfile');
const { IMPLEMENTATION_CLASS_UID, IMPLEMENTATION_VERSION } = require('./nodes');

const { DicomDict, DicomMetaDictionary } = dcmjs.data;
const HEADER_BYTES = 4 * 1024 * 1024;
const WHOLE_BYTES = 256 * 1024 * 1024;

// C-STORE response statuses (DICOM PS3.4 B.2.3).
const STORE_STATUS = Object.freeze({ success: 0x0000, outOfResources: 0xa700, mismatch: 0xa900, cannotUnderstand: 0xc000 });

/** A DICOM PS3.10 file meta header: preamble, "DICM" and group 0002, for a dataset that follows as received. */
function metaHeader({ sopClassUID, sopInstanceUID, transferSyntaxUID, sourceAeTitle }) {
  const meta = {
    FileMetaInformationVersion: new Uint8Array([0, 1]).buffer,
    MediaStorageSOPClassUID: sopClassUID,
    MediaStorageSOPInstanceUID: sopInstanceUID,
    TransferSyntaxUID: transferSyntaxUID,
    ImplementationClassUID: IMPLEMENTATION_CLASS_UID,
    ImplementationVersionName: IMPLEMENTATION_VERSION,
  };
  if (sourceAeTitle) meta.SourceApplicationEntityTitle = sourceAeTitle;
  const dict = new DicomDict(DicomMetaDictionary.denaturalizeDataset(meta));
  dict.dict = {};
  const bytes = Buffer.from(dict.write());
  // Only the header: everything up to the end of group 0002, whatever the writer adds for the empty dataset.
  const groupLength = bytes.readUInt32LE(132 + 8);
  return bytes.subarray(0, 132 + 12 + groupLength);
}

async function readStart(file, limit) {
  const handle = await fs.promises.open(file, 'r');
  try {
    const { size } = await handle.stat();
    const buffer = Buffer.alloc(Math.min(size, limit));
    let done = 0;
    while (done < buffer.length) {
      const { bytesRead } = await handle.read(buffer, done, buffer.length - done, done);
      if (!bytesRead) break;
      done += bytesRead;
    }
    return { size, start: buffer.subarray(0, done) };
  } finally {
    await handle.close();
  }
}

/** The library's record for a stored file (dicomfile.js), reading more of the file when its UIDs come late. */
async function readRecord(file) {
  let { size, start } = await readStart(file, HEADER_BYTES);
  let record = readHeader(start);
  if (!record && size > start.length && size <= WHOLE_BYTES) {
    ({ start } = await readStart(file, WHOLE_BYTES));
    record = readHeader(start);
  }
  return { size, record };
}

/**
 * Received images for one destination folder. create() and finish() are dcmjs-dimse's createStoreWritableStream
 * and createDatasetFromStoreWritableStream; complete(request) checks the file and resolves to
 * { status, file, record, size }: the C-STORE status to answer with and, when stored, the file and its record.
 */
class Store {
  constructor(dir, { sourceAeTitle } = {}) {
    this.dir = dir;
    this.sourceAeTitle = sourceAeTitle || '';
    fs.mkdirSync(dir, { recursive: true });
  }

  create(acceptedPresentationContext, request) {
    const file = path.join(this.dir, `${crypto.randomUUID()}.part`);
    const stream = fs.createWriteStream(file, { flags: 'wx', flush: true, highWaterMark: 1024 * 1024 });
    stream.spectra = { file, error: null };
    stream.on('error', (error) => {
      stream.spectra.error = error;
    });
    try {
      stream.write(
        metaHeader({
          sopClassUID: request.getAffectedSopClassUid(),
          sopInstanceUID: request.getAffectedSopInstanceUid(),
          transferSyntaxUID: acceptedPresentationContext.getAcceptedTransferSyntaxUid(),
          sourceAeTitle: this.sourceAeTitle,
        })
      );
    } catch (error) {
      stream.spectra.error = error;
    }
    return stream;
  }

  // Called once the dataset has been written: the Dataset handed to the C-STORE handler only says where it is.
  finish(writable, acceptedPresentationContext, callback) {
    let called = false;
    const done = () => {
      if (called) return;
      called = true;
      const placeholder = new Dataset({});
      placeholder.spectra = writable.spectra || { error: new Error('No file.') };
      callback(placeholder);
    };
    if (writable.closed || writable.destroyed) done();
    else writable.once('close', done);
  }

  async complete(request) {
    const info = (request.getDataset() && request.getDataset().spectra) || { error: new Error('No file.') };
    const discard = () => (info.file ? fs.promises.rm(info.file, { force: true }).catch(() => {}) : Promise.resolve());
    if (info.error) {
      await discard();
      return { status: STORE_STATUS.outOfResources, error: info.error.code || 'write' };
    }
    let checked;
    try {
      checked = await readRecord(info.file);
    } catch {
      checked = { record: null };
    }
    if (!checked.record) {
      await discard();
      return { status: STORE_STATUS.cannotUnderstand, error: 'not-dicom' };
    }
    const expected = request.getAffectedSopInstanceUid();
    if (expected && checked.record.sopUID !== String(expected).trim()) {
      await discard();
      return { status: STORE_STATUS.mismatch, error: 'mismatch' };
    }
    const file = info.file.replace(/\.part$/, '.dcm');
    try {
      await fs.promises.rename(info.file, file);
    } catch (error) {
      await discard();
      return { status: STORE_STATUS.outOfResources, error: error.code || 'rename' };
    }
    return { status: STORE_STATUS.success, file, record: checked.record, size: checked.size };
  }
}

/** Removes files left by an interrupted transfer, and lists the received files not yet in the library. */
async function leftovers(dir) {
  let names = [];
  try {
    names = await fs.promises.readdir(dir);
  } catch {
    return [];
  }
  const files = [];
  for (const name of names) {
    const full = path.join(dir, name);
    if (name.endsWith('.part')) await fs.promises.rm(full, { force: true }).catch(() => {});
    else if (name.endsWith('.dcm')) files.push(full);
  }
  return files.sort();
}

module.exports = { STORE_STATUS, Store, leftovers, metaHeader, readRecord };
