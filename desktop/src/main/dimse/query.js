'use strict';
// PACS searches (C-FIND, Study Root, study level): the matching keys built from the page's search, and the answers
// read into the rows the page lists. No Electron import; test/pacs.test.mjs.
const { integer, text, uid } = require('../dicomfile');

const MAX_RESULTS = 500;
const MODALITY = /^[A-Z0-9]{1,16}$/;
const DATE = /^\d{8}$/;

// A value safe in a C-FIND identifier: no backslash (the value separator) or control characters.
const clean = (value, max) => (typeof value === 'string' ? value.replace(/[\\\x00-\x1f]+/g, ' ').trim().slice(0, max) : '');
const hasWildcard = (value) => /[*?]/.test(value);

/** Patient name: the words in any order of family and given name, each a prefix, unless the user typed * or ?. */
function nameKey(value) {
  const name = clean(value, 64);
  if (!name || hasWildcard(name)) return name;
  return `${name.split(/[\s,^]+/).filter(Boolean).join('*')}*`;
}

/** Description: contains the text, unless the user typed * or ?. */
function containsKey(value) {
  const description = clean(value, 64);
  if (!description || hasWildcard(description)) return description;
  return `*${description}*`;
}

/** A DICOM date range: YYYYMMDD, YYYYMMDD-YYYYMMDD, YYYYMMDD- or -YYYYMMDD. */
function dateKey(from, to) {
  const start = DATE.test(String(from || '')) ? from : '';
  const end = DATE.test(String(to || '')) ? to : '';
  if (start && end) return start === end ? start : start < end ? `${start}-${end}` : `${end}-${start}`;
  if (start) return `${start}-`;
  if (end) return `-${end}`;
  return '';
}

/**
 * The C-FIND identifier for a search { name, patientID, accession, description, from, to, modality }. Patient ID
 * and accession number match exactly unless the user typed * or ?. Empty keys are returned by the server.
 */
function findKeys(search = {}) {
  const source = search && typeof search === 'object' ? search : {};
  const modality = typeof source.modality === 'string' && MODALITY.test(source.modality) ? source.modality : '';
  return {
    PatientName: nameKey(source.name),
    PatientID: clean(source.patientID, 64),
    AccessionNumber: clean(source.accession, 16),
    StudyDescription: containsKey(source.description),
    StudyDate: dateKey(source.from, source.to),
    ModalitiesInStudy: modality,
    ReferringPhysicianName: '',
  };
}

function list(value) {
  if (Array.isArray(value)) return value.map((entry) => text(entry, 16).toUpperCase()).filter(Boolean);
  return String(value || '')
    .split('\\')
    .map((entry) => entry.trim().toUpperCase())
    .filter(Boolean);
}

/** A study row from a C-FIND answer (naturalized elements), or null without a Study Instance UID. */
function studyRow(elements) {
  const source = elements && typeof elements === 'object' ? elements : {};
  const studyUID = uid(source.StudyInstanceUID);
  if (!studyUID) return null;
  return {
    studyUID,
    patientName: text(source.PatientName),
    patientID: text(source.PatientID, 64),
    patientBirthDate: text(source.PatientBirthDate, 16),
    patientSex: text(source.PatientSex, 16),
    studyDate: text(source.StudyDate, 16),
    studyTime: text(source.StudyTime, 32),
    studyDescription: text(source.StudyDescription),
    accessionNumber: text(source.AccessionNumber, 64),
    referringPhysician: text(source.ReferringPhysicianName),
    modalities: [...new Set(list(source.ModalitiesInStudy))].slice(0, 16),
    seriesCount: integer(source.NumberOfStudyRelatedSeries),
    instanceCount: integer(source.NumberOfStudyRelatedInstances),
  };
}

/**
 * The rows to show for the answers: one per study, without studies of another modality when a server ignores the
 * modality key (it is optional for servers), newest first.
 */
function studyRows(answers, search = {}) {
  const modality = typeof search.modality === 'string' && MODALITY.test(search.modality) ? search.modality : '';
  const rows = new Map();
  for (const answer of answers || []) {
    const row = studyRow(answer);
    if (!row || rows.has(row.studyUID)) continue;
    if (modality && row.modalities.length && !row.modalities.includes(modality)) continue;
    rows.set(row.studyUID, row);
  }
  return [...rows.values()].sort(
    (a, b) => (b.studyDate || '').localeCompare(a.studyDate || '') || (b.studyTime || '').localeCompare(a.studyTime || '') || a.studyUID.localeCompare(b.studyUID)
  );
}

module.exports = { MAX_RESULTS, dateKey, findKeys, nameKey, studyRow, studyRows };
