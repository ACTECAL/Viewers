// import ApiService from './services/ApiService';
// import IoTService from './services/IoTService';
// import { MeasurementService, ExtensionManager, CommandsManager, ServicesManager, ServiceProvidersManager, HotkeysManager } from '@ohif/core';
// import { parse } from 'query-string';

import React from 'react';

// const extensionId = 'actecal-erp';

// const measurementService = new MeasurementService();

// const measurementSource = measurementService.createSource('actecal-erp', '1');
// const toMeasurementSchema = data => ({
//   ...data,
//   source: measurementSource,
// });

// const apiService = new ApiService();

// const commandsManager = new CommandsManager();
// const servicesManager = new ServicesManager(commandsManager);
// const serviceProvidersManager = new ServiceProvidersManager();
// const hotkeysManager = new HotkeysManager(commandsManager, servicesManager);

// const extensionManager = new ExtensionManager({
//   commandsManager,
//   servicesManager,
//   serviceProvidersManager,
//   hotkeysManager,
//   appConfig: {},
// });

// function preRegistration() {
//     console.log("Actecal extension loaded");

//   initializeStudy(); // call here
//   measurementService.subscribe('MEASUREMENT_ADDED', event => {
//     console.log('MEASUREMENT_ADDED event:', event);
//     if (
//       event &&
//       typeof event === 'object' &&
//       'measurement' in event &&
//       typeof event.measurement === 'object' &&
//       event.measurement !== null &&
//       'studyInstanceUid' in event.measurement
//     ) {
//       apiService.saveMeasurement(event.measurement.studyInstanceUid, event.measurement);
//     } else {
//       console.warn('MEASUREMENT_ADDED event missing measurement or studyInstanceUid property:', event);
//     }
//   });

//   measurementService.subscribe('MEASUREMENT_REMOVED', event => {
//     console.log('MEASUREMENT_REMOVED event:', event);
//     if (
//       event &&
//       typeof event === 'object' &&
//       'measurement' in event &&
//       typeof event.measurement === 'object' &&
//       event.measurement !== null &&
//       'annotationUID' in event.measurement
//     ) {
//       apiService.deleteMeasurement(event.measurement.annotationUID);
//     } else {
//       console.warn('MEASUREMENT_REMOVED event missing measurement or annotationUID property:', event);
//     }
//   });
// }

// function onModeEnter() {
//    console.log(" onModeEnter called");
//   const queryParams = parse(window.location.search);
//     console.log("Query Params:", queryParams);
//   // Support both 'StudyInstanceUIDs' (plural) and the standard 'StudyInstanceUID'
//   const studyInstanceUids = queryParams.StudyInstanceUIDs?.split(',') ||
//                            (queryParams.StudyInstanceUID ? [queryParams.StudyInstanceUID] : []);

//   if (studyInstanceUids.length === 0) {
//     console.error('No StudyInstanceUIDs found in the URL.');
//     return;
//   }

//   // 1. Fetch GCP Context and Bearer Token from ERP (using credentials: 'include')
//   Promise.all([
//     apiService.fetchStudyContext(studyInstanceUids),
//     apiService.getGCPToken(studyInstanceUids)
//   ]).then(([contexts, tokenData]) => {

//     // We use the context of the first study to define the primary DICOMweb gateway

//     const { dicomStorePath} = contexts[0];
//     const gcpUrl = `https://healthcare.googleapis.com/v1/${dicomStorePath}/dicomWeb`;

//     const { projectId, location, datasetId, dicomStoreId } = contexts[0];
//     const gcpUrl = `https://healthcare.googleapis.com/v1/projects/${projectId}/locations/${location}/datasets/${datasetId}/dicomStores/${dicomStoreId}/dicomWeb`;
//     const gcpUrl = `https://healthcare.googleapis.com/v1/${dicomStorePath}/dicomWeb`;
//     const activeDataSource = extensionManager.getActiveDataSource();

//     if (activeDataSource && activeDataSource[0]) {
//       // 2. Configure GCP Auth Headers
//       activeDataSource[0].updateDataSourceConfiguration({
//         wadoUriRoot: gcpUrl,
//         qidoRoot: gcpUrl,
//         wadoRoot: gcpUrl,
//         headers: {
//           Authorization: `Bearer ${tokenData.access_token}`,
//         },
//       });

//       // 3. Fetch and Load Measurements for all studies in parallel
//       studyInstanceUids.forEach(uid => {
//         apiService.fetchMeasurements(uid).then(measurements => {
//           measurements.forEach(measurement => {
//             // Map the stored DB record back into OHIF's MeasurementService
//             measurementService.addRawMeasurement(
//               measurementSource,
//               'customAnnotationType',
//               measurement,
//               toMeasurementSchema
//             );
//           });
//         });

//         // 4. Connect IoT Service for real-time collaboration on this specific study
//         IoTService.connect(uid);
//       });
//     } else {
//       console.error('No active data source found.');
//     }
//   }).catch(err => {
//     console.error('Failed to initialize study context or tokens:', err);
//   });
// }

// function getCommandsModule({ servicesManager }) {
//   return {
//     openShareModal: () => {
//       const { uiModalService, viewportGridService } = servicesManager.services;
//       const state = viewportGridService.getState();
//       const activeViewport = state.viewports[state.activeViewportIndex];
//       const studyInstanceUid = activeViewport?.StudyInstanceUID;

//       uiModalService.show({
//         content: ShareModal,
//         title: 'Share Study',
//         contentProps: { studyInstanceUid },
//         containerClassName: 'max-w-lg',
//       });
//     },
//   };
// }

// function getToolbarModule({ commandsManager }) {
//   return [
//     {
//       id: 'Share',
//       uiType: 'ohif.radioGroup',
//       props: {
//         icon: 'link',
//         label: 'Share',
//         commands: 'openShareModal',
//       },
//     },
//   ];
// }

// export default {
//   id: extensionId,
//   preRegistration,
//   onModeEnter,
// };

// export { getCommandsModule, getToolbarModule };

import ApiService, { TAB_SESSION_ID, loadUserName } from './services/ApiService';
// Realtime measurement sync over AWS IoT Core (TASK_PLAN 15).
import IoTService from './services/IoTService';
import { MeasurementService } from '@ohif/core';

import {
  EXTRA_MEASUREMENT_KEYS,
  hydrateMeasurement,
  resolveImageReference,
} from './utils/measurementHydrator';

import { applyRemoteMeasurement, isApplyingRemoteChange } from './utils/remoteMeasurementApplier';

import { parse } from 'query-string';

const extensionId = '@ohif/extension-actecal-erp';

// Color coding per owner lives in utils/measurementColors.js: AI gets one
// reserved colour, each doctor a stable slot in the palette.
/* ---------------------------
   STUDY INITIALIZATION
---------------------------- */

async function initializeStudy(
  extensionManager,
  servicesManager,
  measurementService,
  measurementSource,
  toMeasurementSchema
) {
  try {
    const { uiNotificationService } = servicesManager.services;
    console.log('initializeStudy called');

    const queryParams = parse(window.location.search);

    console.log('Query Params:', queryParams);

    const userId = queryParams.userId;
    const tenant = queryParams.tenant;

    console.log('USER ID:', userId);
    console.log('TENANT:', tenant);

    const apiService = new ApiService(userId);
    let studyInstanceUids = [];
    let contexts;
    let tokenData;

    if (queryParams.sharecode) {
      try {
        const shareData = await apiService.resolveShare(queryParams.sharecode);
        studyInstanceUids = shareData.studyInstanceUids;
        contexts = shareData.contexts;
        tokenData = shareData.tokenData;

        // OHIF's route needs ?StudyInstanceUIDs= to enter the viewer, and later
        // ApiService calls read ?userId=. resolveShare also persisted both to
        // storage (session/local), but writing them back keeps SPA navigation
        // and a page refresh on the same guest session.
        const urlParams = new URLSearchParams(window.location.search);
        if (studyInstanceUids?.length && !urlParams.get('StudyInstanceUIDs')) {
          urlParams.set('StudyInstanceUIDs', studyInstanceUids.join(','));
        }
        if (shareData.userId && !urlParams.get('userId')) {
          urlParams.set('userId', String(shareData.userId));
        }
        const newUrl = `${window.location.pathname}?${urlParams.toString()}`;
        window.history.replaceState(null, '', newUrl);
      } catch (err) {
        uiNotificationService.show({
          title: 'Share Link Invalid',
          message: 'Failed to resolve the share link. It may be expired or invalid.',
          type: 'error',
          duration: 10000,
        });
        console.error('Share code resolution failed:', err);
        return;
      }
    } else {
      studyInstanceUids =
        queryParams.StudyInstanceUIDs?.split(',') ||
        (queryParams.StudyInstanceUID ? [queryParams.StudyInstanceUID] : []);

      if (!studyInstanceUids.length) {
        console.log('No StudyInstanceUIDs found - showing default view');
        return;
      }

      // Check for cached token from Worklist
      const cacheKey = `actecal_cache_${studyInstanceUids[0]}`;
      const cachedData = sessionStorage.getItem(cacheKey);

      if (cachedData) {
        try {
          const parsedCache = JSON.parse(cachedData);
          if (parsedCache.token && parsedCache.dicomStorePath) {
            // Check if token has expired (with a 1-minute safety buffer)
            if (!parsedCache.expiresAt || Date.now() < parsedCache.expiresAt - 60000) {
              console.log('🚀 Cache Hit! Bypassing API fetch for StudyContext & Token');
              contexts = {
                studies: [
                  {
                    dicom_store_path: parsedCache.dicomStorePath,
                    study_instance_uid: studyInstanceUids[0],
                  },
                ],
              };
              tokenData = { access_token: parsedCache.token };
            } else {
              console.log('⚠️ Cached token is expired. Will fetch a new one from API.');
              sessionStorage.removeItem(cacheKey);
            }
          }
        } catch (e) {
          console.warn('Error parsing cached Worklist data', e);
        }
      }

      // Fallback to API if cache missed
      if (!contexts || !tokenData) {
        try {
          console.log('Cache Miss. Fetching Context and Token via API');
          const results = await Promise.all([
            apiService.fetchStudyContext(studyInstanceUids),
            apiService.getGCPToken(studyInstanceUids),
          ]);
          contexts = results[0];
          tokenData = results[1];

          if (!tokenData || !tokenData.access_token) {
            throw new Error('Invalid token received from backend');
          }
        } catch (authErr) {
          uiNotificationService.show({
            title: 'Authentication Error',
            message: 'Failed to retrieve access token or study context for the data source.',
            type: 'error',
            duration: 10000,
          });
          console.error('Token fetch failed:', authErr);
          return;
        }
      }
    }

    /* ---------------------------
   CONFIGURE DATA SOURCE
---------------------------- */

    /* ---------------------------
   CONFIGURE DATA SOURCE
---------------------------- */

    try {
      let dicomStorePath;
      let validUids = [...studyInstanceUids];

      if (
        contexts &&
        contexts.studies &&
        Array.isArray(contexts.studies) &&
        contexts.studies.length > 0
      ) {
        // Extract primary datastore from the first study
        dicomStorePath = contexts.studies[0].dicom_store_path;

        // Check if any studies belong to a different datastore
        const mismatchedStudies = contexts.studies.filter(
          s => s.dicom_store_path !== dicomStorePath
        );

        if (mismatchedStudies.length > 0) {
          const mismatchedUids = mismatchedStudies.map(s => s.study_instance_uid);
          const matchedStudies = contexts.studies.filter(
            s => s.dicom_store_path === dicomStorePath
          );
          validUids = matchedStudies.map(s => s.study_instance_uid);

          // Update the browser URL immediately so OHIF core only loads the valid UIDs
          const urlParams = new URLSearchParams(window.location.search);
          if (urlParams.has('StudyInstanceUIDs')) {
            urlParams.set('StudyInstanceUIDs', validUids.join(','));
          }
          if (urlParams.has('StudyInstanceUID')) {
            urlParams.delete('StudyInstanceUID'); // Clean up singular param if we are using multiples
            urlParams.set('StudyInstanceUIDs', validUids.join(','));
          }
          const newUrl = `${window.location.pathname}?${urlParams.toString()}`;
          window.history.replaceState(null, '', newUrl);

          // Generate a URL for the remaining mismatched studies
          const newTabParams = new URLSearchParams(window.location.search);
          newTabParams.delete('StudyInstanceUID');
          newTabParams.set('StudyInstanceUIDs', mismatchedUids.join(','));
          const newTabUrl = `${window.location.pathname}?${newTabParams.toString()}`;

          // Show toast notifying user
          const { uiNotificationService } = servicesManager.services;
          uiNotificationService.show({
            title: 'Additional Studies Available',
            message: `Requested study cannot be opened in same view. Please click below to open in another tab.`,
            type: 'warning',
            duration: 15000,
            action: {
              label: 'Open Remaining in New Tab',
              onClick: () => {
                window.open(newTabUrl, '_blank');
              },
            },
          });
        }
      } else {
        // Fallback to older API response format if the backend hasn't updated yet
        dicomStorePath = contexts.dicomStorePath;
      }

      console.log('dicomStorePath:', dicomStorePath);

      const gcpUrl = `https://healthcare.googleapis.com/v1/${dicomStorePath}/dicomWeb`;
      console.log('GCP URL:', gcpUrl);

      const { userAuthenticationService } = servicesManager.services;

      // Inject the Google Cloud token into OHIF's authentication service
      if (userAuthenticationService) {
        userAuthenticationService.setServiceImplementation({
          getAuthorizationHeader: () => ({
            Authorization: `Bearer ${tokenData.access_token}`,
          }),
        });
        console.log('✅ Set Authorization header in userAuthenticationService');
      } else {
        console.warn('userAuthenticationService not available');
      }

      if (extensionManager) {
        const existingSource = extensionManager.dataSourceDefs['ohif'];
        const existingConfig = existingSource ? existingSource.configuration : {};

        extensionManager.updateDataSourceConfiguration('ohif', {
          ...existingConfig,
          wadoUriRoot: gcpUrl,
          qidoRoot: gcpUrl,
          wadoRoot: gcpUrl,
          imageRendering: 'wadors',
          thumbnailRendering: 'wadors',
          enableStudyLazyLoad: true,
          supportsFuzzyMatching: false,
          supportsWildcard: true,
          dicomUploadEnabled: true,
          omitQuotationForMultipartRequest: true,
        });

        console.log('✅ Datasource updated successfully using extensionManager');
      }
    } catch (error) {
      console.error('Datasource configuration failed:', error);
    }

    // try {

    //   const { dicomStorePath } = contexts;
    //    console.log("dicomStorePath",dicomStorePath)
    //   const gcpUrl =
    //     `https://healthcare.googleapis.com/v1/${dicomStorePath}/dicomWeb`;

    //   console.log("GCP URL:", gcpUrl);

    //   const activeDataSource =
    //     extensionManager?.getActiveDataSource?.();

    //   console.log(
    //     "Active Data Source:",
    //     activeDataSource
    //   );

    //   if (activeDataSource?.[0]) {

    //     activeDataSource[0]
    //       .updateDataSourceConfiguration({
    //         wadoUriRoot: gcpUrl,
    //         qidoRoot: gcpUrl,
    //         wadoRoot: gcpUrl,
    //         headers: {
    //           Authorization: `Bearer ${tokenData.access_token}`,
    //         },
    //       });

    //     console.log(
    //       "Datasource updated successfully"
    //     );

    //   } else {

    //     console.warn(
    //       "No active datasource found"
    //     );

    //   }

    // } catch (error) {

    //   console.error(
    //     "Datasource configuration failed:",
    //     error
    //   );

    // }

    console.log('Study Context:', contexts);

    console.log('Token Data:', tokenData);

    /* ---------------------------
       MEASUREMENTS NOW LOADED DYNAMICALLY
       via displaySetService in preRegistration
    ---------------------------- */
  } catch (err) {
    console.error('Study initialization failed:', err);
  }
}

/* ---------------------------
   EXTENSION REGISTER
---------------------------- */

// function preRegistration(extensionManager) {
async function preRegistration({ extensionManager, servicesManager, commandsManager }) {
  console.log('Actecal extension loaded');

  const { measurementService } = servicesManager.services;

  // hydrateMeasurement stamps the row author plus the AI provenance/colour keys
  // onto the measurement so AnnotationFiltersPanel can group by owner and
  // MeasurementItems can colour each row. These MUST be registered here:
  // _isValidMeasurement drops any measurement carrying an unregistered key, so
  // a missing entry means AI measurements render nothing at all.
  if (typeof measurementService.addMeasurementSchemaKeys === 'function') {
    measurementService.addMeasurementSchemaKeys(EXTRA_MEASUREMENT_KEYS);
  }

  const measurementSource = measurementService.createSource('actecal-erp', '1');

  const toMeasurementSchema = data => ({
    ...data,
    source: measurementSource,
  });

  const queryParams = parse(window.location.search);
  const apiService = new ApiService(queryParams.userId);

  // Initialize viewer
  // initializeStudy(extensionManager);

  await initializeStudy(
    extensionManager,
    servicesManager,
    measurementService,
    measurementSource,
    toMeasurementSchema
  );

  // Header name: after initializeStudy, so a share-link guest's link is already stored.
  loadUserName();

  // Hook into display set loading to dynamically fetch measurements when navigating via Single Page App routing
  const { displaySetService, cornerstoneViewportService } = servicesManager.services;
  const loadedStudiesForMeasurements = new Set();

  // uid -> studyInstanceUID, so a removal can still be tombstoned even when the
  // measurement was replayed from the API instead of drawn in this session.
  const measurementStudyMap = {};

  // True while saved measurements are being replayed into cornerstone.
  let isHydrating = false;

  // csTools recalculates cachedStats on a throttle after addRawMeasurement
  // (LengthTool fires StatsUpdated ~100ms later), so those MEASUREMENT_UPDATED
  // events escape the synchronous isHydrating window and would be written back
  // as new rows. Remember what we just replayed and ignore writes for a grace
  // period; debouncedSaveMeasurement already waits 800ms.
  const HYDRATION_SAVE_GRACE_MS = 3000;
  const hydratedAt = {};

  const isReplaying = uid =>
    isHydrating || (uid != null && Date.now() - (hydratedAt[uid] || 0) < HYDRATION_SAVE_GRACE_MS);

  const hydrateStudyMeasurements = async studyUid => {
    console.log(`Loading measurements dynamically for study: ${studyUid}`);

    // ensure apiService uses latest userId if available
    const currentParams = parse(window.location.search);
    const dynamicApiService = new ApiService(currentParams.userId || queryParams.userId);

    const measurements = await dynamicApiService.fetchMeasurements(studyUid);
    console.log(`Fetched ${measurements?.length ?? 0} measurements for ${studyUid}`);

    const now = Date.now();

    // Defensive: the API returns the latest row per annotation_uid, but a
    // legacy/duplicate response would otherwise replay the same uid twice.
    const byUid = new Map();
    measurements?.forEach(measurement => {
      const uid = measurement?.annotation_uid || measurement?.data?.uid;
      if (!uid) {
        return;
      }
      const previous = byUid.get(uid);
      if (!previous || (measurement?.id || 0) > (previous.id || 0)) {
        byUid.set(uid, measurement);
      }
    });

    byUid.forEach((measurement, uid) => {
      measurementStudyMap[uid] = studyUid;
      hydratedAt[uid] = now;

      try {
        hydrateMeasurement(
          measurementService,
          displaySetService,
          extensionManager,
          cornerstoneViewportService,
          studyUid,
          measurement
        );
      } catch (err) {
        // One malformed row must not abort the rest of the study.
        console.warn(`Failed to hydrate measurement '${uid}' for ${studyUid}:`, err);
      }
    });
  };

  displaySetService.subscribe(
    displaySetService.EVENTS.DISPLAY_SETS_ADDED,
    async ({ displaySetsAdded }) => {
      if (!displaySetsAdded || displaySetsAdded.length === 0) return;

      // A session can carry several studies (StudyInstanceUIDs=A,B), and one
      // DISPLAY_SETS_ADDED batch can mix studies, so hydrate every study in the
      // batch rather than just displaySetsAdded[0].
      const studyUids = [
        ...new Set(displaySetsAdded.map(ds => ds?.StudyInstanceUID).filter(Boolean)),
      ].filter(studyUid => !loadedStudiesForMeasurements.has(studyUid));

      if (!studyUids.length) return;
      studyUids.forEach(studyUid => {
        loadedStudiesForMeasurements.add(studyUid);
        // Join this study's realtime MQTT room (erp/<tenant>/study/<uid>/updates).
        // IoTService ref-counts connect/disconnect so ActiveUsersPanel
        // mounting cannot tear down the session-level subscription.
        IoTService.connect(studyUid);
      });

      const previousHydrating = isHydrating;
      isHydrating = true;
      try {
        await Promise.all(
          studyUids.map(studyUid =>
            hydrateStudyMeasurements(studyUid).catch(err => {
              console.error(`Failed to load measurements dynamically for ${studyUid}:`, err);
            })
          )
        );
      } finally {
        isHydrating = previousHydrating;
      }
    }
  );

  // Clear cache if mode exits
  measurementService.subscribe(measurementService.EVENTS.MEASUREMENTS_CLEARED, () => {
    loadedStudiesForMeasurements.clear();
    Object.keys(hydratedAt).forEach(uid => delete hydratedAt[uid]);
  });

  // Realtime measurement changes published by other doctors
  // (erp-api → AWS IoT → IoTService). ADD, UPDATE and DELETE all arrive here.
  window.addEventListener('actecal:externalMeasurement', event => {
    const message = event.detail;
    const measurement = message?.measurement;

    if (!message || (!measurement && !message.annotationUid)) {
      return;
    }

    // Own echo: this tab already has the change locally, and re-applying it
    // would detach a live annotation (mid-drag on a slow UPDATE publish).
    if (message.sessionId && message.sessionId === TAB_SESSION_ID) {
      return;
    }

    // Resolve which study this message belongs to, then require it to be one
    // this viewer actually has open - the MQTT connection is session-level
    // and can outlive SPA navigation away from a study.
    let targetStudy =
      message.studyInstanceUid ||
      measurement?.StudyInstanceUID ||
      measurement?.metadata?.StudyInstanceUID;

    if (!targetStudy) {
      const sop = measurement?.SOPInstanceUID || measurement?.metadata?.SOPInstanceUID;
      if (sop) {
        targetStudy = resolveImageReference(displaySetService, null, sop)?.StudyInstanceUID;
      }
    }

    if (!targetStudy || !loadedStudiesForMeasurements.has(targetStudy)) {
      return;
    }

    const result = applyRemoteMeasurement(
      {
        measurementService,
        displaySetService,
        extensionManager,
        cornerstoneViewportService,
        studyInstanceUid: targetStudy,
      },
      { ...message, measurement, studyInstanceUid: targetStudy }
    );

    if (!result?.applied) {
      if (result?.reason && result.reason !== 'unknown-annotation') {
        console.log(
          '[mqtt] remote change skipped:',
          result.reason,
          result.action,
          result.annotationUid
        );
      }
      return;
    }

    // csTools recalculates cachedStats shortly after a hydrate and re-emits
    // MEASUREMENT_UPDATED outside the synchronous remote-apply window; the
    // grace stamp keeps that from being written back and re-published.
    if (result.annotationUid) {
      measurementStudyMap[result.annotationUid] = targetStudy;
      hydratedAt[result.annotationUid] = Date.now();
    }

    // No injectMeasurement dispatch here on purpose: the MEASUREMENT_ADDED
    // subscriber below already fires (inside the remote-apply window) and
    // dispatches it - a second dispatch would append a duplicate paragraph.
  });

  /* ---------------------------
     MEASUREMENT EVENTS
  ---------------------------- */

  const formatPayload = (m, eventType) => {
    // AI provenance and the assigned colour are read back out of `metadata`
    // first: csTools recalculates stats shortly after a measurement is added and
    // re-runs the toMeasurement mapping, which rebuilds the top-level object and
    // drops the stamps hydrateMeasurement applied.
    const meta = m.metadata || {};
    const isAi = m.isAi === true || meta.isAi === true;

    return {
      uid: m.uid,
      SOPInstanceUID: m.SOPInstanceUID,
      FrameOfReferenceUID: m.FrameOfReferenceUID,
      points: m.points,
      toolName: m.toolName || meta.toolName,
      label: m.label,
      displayText: m.displayText,
      type: m.type,
      eventType: eventType,
      SeriesInstanceUID: m.referenceSeriesUID || meta.SeriesInstanceUID,
      StudyInstanceUID: m.referenceStudyUID || meta.StudyInstanceUID,
      referencedImageId: m.referencedImageId || meta.referencedImageId,
      textBox: m.textBox,
      isLocked: m.isLocked,
      isVisible: m.isVisible,
      // Author + colour so a reloaded measurement comes back in the same
      // colour, and so the panel can group AI separately from each doctor.
      created_by: m.createdBy ?? meta.createdBy ?? null,
      colorHex: m.colorHex ?? null,
      isAi: isAi || undefined,
      aiLabel: isAi ? (m.aiLabel ?? meta.aiLabel) : undefined,
      aiLocation: isAi ? (m.aiLocation ?? meta.aiLocation) : undefined,
      aiSeverity: isAi ? (m.aiSeverity ?? meta.aiSeverity) : undefined,
      aiConfidence: isAi ? (m.aiConfidence ?? meta.aiConfidence) : undefined,
      aiModel: isAi ? (m.aiModel ?? meta.aiModel) : undefined,
      aiLengthMm: isAi ? (m.aiLengthMm ?? meta.aiLengthMm) : undefined,
      aiWidthMm: isAi ? (m.aiWidthMm ?? meta.aiWidthMm) : undefined,
      aiSliceIndex: isAi ? (m.aiSliceIndex ?? meta.aiSliceIndex) : undefined,
    };
  };

  const saveTimers = {};

  const debouncedSaveMeasurement = (studyUid, measurement, eventType) => {
    const uid = measurement.uid;
    measurementStudyMap[uid] = studyUid;

    if (saveTimers[uid]) {
      clearTimeout(saveTimers[uid]);
    }
    const payload = formatPayload(measurement, eventType);
    saveTimers[uid] = setTimeout(() => {
      apiService.saveMeasurement(studyUid, payload).catch(e => console.error('Save failed', e));
      delete saveTimers[uid];
    }, 800);
  };

  measurementService.subscribe(measurementService.EVENTS.MEASUREMENT_ADDED, event => {
    const measurement = event?.measurement;
    const studyUid = measurement?.referenceStudyUID || measurement?.studyInstanceUid;
    if (studyUid) {
      measurementStudyMap[measurement.uid] = studyUid;

      // A replayed row is already persisted, so don't write it back - and the
      // same goes for a change applied from another doctor's MQTT message.
      if (!isReplaying(measurement.uid) && !isApplyingRemoteChange()) {
        console.log('MEASUREMENT_ADDED:', event);
        debouncedSaveMeasurement(studyUid, measurement, 'ADD');
      }

      // Dispatch custom event to inject into Lexical
      const customEvent = new CustomEvent('actecal:injectMeasurement', {
        detail: { measurement },
      });
      window.dispatchEvent(customEvent);
    }
  });

  measurementService.subscribe(measurementService.EVENTS.MEASUREMENT_UPDATED, event => {
    const measurement = event?.measurement;
    const studyUid = measurement?.referenceStudyUID || measurement?.studyInstanceUid;
    if (studyUid) {
      if (isReplaying(measurement.uid) || isApplyingRemoteChange()) {
        return;
      }
      debouncedSaveMeasurement(studyUid, measurement, 'UPDATE');
    }
  });

  measurementService.subscribe(measurementService.EVENTS.MEASUREMENT_REMOVED, event => {
    const annotationUID =
      typeof event.measurement === 'string' ? event.measurement : event.measurement?.uid;
    if (annotationUID) {
      const studyUid = measurementStudyMap[annotationUID];
      if (studyUid) {
        // Event-log tombstone: the row stays in the DB but GET filters
        // annotation_uid's latest row out when it is a DELETE. A remote-applied
        // delete is already persisted by the doctor who made it - writing it
        // again would echo back over MQTT.
        if (!isApplyingRemoteChange()) {
          console.log('MEASUREMENT_REMOVED:', event);
          apiService
            .saveMeasurement(studyUid, { uid: annotationUID, eventType: 'DELETE' })
            .catch(e => console.error('Delete failed', e));
        }
        delete measurementStudyMap[annotationUID];
      }
    }
  });
}

/* ---------------------------
   COMMANDS & TOOLBAR
---------------------------- */

import ShareModal from './components/ShareModal';

function getCommandsModule({ servicesManager }) {
  const actions = {
    openShareModal: () => {
      const { uiModalService, viewportGridService, displaySetService } = servicesManager.services;
      const state = viewportGridService.getState();
      const activeViewport = state.activeViewportId && state.viewports.get(state.activeViewportId);
      const displaySetInstanceUid = activeViewport?.displaySetInstanceUIDs?.[0];
      const displaySet = displaySetInstanceUid
        ? displaySetService.getDisplaySetByUID(displaySetInstanceUid)
        : undefined;
      const studyInstanceUid = displaySet?.StudyInstanceUID;

      uiModalService.show({
        content: ShareModal,
        title: 'Share Study',
        contentProps: { studyInstanceUid },
        containerClassName: 'max-w-lg',
      });
    },
    toggleFullscreen: context => {
      console.log('===================F key===================');
      const { panelService } = servicesManager.services;
      const isFullscreen = !!document.fullscreenElement;

      // --- ACTECAL DEBUG START ---
      const activeEl = document.activeElement;
      const isEditorFocused =
        activeEl &&
        (activeEl.isContentEditable ||
          (activeEl.closest && activeEl.closest('.editor-input')) ||
          (activeEl.closest && activeEl.closest('[contenteditable="true"]')));

      console.log('======================================');
      console.log('toggleFullscreen command triggered!');
      console.log('Active Element:', activeEl);
      console.log('Tag Name:', activeEl?.tagName);
      console.log('Classes:', activeEl?.className);
      console.log('isContentEditable:', activeEl?.isContentEditable);
      console.log('isEditorFocused check:', isEditorFocused);
      console.log('======================================');

      if (isEditorFocused) {
        console.log('Editor is focused! Preventing fullscreen toggle.');
        return;
      }
      // --- ACTECAL DEBUG END ---

      if (!isFullscreen) {
        if (document.documentElement.requestFullscreen) {
          document.documentElement.requestFullscreen().catch(err => {
            console.warn(`Error attempting to enable fullscreen mode: ${err.message}`);
          });
        } else if (document.documentElement.webkitRequestFullscreen) {
          document.documentElement.webkitRequestFullscreen();
        } else {
          console.warn('Fullscreen API is not supported on this device/browser.');
          const { uiNotificationService } = servicesManager.services;
          if (uiNotificationService) {
            uiNotificationService.show({
              title: 'Fullscreen Not Supported',
              message:
                'Your browser or device (e.g., iOS Safari) does not support the Fullscreen API.',
              type: 'info',
              duration: 3000,
            });
          }
        }
        panelService._broadcastEvent(panelService.EVENTS.PANELS_CHANGED, {
          options: { leftPanelClosed: true, rightPanelClosed: true },
        });
      } else {
        if (document.exitFullscreen) {
          document.exitFullscreen();
        } else if (document.webkitExitFullscreen) {
          document.webkitExitFullscreen();
        }
        panelService._broadcastEvent(panelService.EVENTS.PANELS_CHANGED, {
          options: { leftPanelClosed: false, rightPanelClosed: false },
        });
      }
    },
  };

  return {
    actions,
    defaultContext: 'VIEWER',
    definitions: {
      openShareModal: {
        commandFn: function (context) {
          return actions.openShareModal(context);
        },
      },
      toggleFullscreen: {
        commandFn: function (context) {
          return actions.toggleFullscreen(context);
        },
      },
    },
  };
}

function getToolbarModule({ commandsManager }) {
  return [
    {
      name: 'Share',
      id: 'Share',
      uiType: 'ohif.radioGroup',
      props: {
        icon: 'link',
        label: 'Share',
        commands: 'openShareModal',
      },
    },
    {
      name: 'Fullscreen',
      id: 'Fullscreen',
      uiType: 'ohif.radioGroup',
      props: {
        icon: 'arrows-alt', // typical fullscreen icon
        label: 'Fullscreen (f)',
        commands: 'toggleFullscreen',
      },
    },
  ];
}

import ReportingPanel from './components/ReportingPanel';
import AIAnalysisPanel from './components/AIAnalysisPanel';
import ActiveUsersPanel from './components/ActiveUsersPanel';
import CollaborativeNotesPanel from './components/CollaborativeNotesPanel';
import AnnotationFiltersPanel from './components/AnnotationFiltersPanel';
import PatientHistoryPanel from './components/PatientHistoryPanel';

function getPanelModule({ commandsManager, extensionManager, servicesManager }) {
  return [
    {
      name: 'reporting',
      iconName: 'icon-list-view',
      iconLabel: 'Report',
      label: 'Reporting',
      component: ReportingPanel,
    },
    {
      name: 'aiAnalysis',
      iconName: 'tab-segmentation',
      iconLabel: 'AI Analysis',
      label: 'AI Analysis',
      component: AIAnalysisPanel,
    },
    {
      name: 'activeUsers',
      iconName: 'icon-multiple-patients',
      iconLabel: 'Active Users',
      label: 'Active Participants',
      component: ActiveUsersPanel,
    },
    {
      name: 'notes',
      iconName: 'notifications-info',
      iconLabel: 'Chat',
      label: 'Chat with doctors on this study',
      component: CollaborativeNotesPanel,
    },
    {
      name: 'annotationFilters',
      iconName: 'tab-contours',
      iconLabel: 'Filters',
      label: 'Annotation Visibility',
      component: AnnotationFiltersPanel,
    },
    {
      name: 'patientHistory',
      iconName: 'tab-patient-info',
      iconLabel: 'History',
      label: 'Patient History',
      component: PatientHistoryPanel,
    },
  ];
}

import getDataSourcesModule from './getDataSourcesModule';

/* ---------------------------
   EXPORT
---------------------------- */

export default {
  id: extensionId,

  preRegistration,
  getCommandsModule,
  getToolbarModule,
  getPanelModule,
  getDataSourcesModule,
};
