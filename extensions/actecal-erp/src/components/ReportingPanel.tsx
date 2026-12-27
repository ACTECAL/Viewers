import React, { useState, useEffect, useRef, useCallback } from 'react';
import PropTypes from 'prop-types';
import { useSystem } from '@ohif/core';
import ApiService from '../services/ApiService';
import useClinicalScribe from '../hooks/useClinicalScribe';
import ScribeSocketService from '../services/ScribeSocketService';

// Lexical imports
import { LexicalComposer } from '@lexical/react/LexicalComposer';
import { RichTextPlugin } from '@lexical/react/LexicalRichTextPlugin';
import { ContentEditable } from '@lexical/react/LexicalContentEditable';
import { HistoryPlugin } from '@lexical/react/LexicalHistoryPlugin';
import { OnChangePlugin } from '@lexical/react/LexicalOnChangePlugin';
import { useLexicalComposerContext } from '@lexical/react/LexicalComposerContext';
import { LexicalErrorBoundary } from '@lexical/react/LexicalErrorBoundary';
import { ListPlugin } from '@lexical/react/LexicalListPlugin';

import {
  FORMAT_TEXT_COMMAND,
  FORMAT_ELEMENT_COMMAND,
  UNDO_COMMAND,
  REDO_COMMAND,
} from 'lexical';
import { INSERT_ORDERED_LIST_COMMAND, INSERT_UNORDERED_LIST_COMMAND, ListNode, ListItemNode } from '@lexical/list';
import { $createHeadingNode, $createQuoteNode, HeadingNode, QuoteNode } from '@lexical/rich-text';
import { $setBlocksType, $patchStyleText } from '@lexical/selection';
import { TablePlugin } from '@lexical/react/LexicalTablePlugin';
import { TableNode, TableCellNode, TableRowNode, INSERT_TABLE_COMMAND } from '@lexical/table';
import {
  $getSelection,
  $isRangeSelection,
  $getRoot,
  $createParagraphNode,
  $createTextNode,
  $isElementNode,
  CLEAR_EDITOR_COMMAND,
} from 'lexical';
import { $generateNodesFromDOM } from '@lexical/html';

const theme = {
  paragraph: 'mb-2',
  heading: {
    h1: 'text-2xl font-bold mb-3 mt-4',
    h2: 'text-xl font-semibold mb-2 mt-3',
  },
  list: {
    ul: 'list-disc pl-6 mb-2',
    ol: 'list-decimal pl-6 mb-2',
    listitem: 'mb-1',
  },
  quote: 'border-l-4 border-primary pl-4 italic text-gray-400 mb-2 py-1',
  text: {
    bold: 'font-bold',
    italic: 'italic',
    underline: 'underline',
    strikethrough: 'line-through',
  },
  table: 'border-collapse border border-gray-300 w-full mt-2 mb-2',
  tableCell: 'border border-gray-300 p-2 text-left align-top min-w-[50px]',
  tableCellHeader: 'bg-gray-100 font-bold',
  tableRow: '',
};

const editorStateCache = new Map();

function onError(error: Error) {
  console.error(error);
}

function applyContentToEditor(editor, value) {
  if (!value || typeof value !== 'string' || value.trim() === '') {
    editor.dispatchCommand(CLEAR_EDITOR_COMMAND, undefined);
    return;
  }

  // 1. Try to load as Lexical JSON (both bare editorState and wrapped { editorState: ... })
  let loadedJSON = false;
  let htmlFallbackValue = value;

  try {
    const parsed = JSON.parse(value);
    let parsedObject = parsed;
    // Unwrap { editorState: {...} } wrapper (like Lexical playground export)
    if (parsed && typeof parsed === 'object' && parsed.editorState && !parsed.root) {
      parsedObject = parsed.editorState;
    }

    if (parsedObject && typeof parsedObject === 'object' && parsedObject.root) {
      try {
        const state = editor.parseEditorState(JSON.stringify(parsedObject));
        editor.setEditorState(state);
        console.log('[InitialStatePlugin] Loaded Lexical JSON successfully.');
        loadedJSON = true;
      } catch (parseError) {
        console.error('[InitialStatePlugin] parseEditorState failed:', parseError);
      }
    }
  } catch (e) {
    // Not valid JSON -> fall through to HTML/text loading
  }

  // 2. Fallback: load as HTML (or plain text) using $generateNodesFromDOM
  if (!loadedJSON) {
    editor.update(
      () => {
        try {
          const parser = new DOMParser();
          const dom = parser.parseFromString(htmlFallbackValue, 'text/html');
          const nodesFromHtml = $generateNodesFromDOM(editor, dom);

          const root = $getRoot();
          root.clear();

          if (!nodesFromHtml || nodesFromHtml.length === 0) {
            const p = $createParagraphNode();
            p.append($createTextNode(''));
            root.append(p);
          } else {
            let currentParagraph = null;
            for (const node of nodesFromHtml) {
              if ($isElementNode(node)) {
                currentParagraph = null;
                root.append(node);
              } else if (node.getType() === 'text' || node.getType() === 'link') {
                if (!currentParagraph) {
                  currentParagraph = $createParagraphNode();
                  root.append(currentParagraph);
                }
                currentParagraph.append(node);
              } else {
                root.append(node);
              }
            }
          }
          root.selectEnd();
          console.log('[InitialStatePlugin] Loaded as HTML fallback successfully.');
        } catch (err) {
          console.error('[InitialStatePlugin] Failed to load HTML content:', err);
          const root = $getRoot();
          root.clear();
          const p = $createParagraphNode();
          p.append($createTextNode(String(htmlFallbackValue)));
          root.append(p);
        }
      },
      { discrete: true },
    );
  }
}

function InitialStatePlugin({ content, studyUid, prefillContent }: { content: string | null, studyUid: string, prefillContent?: string | null }) {
  const [editor] = useLexicalComposerContext();
  const [isInitialized, setIsInitialized] = useState(false);
  const lastPrefillRef = useRef<string | null>(null);

  // Template prefill: when prefillContent changes to a non-null value, reload the editor
  // (bypasses the one-time initialization so a template can replace existing content).
  useEffect(() => {
    if (prefillContent === null || typeof prefillContent !== 'string') return;
    if (prefillContent === lastPrefillRef.current) return;
    lastPrefillRef.current = prefillContent;
    // Invalidate cache so the prefilled content is not shadowed on next open
    if (studyUid) {
      editorStateCache.delete(studyUid);
    }
    applyContentToEditor(editor, prefillContent);
    setIsInitialized(true);
  }, [prefillContent, editor, studyUid]);

  useEffect(() => {
    if (content === null || isInitialized) return;

    // 1. Restore from in-session cache if available (keeps unsaved edits across panel toggles)
    if (studyUid && editorStateCache.has(studyUid)) {
      console.log('[InitialStatePlugin] Restoring from cache for studyUid:', studyUid);
      try {
        const savedState = editorStateCache.get(studyUid);
        editor.setEditorState(savedState);
        console.log('[InitialStatePlugin] Cache restored successfully.');
        setIsInitialized(true);
        return;
      } catch (e) {
        console.error('[InitialStatePlugin] Failed to restore cache:', e);
      }
    }

    // 2. Empty content -> reset the editor to a blank state
    if (!content || typeof content !== 'string' || content.trim() === '') {
      editor.dispatchCommand(CLEAR_EDITOR_COMMAND, undefined);
      setIsInitialized(true);
      return;
    }

    applyContentToEditor(editor, content);
    setIsInitialized(true);
  }, [content, studyUid, editor, isInitialized]);
  return null;
}

function MeasurementInjectionPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const handleInjectMeasurement = (e: any) => {
      const measurement = e.detail?.measurement;
      if (!measurement) return;

      let displayText = 'Measurement added';
      // Try to intelligently parse OHIF measurement text
      if (measurement.displayText) {
        if (Array.isArray(measurement.displayText)) {
          displayText = measurement.displayText.join(', ');
        } else if (typeof measurement.displayText === 'object') {
          const primary = measurement.displayText.primary;
          if (Array.isArray(primary)) {
            displayText = primary.join(', ');
          } else if (primary) {
            displayText = primary.toString();
          } else {
            displayText = JSON.stringify(measurement.displayText);
          }
        } else {
          displayText = String(measurement.displayText);
        }
      } else if (measurement.text) {
        displayText = measurement.text;
      } else if (measurement.toolName) {
        displayText = `${measurement.toolName} annotation recorded.`;
      }

      const payload = {
        toolName: measurement.toolName || 'Measurement',
        displayText: displayText,
        value: measurement.value,
        unit: measurement.unit || '',
        description: measurement.description || measurement.label || measurement.text || '',
        seriesDescription: measurement.metadata?.SeriesDescription || '',
        modality: measurement.metadata?.Modality || '',
        referencedSeriesUid: measurement.referenceSeriesUID || '',
      };

      // 1. If AI Clinical Scribe WebSocket is connected, forward to AI so LLM contextually places it
      if (ScribeSocketService.isOpen()) {
        console.log('[MeasurementInjectionPlugin] Forwarding live DICOM measurement to AI Clinical Scribe:', payload);
        const sent = ScribeSocketService.send({
          action: 'dicom_measurement',
          measurement: payload,
        });
        if (sent) return;
      }

      // 2. Offline Fallback: append bullet if scribe socket is disconnected
      editor.update(() => {
        const root = $getRoot();
        const paragraphNode = $createParagraphNode();
        paragraphNode.append($createTextNode(`• ${displayText}`));
        root.append(paragraphNode);
      });
    };

    window.addEventListener('actecal:injectMeasurement', handleInjectMeasurement);
    return () => window.removeEventListener('actecal:injectMeasurement', handleInjectMeasurement);
  }, [editor]);

  return null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.split(',')[1] || result;
      resolve(base64);
    };
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}

function TextInjectionPlugin() {
  const [editor] = useLexicalComposerContext();

  useEffect(() => {
    const handleInsert = (e: any) => {
      const text = e.detail?.text;
      if (!text) return;
      editor.update(() => {
        const root = $getRoot();
        const paragraphNode = $createParagraphNode();
        paragraphNode.append($createTextNode(text));
        root.append(paragraphNode);
      });
    };

    window.addEventListener('actecal:insertTextToReport', handleInsert);
    return () => window.removeEventListener('actecal:insertTextToReport', handleInsert);
  }, [editor]);

  return null;
}

function SubmitReportPlugin({
  studyUid,
  transcriptRef,
  aiNotesRef,
}: {
  studyUid: string;
  transcriptRef?: React.MutableRefObject<string>;
  aiNotesRef?: React.MutableRefObject<string>;
}) {
  const [editor] = useLexicalComposerContext();
  const { servicesManager } = useSystem();
  const { uiNotificationService } = servicesManager.services;

  useEffect(() => {
    const handleSubmit = async (event?: Event) => {
      if (!studyUid) return;
      // Report sign-off: the buttons of the report panel send { reportType, addendumReason }; the old
      // Submit Report button sends nothing and means "final".
      const detail = ((event as CustomEvent | undefined)?.detail || {}) as { reportType?: string; addendumReason?: string };
      const reportType = ['draft', 'preliminary', 'final', 'addendum'].includes(detail.reportType || '')
        ? (detail.reportType as string)
        : 'final';
      if (
        (reportType === 'final' || reportType === 'addendum') &&
        !window.confirm(
          reportType === 'final'
            ? 'Sign this report as FINAL? A final report is locked. Later changes need an addendum.'
            : 'Sign this addendum? The final report stays as it is.'
        )
      ) {
        return;
      }

      try {
        uiNotificationService.show({
          title: 'Submitting Report',
          message: 'Preparing your report for submission...',
          type: 'info',
        });

        // 0. Finalize Scribe session if active so all pending transcripts are applied to the report
        if (typeof (window as any).actecalFinalizeConsultation === 'function') {
          console.log('[ScribeState] SUBMIT_REPORT: Finalizing Scribe consultation before submission...');
          try {
            await (window as any).actecalFinalizeConsultation();
          } catch (finErr) {
            console.warn('[ScribeState] Finalize consultation warning:', finErr);
          }
        }

        // 1. Extract JSON state
        const editorState = editor.getEditorState();
        const jsonState = editorState.toJSON();

        // 2. Generate PDF
        const editorRoot = document.querySelector('.ActecalReportingEditor-root') || document.querySelector('[data-lexical-editor]');
        if (!editorRoot) {
           throw new Error("Could not find editor DOM element");
        }

        uiNotificationService.show({
          title: 'Generating PDF',
          message: 'Creating PDF version of your report...',
          type: 'info',
        });

        const html2pdf = (await import('html2pdf.js')).default;

        const pdfOpt = {
          margin:       10,
          filename:     'report.pdf',
          image:        { type: 'jpeg', quality: 0.98 },
          html2canvas:  { scale: 2 },
          jsPDF:        { unit: 'mm', format: 'a4', orientation: 'portrait' }
        };

        const pdfBlob = await html2pdf().set(pdfOpt).from(editorRoot).output('blob');

        uiNotificationService.show({
          title: 'Uploading Report',
          message: 'Uploading report files to server...',
          type: 'info',
        });

        // 3. Submit via backend (erp-ui Receipt.js equivalent): backend uploads
        //    lexical + pdf + transcript + aiNotes to S3 and saves into test_reports
        const apiService = new ApiService();
        const pdfBase64 = await blobToBase64(pdfBlob);

        await apiService.submitReportViaERP({
          studyInstanceUid: studyUid,
          template: JSON.stringify(jsonState),
          pdfBase64,
          reportType,
          addendumReason: detail.addendumReason,
          transcript: transcriptRef?.current || '',
          aiNotes: aiNotesRef?.current || '',
        });
        window.dispatchEvent(new Event('report-submitted'));

        uiNotificationService.show({
          title: reportType === 'draft' ? 'Draft Saved' : reportType === 'preliminary' ? 'Preliminary Report Saved' : 'Report Submitted',
          message: reportType === 'draft' || reportType === 'preliminary' ? 'Report saved. You can keep editing it.' : 'Report successfully submitted to the server!',
          type: 'success',
          duration: 5000,
        });

      } catch (err: any) {
        console.error("Submit Report Failed:", err);
        uiNotificationService.show({
          title: 'Submission Failed',
          message: err.message || 'Failed to submit report',
          type: 'error',
          duration: 10000,
        });
      }
    };

    window.addEventListener('trigger-submit-report', handleSubmit);
    return () => {
      window.removeEventListener('trigger-submit-report', handleSubmit);
    };
  }, [editor, studyUid, uiNotificationService, transcriptRef, aiNotesRef]);

  return null;
}

function ToolbarPlugin({
  isExpanded,
  studyUid,
  erpRefId,
  department,
  testType,
  resolvedVisitId,
  onTranscriptChange,
  onNotesChange,
  onRecordingChange,
}: {
  isExpanded: boolean;
  studyUid: string;
  erpRefId: string;
  department: string;
  testType: string;
  resolvedVisitId?: string;
  onTranscriptChange?: (text: string) => void;
  onNotesChange?: (notes: string) => void;
  onRecordingChange?: (rec: boolean) => void;
}) {
  const [editor] = useLexicalComposerContext();
  const [isRecording, setIsRecording] = useState(false);
  const [blockType, setBlockType] = useState('paragraph');

  // ── Clinical Scribe (AI report polling) ─────────────────────────────
  const editorInstanceRef = useRef(null);
  editorInstanceRef.current = editor;
  const [visitId, setVisitId] = useState('');
  // Tenant used by the scribe API. In the standalone viewer neither
  // window.config.tenant nor localStorage.tenantName may be set, so fall back to
  // the URL ?tenant= param and ultimately the tenant embedded in the
  // recording_path returned by get-recording-config (e.g. erp-files/autolight/...).
  const [tenantName, setTenantName] = useState(
    () =>
      new URLSearchParams(window.location.search).get('tenant') ||
      window.config?.tenant ||
      localStorage.getItem('tenantName') ||
      ''
  );
  // effective visitId: recording-config visit_id takes priority, then
  // getAutoFillTemplate's visitId, then deterministic fallback on studyUid.
  // This guarantees each study/patient has an isolated session and cannot contaminate others!
  const fallbackStudyVisitId = studyUid ? ('study_' + studyUid.replace(/[^a-zA-Z0-9_-]/g, '_').slice(-24)) : '';
  const finalVisitId = visitId || resolvedVisitId || fallbackStudyVisitId || '';

  // The GPU box keys its transcript session on department/test_type as well as
  // tenant+visit, so forward the ids resolved from getAutoFillTemplate instead
  // of letting the socket fall back to its generic defaults.
  const handleLexicalApplied = useCallback((serialized: string) => {
    if (!studyUid || !serialized) return;
    try {
      const instance = editorInstanceRef.current;
      if (!instance) return;
      // Keep the in-session cache in step with socket-pushed content, otherwise
      // InitialStatePlugin restores a pre-push snapshot the next time the panel
      // is collapsed and re-opened, silently losing the live report.
      editorStateCache.set(studyUid, instance.parseEditorState(serialized));
    } catch (err) {
      console.warn('[scribe] could not cache pushed lexical state:', err);
    }
  }, [studyUid, editorInstanceRef]);

  // Forward ref for flushing accumulated chunks to GCS in fallback mode
  const flushAccumulatedChunksToGcsRef = useRef<() => Promise<void>>(async () => {});

  // Fallback mode state: when GPU WebSocket is healthy, audio chunks are kept in memory
  // and NOT uploaded to GCS (to avoid firing Pub/Sub webhooks that spin up Cloud Run and incur costs).
  // Chunks are ONLY uploaded to GCS if WebSocket fails or goes down (fallback mode).
  const isFallbackActiveRef = useRef<boolean>(false);

  const {
    startScribeSync,
    finalizeConsultation,
    resetSession,
    syncLexical,
    flushAudioBuffer,
    reportStatus,
    transport,
    serverHealth,
    isFallback: isScribeFallback,
    liveTranscript: scribeTranscript,
    runningSummary: scribeSummary,
  } = useClinicalScribe({
    tenantName,
    visitId: finalVisitId,
    department: department || 'radiology',
    testType: testType || 'radiodiagnosis',
    editorInstanceRef,
    onLexicalApplied: handleLexicalApplied,
    onFallbackActivated: () => {
      console.warn('[scribe] onFallbackActivated received -> enabling chunk uploads for Cloud Run');
      isFallbackActiveRef.current = true;
      flushAccumulatedChunksToGcsRef.current();
    },
    ensureChunksUploaded: async () => {
      await flushAccumulatedChunksToGcsRef.current();
    },
  });

  useEffect(() => {
    if (transport === 'polling') {
      isFallbackActiveRef.current = true;
      flushAccumulatedChunksToGcsRef.current();
    }
  }, [transport]);

  useEffect(() => {
    if (scribeTranscript !== undefined) {
      onTranscriptChange?.(scribeTranscript);
    }
  }, [scribeTranscript, onTranscriptChange]);

  useEffect(() => {
    if (scribeSummary !== undefined) {
      onNotesChange?.(scribeSummary);
    }
  }, [scribeSummary, onNotesChange]);

  useEffect(() => {
    onRecordingChange?.(isRecording);
  }, [isRecording, onRecordingChange]);

  // Server Fallback Signal (Green = Primary GPU, Orange = Fallback to Secondary Server)
  const isFallbackServer = isScribeFallback || isFallbackActiveRef.current || transport === 'polling' || serverHealth === 'fallback';

  const serverSignalBadge = {
    isFallback: isFallbackServer,
    dotClass: isFallbackServer
      ? 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.9)] animate-pulse'
      : serverHealth === 'checking'
        ? 'bg-gray-400'
        : 'bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.8)]',
    pillClass: isFallbackServer
      ? 'text-amber-800 border-amber-300 bg-amber-50'
      : serverHealth === 'checking'
        ? 'text-gray-600 border-gray-300 bg-gray-50'
        : 'text-emerald-800 border-emerald-300 bg-emerald-50',
    label: isFallbackServer
      ? 'Fallback: Secondary Server'
      : serverHealth === 'checking'
        ? 'Checking Server...'
        : transport === 'websocket'
          ? 'Live (WS)'
          : 'Primary Server',
    tooltip: isFallbackServer
      ? 'Fallback to secondary servers. Response might be delayed by few seconds.'
      : 'Primary GPU Server connected (Real-time STT)',
  };

  // The MediaRecorder callback is created once (inside startRecording) and, on
  // its own, would keep capturing the scribe functions from the render where
  // visitId was still ''. Kept in refs so every call always uses the latest
  // instances bound to the current visitId.
  const startScribeSyncRef = useRef(startScribeSync);
  startScribeSyncRef.current = startScribeSync;
  const finalizeConsultationRef = useRef(finalizeConsultation);
  finalizeConsultationRef.current = finalizeConsultation;
  const resetSessionRef = useRef(resetSession);
  resetSessionRef.current = resetSession;
  const syncLexicalRef = useRef(syncLexical);
  syncLexicalRef.current = syncLexical;
  const flushAudioBufferRef = useRef(flushAudioBuffer);
  flushAudioBufferRef.current = flushAudioBuffer;
  const handleAudioChunkRef = useRef<(blob: Blob, mimeType: string) => void>(() => {});

  // Expose consultation finalizer globally for SubmitReportPlugin
  useEffect(() => {
    (window as any).actecalFinalizeConsultation = () => finalizeConsultationRef.current({ applyLexical: true });
    return () => {
      delete (window as any).actecalFinalizeConsultation;
    };
  }, []);

  // Whenever active study changes, reset study-specific scribe state
  useEffect(() => {
    console.log(`[ScribeState] ToolbarPlugin: active study changed to ${studyUid}`);
    setVisitId('');
    recordingConfigRef.current = null;
    recordingConfigForRefRef.current = null;
    autoStartedForRef.current = null;
    if (isRecordingRef.current) {
      handleStopRecording();
    }
  }, [studyUid]);

  const formatHeading = (headingSize) => {
    editor.update(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) {
        $setBlocksType(selection, () => $createHeadingNode(headingSize));
      }
    });
  };

  const formatQuote = () => {
    editor.update(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) {
        $setBlocksType(selection, () => $createQuoteNode());
      }
    });
  };

  const formatParagraph = () => {
    editor.update(() => {
      const selection = $getSelection();
      if ($isRangeSelection(selection)) {
        $setBlocksType(selection, () => $createParagraphNode());
      }
    });
  };

  const handleBlockTypeChange = (e) => {
    const type = e.target.value;
    setBlockType(type);
    if (type === 'h1' || type === 'h2') {
      formatHeading(type);
    } else if (type === 'quote') {
      formatQuote();
    } else {
      formatParagraph();
    }
  };

  // ── GCP audio recording (MediaRecorder) ─────────────────────────────
  const mediaRecorderRef = useRef<any>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recordingChunksRef = useRef<Blob[]>([]);
  const recordingConfigRef = useRef<any>(null);
  const recordingChunkIndexRef = useRef(0);
  // Tracks which ref (erpRefId or studyUid) we already auto-started for, so
  // recording begins once per study when the reporting panel opens.
  const autoStartedForRef = useRef<string | null>(null);
  // Which ref the GCP config in recordingConfigRef was fetched for, so a study
  // switch clears the stale visit id and re-fetches for the new patient.
  const recordingConfigForRefRef = useRef<string | null>(null);
  // Scribes the AI report polling start that is scheduled 3s after the first
  // chunk uploads, so a fast stop can cancel it (same behaviour as erp-ui).
  const scribeSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Tracks whether startScribeSync has already been scheduled for this
  // recording session so it fires on the FIRST successful upload (any chunk)
  // rather than being hard-gated on chunk_0 alone.
  const scribeSyncScheduledRef = useRef(false);
  // Webm/mp4 container header extracted from the first chunk, used to make
  // every subsequent chunk a standalone playable file (same as erp-ui).
  const containerHeaderRef = useRef<ArrayBuffer | null>(null);
  // How many chunk indexes have been pushed to the GPU box WebSocket. Tracked
  // separately from recordingChunkIndexRef so the socket can be replayed from
  // recordingChunksRef on (re)connect without re-sending what already went out.
  const wsSentCountRef = useRef(0);
  // The mimeType the live MediaRecorder is producing, reused to rebuild buffered
  // chunks for the WS catch-up flush.
  const recordingMimeTypeRef = useRef<string>('audio/webm');

  // Fallback mode state: when GPU WebSocket is healthy, audio chunks are kept in memory
  // and NOT uploaded to GCS (to avoid firing Pub/Sub webhooks that spin up Cloud Run and incur costs).
  // Chunks are ONLY uploaded to GCS if WebSocket fails or goes down (fallback mode).
  const lastUploadedChunkIndexRef = useRef<number>(0);
  const isFlushingChunksRef = useRef<boolean>(false);

  // Real-time 250ms audio streaming (Web Audio API 16kHz PCM)
  const audioContextRef = useRef<AudioContext | null>(null);
  const scriptProcessorRef = useRef<ScriptProcessorNode | null>(null);
  const isRecordingRef = useRef<boolean>(false);

  const fetchRecordingConfig = async () => {
    try {
      const apiService = new ApiService();
      const refId = (erpRefId || studyUid || 'unknown');
      const res = await apiService.getRecordingConfig(refId);
      // Backend sendResponse nests as { status, data: {...} }. Raw json (via
      // authFetch) gives res.data = the config object; some callers also hold
      // an axios-like { data: { data } } shape, so accept both.
      const d = res?.data?.data || res?.data;
      console.log('[scribe] fetchRecordingConfig for refId=', refId, 'parsed d=', d);
      if (d?.google_token && d?.bucket_details?.bucketName && d?.recording_path) {
        // Backend may return visit id under visit_id, visitId, or visitID.
        // Accept all shapes and coerce to string for consistent comparison.
        const rawVisitId = d?.visit_id || d?.visitId || d?.visitID;
        const visitIdStr = rawVisitId != null && String(rawVisitId).trim() !== '' ? String(rawVisitId) : '';
        // Tenant embedded in the recording_path (erp-files/<tenant>/...) wins,
        // then the URL ?tenant= param, then config/localStorage.
        const pathTenant = (d?.recording_path?.split('/') || [])[1];
        const effectiveTenant =
          pathTenant ||
          new URLSearchParams(window.location.search).get('tenant') ||
          window.config?.tenant ||
          localStorage.getItem('tenantName') ||
          '';
        if (effectiveTenant) setTenantName(effectiveTenant);
        recordingConfigRef.current = {
          token: d.google_token,
          bucket: d.bucket_details.bucketName,
          prefix: d.recording_path,
          visitId: visitIdStr || null,
          tenant: effectiveTenant || null,
        };
        recordingConfigForRefRef.current = refId;
        setVisitId(visitIdStr);
        return true;
      }
    } catch (err) {
      console.error('Failed to fetch recording config:', err);
    }
    console.warn('[scribe] fetchRecordingConfig FAILED for refId=', erpRefId || studyUid);
    return false;
  };

  const uploadToGcpPath = async (blob: Blob, fileName: string, mimeType: string, basePath?: string, metadata: Record<string, string> = {}) => {
    const cfg = recordingConfigRef.current;
    if (!blob || !cfg?.token || !cfg?.bucket || !cfg?.prefix) {
      console.warn('Recording config missing, skipping GCP upload');
      return false;
    }
    try {
      const fullName = `${basePath || cfg.prefix}/${fileName}`;
      const uploadUrl = `https://storage.googleapis.com/upload/storage/v1/b/${cfg.bucket}/o?uploadType=media&name=${encodeURIComponent(fullName)}`;
      const headers: Record<string, string> = {
        Authorization: `Bearer ${cfg.token}`,
        'Content-Type': mimeType || blob.type,
      };
      Object.entries(metadata).forEach(([key, value]) => {
        headers[key] = value;
      });
      const res = await fetch(uploadUrl, {
        method: 'POST',
        headers,
        body: blob,
      });
      if (!res.ok) throw new Error(`GCS upload failed: ${res.status}`);
      console.log('Uploaded to GCP:', fullName);
      return true;
    } catch (err) {
      console.error('Failed to upload to GCP:', err);
      return false;
    }
  };

  // Makes every MediaRecorder timeslice an independently playable webm/mp4 by
  // prepending the container header extracted from the first chunk (same as
  // erp-ui). Byte-identical output feeds both the GCS upload (Cloud API) and the
  // GPU box WebSocket, so both see exactly the same audio.
  const buildStandaloneChunk = useCallback(async (blob: Blob, mimeType: string) => {
    let prepared = blob;
    try {
      if (!containerHeaderRef.current) {
        // First chunk carries the container header; extract it and keep the
        // header-only portion for prepending to later chunks.
        const buffer = await blob.arrayBuffer();
        const headerEnd = extractContainerHeader(buffer, mimeType);
        if (headerEnd !== null && headerEnd > 0 && headerEnd < buffer.byteLength) {
          containerHeaderRef.current = buffer.slice(0, headerEnd);
        }
      } else {
        // Prepend the saved header so every chunk is independently playable.
        prepared = await prependHeader(containerHeaderRef.current, blob, mimeType);
      }
    } catch (err) {
      console.error('Failed to build standalone chunk, using raw:', err);
    }
    return prepared;
  }, []);

  // Flushes all accumulated audio slices in memory to the linked GCS folder
  // when fallback mode is activated, allowing Cloud Run to pick up the session.
  const flushAccumulatedChunksToGcs = useCallback(async () => {
    if (isFlushingChunksRef.current) return;
    isFlushingChunksRef.current = true;
    try {
      let cfg = recordingConfigRef.current;
      if (!cfg?.token || !cfg?.bucket || !cfg?.prefix) {
        await fetchRecordingConfig();
        cfg = recordingConfigRef.current;
      }
      if (!cfg?.token || !cfg?.bucket || !cfg?.prefix) {
        console.warn('[scribe] Cannot flush chunks to GCP: recording config missing');
        return;
      }

      console.warn('[scribe] ⚠️ Fallback activated: uploading accumulated audio chunks to GCS linked folder for Cloud Run');
      const mime = recordingMimeTypeRef.current || 'audio/webm';
      const ext = mime.includes('mp4') ? 'mp4' : 'webm';

      while (lastUploadedChunkIndexRef.current < recordingChunksRef.current.length) {
        const idx = lastUploadedChunkIndexRef.current;
        const rawBlob = recordingChunksRef.current[idx];
        if (rawBlob) {
          try {
            const uploadBlob = await buildStandaloneChunk(rawBlob, mime);
            const meta = idx === 0 ? {
              'x-goog-meta-department': department || 'general',
              'x-goog-meta-test_type': testType || 'consultation',
              'x-goog-meta-tenant': tenantName || '',
            } : {};
            const ok = await uploadToGcpPath(uploadBlob, `chunk_${idx}.${ext}`, mime, undefined, meta);
            console.log(`[scribe] Fallback catch-up: chunk_${idx}.${ext} uploaded to GCS, ok=${ok}`);
            if (ok) {
              lastUploadedChunkIndexRef.current = idx + 1;
            } else {
              break;
            }
          } catch (err) {
            console.error(`[scribe] Fallback catch-up failed for chunk_${idx}:`, err);
            break;
          }
        } else {
          lastUploadedChunkIndexRef.current = idx + 1;
        }
      }
    } finally {
      isFlushingChunksRef.current = false;
    }
  }, [buildStandaloneChunk, department, testType, tenantName]);
  flushAccumulatedChunksToGcsRef.current = flushAccumulatedChunksToGcs;

  const handleAudioChunk = async (blob: Blob, mimeType: string) => {
    recordingMimeTypeRef.current = mimeType;
    const index = recordingChunkIndexRef.current;
    recordingChunkIndexRef.current += 1;

    // Extract container header on first chunk so it's ready if fallback happens later
    if (index === 0 && !containerHeaderRef.current) {
      try {
        const buffer = await blob.arrayBuffer();
        const headerEnd = extractContainerHeader(buffer, mimeType);
        if (headerEnd !== null && headerEnd > 0 && headerEnd < buffer.byteLength) {
          containerHeaderRef.current = buffer.slice(0, headerEnd);
        }
      } catch (e) {
        console.warn('[scribe] Could not extract container header from chunk 0:', e);
      }
    }

    // Normal mode: WebSocket is active. Do NOT upload chunks to GCS.
    // This avoids triggering GCS Pub/Sub and prevents unnecessary Cloud Run billing.
    if (!isFallbackActiveRef.current) {
      console.log(`[scribe] Normal WebSocket mode: holding 30s chunk_${index} in memory buffer (Cloud Run spared)`);
      return;
    }

    // Fallback mode: GPU is down or unreachable.
    // Upload this chunk to GCS to trigger Cloud Run transcription!
    const uploadBlob = await buildStandaloneChunk(blob, mimeType);
    const ext = mimeType?.includes('mp4') ? 'mp4' : 'webm';
    const meta = index === 0
      ? {
          'x-goog-meta-department': department || 'general',
          'x-goog-meta-test_type': testType || 'consultation',
          'x-goog-meta-tenant': tenantName || '',
        }
      : {};
    const ok = await uploadToGcpPath(uploadBlob, `chunk_${index}.${ext}`, mimeType, undefined, meta);
    console.log(`[scribe] Fallback mode: 30s chunk_${index} uploaded to GCP, ok=`, ok);
    if (ok) {
      lastUploadedChunkIndexRef.current = Math.max(lastUploadedChunkIndexRef.current, index + 1);
    }
  };
  handleAudioChunkRef.current = handleAudioChunk;

  const handleStopRecording = async () => {
    const recorder = mediaRecorderRef.current;
    // Await the recorder's onstop so the final ondataavailable chunk (sent by
    // the browser before the stop event) is captured before we build the
    // complete blob and call finalize.
    try {
      if (recorder && recorder.state !== 'inactive') {
        await new Promise((resolve) => {
          const prevOnstop = recorder.onstop;
          recorder.onstop = () => { try { prevOnstop?.(); } catch (_) { /* noop */ } resolve(undefined); };
          try {
            recorder.stop();
          } catch (_) {
            resolve(undefined);
          }
        });
      }
    } catch (err) {
      console.warn('[scribe] handleStopRecording: recorder.stop() threw', err);
    }

    // If fallback mode was active, ensure all chunks up to the final one are uploaded to GCS
    if (isFallbackActiveRef.current) {
      try {
        await flushAccumulatedChunksToGcs();
      } catch (flushErr) {
        console.error('[scribe] Final fallback chunk flush error:', flushErr);
      }
    }

    isRecordingRef.current = false;
    if (scriptProcessorRef.current) {
      try { scriptProcessorRef.current.disconnect(); } catch (_) {}
      scriptProcessorRef.current = null;
    }
    if (audioContextRef.current) {
      try { audioContextRef.current.close(); } catch (_) {}
      audioContextRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    mediaRecorderRef.current = null;
    recordingChunkIndexRef.current = 0;
    setIsRecording(false);
    // Flush pending speech buffer to GPU server:
    // This transcribes the last spoken words, runs lexical compilation on all accumulated chunks,
    // and emits parallel_summary to update the editor — while MAINTAINING the session and WebSocket!
    if (ScribeSocketService.isOpen()) {
      console.log(`[ScribeState] MIC_OFF: Flushing audio buffer to GPU server for ${finalVisitId} (maintaining session)`);
      flushAudioBufferRef.current?.();
    }

    // 2. Background upload of full audio blob
    const mimeType = recorder?.mimeType || 'audio/webm';
    const fullBlob = new Blob(recordingChunksRef.current, { type: mimeType });
    recordingChunksRef.current = [];
    try {
      if (fullBlob.size > 0) {
        const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const ext = mimeType?.includes('mp4') ? 'mp4' : 'webm';
        const cfg = recordingConfigRef.current;
        const completeBase = cfg?.prefix?.replace(/^erp-files\//, 'erp-file-complete/');
        uploadToGcpPath(fullBlob, `complete_recording_${ts}.${ext}`, mimeType, completeBase).catch((err) => {
          console.error('[scribe] Failed to upload complete recording in background:', err);
        });
      }
    } catch (err) {
      console.error('[scribe] Failed to prepare complete recording:', err);
    }
  };

  // Shared recording start: fetches GCP config (keyed by ref id / receipt no),
  // grabs the mic, and starts MediaRecorder with 30s chunks. Used both by the
  // mic button and the auto-start on reporting-panel open.
  const startRecording = async (opts?: { silent?: boolean }) => {
    if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
      return;
    }
    console.log(`[ScribeState] MIC_ON: starting/resuming microphone for finalVisitId=${finalVisitId}`);
    try {
      const ok = await fetchRecordingConfig();
      if (!ok) {
        console.warn(`[ScribeState] No GCP recording config for ref, proceeding with direct GPU WebSocket using session ${finalVisitId}`);
      }

      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      streamRef.current = stream;

      // 1. Ensure Scribe WebSocket sync is active for this visit
      if (!ScribeSocketService.isOpen()) {
        console.log(`[ScribeState] MIC_ON: Connecting Scribe WebSocket for ${finalVisitId}`);
        await startScribeSyncRef.current();
      }

      // DO NOT reset session! The session is maintained across mic on/off for the same visitId.

      // Sync active editor state to GPU server so it refits the active template
      try {
        const currentEditor = editorInstanceRef.current;
        if (currentEditor) {
          const editorState = currentEditor.getEditorState();
          syncLexicalRef.current?.(editorState.toJSON());
        }
      } catch (err) {
        console.warn('[ScribeState] syncLexical call error:', err);
      }

      // 2. Set up Web Audio API 16kHz PCM streaming in milliseconds (256ms)
      try {
        const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
        const audioCtx = new AudioCtx({ sampleRate: 16000 });
        audioContextRef.current = audioCtx;
        const source = audioCtx.createMediaStreamSource(stream);
        // 4096 samples at 16kHz = 256ms chunk cadence
        const bufferSize = 4096;
        const scriptNode = audioCtx.createScriptProcessor(bufferSize, 1, 1);
        scriptProcessorRef.current = scriptNode;

        scriptNode.onaudioprocess = (e) => {
          if (!isRecordingRef.current) return;
          const inputData = e.inputBuffer.getChannelData(0);
          const pcm16 = new Int16Array(inputData.length);
          let peak = 0;
          for (let i = 0; i < inputData.length; i++) {
            const s = Math.max(-1, Math.min(1, inputData[i]));
            pcm16[i] = s < 0 ? s * 0x8000 : s * 0x7FFF;
            const abs = Math.abs(pcm16[i]);
            if (abs > peak) peak = abs;
          }
          // Client-side VAD & silence/mute gating:
          // If doctor mutes mic or stays silent (peak < 300), do NOT send audio frames
          if (peak >= 300) {
            if (ScribeSocketService.isOpen()) {
              ScribeSocketService.sendBinary(pcm16.buffer);
            }
          }
        };

        source.connect(scriptNode);
        scriptNode.connect(audioCtx.destination);
        console.log('[scribe] Web Audio PCM real-time ms streamer active (256ms cadence)');
      } catch (pcmErr) {
        console.warn('[scribe] Could not start Web Audio PCM streamer:', pcmErr);
      }

      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      mediaRecorderRef.current = recorder;

      recordingChunksRef.current = [];
      recordingChunkIndexRef.current = 0;
      containerHeaderRef.current = null;
      scribeSyncScheduledRef.current = true;
      wsSentCountRef.current = 0;
      recordingMimeTypeRef.current = mimeType;
      isFallbackActiveRef.current = false;
      lastUploadedChunkIndexRef.current = 0;
      isFlushingChunksRef.current = false;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          recordingChunksRef.current.push(event.data);
          handleAudioChunkRef.current(event.data, mimeType);
        }
      };

      recorder.onerror = (event: any) => {
        console.error('MediaRecorder error:', event.error);
        isRecordingRef.current = false;
        setIsRecording(false);
      };

      recorder.start(30000); // chunk every 30 seconds for Cloud Run GCS archival / fallback
      console.log('[scribe] MediaRecorder started, mimeType=', mimeType, 'chunk every 30s');
      isRecordingRef.current = true;
      setIsRecording(true);
      if (!opts?.silent) {
        console.log('Audio recording started (auto or manual)');
      }
    } catch (err) {
      console.warn('[scribe] startRecording failed:', err, { silent: opts?.silent });
      if (!opts?.silent) {
        console.error('Failed to start audio recording:', err);
      }
      isRecordingRef.current = false;
      setIsRecording(false);
    }
  };

  const handleMicClick = async () => {
    if (isRecording) {
      await handleStopRecording();
      return;
    }
    await startRecording();
  };

  // Prefetch GCP recording config as soon as the patient's ref id is resolved,
  // so the visit id is known before recording starts (same as erp-ui where
  // recording + AI polling are both keyed on recordingConfig.visitId).
  useEffect(() => {
    if (!erpRefId) return;

    // Switching to a new study/ref: drop the previous patient's visit id and
    // config so recording + polling re-key to the new patient's visit.
    if (recordingConfigForRefRef.current !== erpRefId) {
      recordingConfigRef.current = null;
      recordingConfigForRefRef.current = null;
      autoStartedForRef.current = null;
      setVisitId('');
      setTenantName('');
    }

    let cancelled = false;
    fetchRecordingConfig().finally(() => {
      if (!cancelled) {
        setVisitId(recordingConfigRef.current?.visitId || '');
      }
    });
    return () => { cancelled = true; };
  }, [erpRefId]);

  // Auto-start recording only once the ref id AND its visit id are resolved
  // (same as erp-ui Receipt.js: patientData.receipt_no && recordingConfig.visitId
  // && isAiListening). Browser mic permission may prompt; if blocked it fails
  // silently and the mic button still works.
  useEffect(() => {
    if (!erpRefId || !finalVisitId) {
      console.log('[scribe] auto-start skip:', { erpRefId, finalVisitId });
      return;
    }

    if (autoStartedForRef.current === erpRefId) return;
    autoStartedForRef.current = erpRefId;

    // Small delay so the editor + template auto-fill is ready first.
    const t = setTimeout(() => {
      console.log('[scribe] auto-starting recording for', erpRefId, finalVisitId);
      // If still recording for a previous study, stop it before starting anew.
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        handleStopRecording().finally(() => startRecording({ silent: true }));
      } else {
        startRecording({ silent: true });
      }
    }, 800);

    return () => clearTimeout(t);
  }, [erpRefId, finalVisitId]);

  // Cleanup recording (mic + stream) when the toolbar unmounts
  useEffect(() => {
    return () => {
      if (scribeSyncTimerRef.current) {
        clearTimeout(scribeSyncTimerRef.current);
        scribeSyncTimerRef.current = null;
      }
      const recorder = mediaRecorderRef.current;
      if (recorder && recorder.state !== 'inactive') {
        try {
          recorder.stop();
        } catch (_) {
          /* noop */
        }
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
        streamRef.current = null;
      }
      recordingChunksRef.current = [];
      containerHeaderRef.current = null;
      wsSentCountRef.current = 0;
      lastUploadedChunkIndexRef.current = 0;
      isFallbackActiveRef.current = false;
    };
  }, []);

  const insertTable = () => {
    const rows = prompt("Enter number of rows:", "3");
    if (!rows) return;
    const columns = prompt("Enter number of columns:", "3");
    if (!columns) return;

    // Convert to string as Lexical expects string for columns/rows in some versions, or number in others.
    // Lexical's default TablePlugin expects { columns: string, rows: string } or { columns: number, rows: number }.
    // Passing as strings matches the previous hardcoded behavior.
    editor.dispatchCommand(INSERT_TABLE_COMMAND, { columns, rows });
  };

  const buttonClass = "px-1.5 py-0.5 min-w-[28px] bg-white rounded flex items-center justify-center hover:bg-gray-100 hover:text-black transition-colors border border-gray-300 shadow-sm text-gray-700";

  return (
    <div className="sticky top-0 z-10 w-full flex flex-col">
      <div className="flex flex-wrap gap-1 p-1 bg-white border-b border-gray-300 items-center text-sm text-gray-800 shadow-sm overflow-visible">
        {!isExpanded ? (
        <div className="flex flex-col gap-1 w-full overflow-hidden">
          <div className="flex flex-nowrap gap-1 items-center w-full">
            <button
              onClick={handleMicClick}
              className={`${buttonClass} ${isRecording ? 'bg-red-100 text-red-700 border-red-300 animate-pulse' : 'text-blue-600 font-bold border-blue-200 hover:bg-blue-50'} shrink-0`}
              title="Record audio and save to GCP"
            >
              {isRecording ? '🛑 Rec...' : '🎤 Record'}
            </button>

            {/* Server Fallback Signal (Green to Orange) */}
            <span
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold flex items-center gap-1.5 cursor-default transition-all ${serverSignalBadge.pillClass}`}
              title={serverSignalBadge.tooltip}
            >
              <span className={`w-2 h-2 rounded-full ${serverSignalBadge.dotClass}`} />
              {serverSignalBadge.label}
            </span>

            {/* Active Session & Patient indicator */}
            <span
              className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-mono bg-gray-100 text-gray-700 border border-gray-300 flex items-center gap-1 cursor-default"
              title={`Active Session: ${finalVisitId || 'unassigned'} | ERP Ref: ${erpRefId || 'none'} | Dept: ${department || 'auto'}`}
            >
              <span>ID:</span>
              <span className="font-bold text-blue-700">
                {finalVisitId ? (finalVisitId.length > 10 ? `${finalVisitId.slice(0, 8)}…` : finalVisitId) : 'none'}
              </span>
            </span>

            {/* Manual Session Reset */}
            <button
              type="button"
              onClick={() => {
                if (confirm(`Reset speech transcripts for session ${finalVisitId}?`)) {
                  console.log(`[ScribeState] User triggered manual session reset for ${finalVisitId}`);
                  resetSessionRef.current?.({ clearTranscripts: true });
                  setLiveTranscript('');
                  setAiNotes('');
                }
              }}
              className="shrink-0 text-[10px] text-gray-500 hover:text-red-600 px-1 py-0.5 border border-gray-200 hover:border-red-300 rounded bg-white transition-colors"
              title="Reset speech transcription for this session"
            >
              🔄
            </button>

            <div className="w-px h-5 bg-gray-300 mx-0.5 shrink-0"></div>

            <select
              onChange={(e) => {
                editor.update(() => {
                  const selection = $getSelection();
                  if ($isRangeSelection(selection)) {
                    $patchStyleText(selection, { 'font-family': e.target.value });
                  }
                });
              }}
              className="px-1.5 py-1 bg-white border border-gray-300 rounded text-gray-700 shadow-sm focus:outline-none focus:ring-1 focus:ring-blue-500 w-auto min-w-0"
              defaultValue="Arial"
            >
              <option value="Arial">Arial</option>
              <option value="Times New Roman">Times New Roman</option>
              <option value="Courier New">Courier New</option>
              <option value="Georgia">Georgia</option>
              <option value="Verdana">Verdana</option>
            </select>

            <select
              onChange={(e) => {
                editor.update(() => {
                  const selection = $getSelection();
                  if ($isRangeSelection(selection)) {
                    $patchStyleText(selection, { 'font-size': e.target.value });
                  }
                });
              }}
              className="px-1.5 py-1 bg-white border border-gray-300 rounded text-gray-700 shadow-sm focus:outline-none focus:ring-1 focus:ring-blue-500 w-auto min-w-0"
              defaultValue="14px"
            >
              <option value="12px">12px</option>
              <option value="14px">14px</option>
              <option value="16px">16px</option>
              <option value="18px">18px</option>
              <option value="20px">20px</option>
              <option value="24px">24px</option>
            </select>
          </div>

          <div className="flex flex-nowrap gap-1 items-center w-full mt-1">
            <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold')} className={buttonClass + " font-bold shrink-0"} title="Bold">B</button>
            <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic')} className={buttonClass + " italic font-serif shrink-0"} title="Italic">I</button>
            <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'underline')} className={buttonClass + " underline shrink-0"} title="Underline">U</button>

            <div className="w-px h-5 bg-gray-300 mx-0.5 shrink-0"></div>

            <button onClick={() => editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)} className={buttonClass + " shrink-0"} title="Bullet List">• List</button>
            <button onClick={insertTable} className={buttonClass + " shrink-0"} title="Table">⊞</button>

            <div className="w-px h-5 bg-gray-300 mx-0.5 shrink-0"></div>

            <select
              onChange={(e) => {
                const val = e.target.value;
                if (val === 'undo') {
                  editor.dispatchCommand(UNDO_COMMAND, undefined);
                } else if (val === 'redo') {
                  editor.dispatchCommand(REDO_COMMAND, undefined);
                } else if (val === 'strikethrough') {
                  editor.dispatchCommand(FORMAT_TEXT_COMMAND, val);
                } else if (val === 'number') {
                  editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined);
                } else if (['left', 'center', 'right', 'justify'].includes(val)) {
                  editor.dispatchCommand(FORMAT_ELEMENT_COMMAND, val);
                } else if (['h1', 'h2', 'quote', 'paragraph'].includes(val)) {
                   setBlockType(val);
                   if (val === 'h1' || val === 'h2') {
                     formatHeading(val);
                   } else if (val === 'quote') {
                     formatQuote();
                   } else {
                     formatParagraph();
                   }
                }
                e.target.value = '';
              }}
              className="px-1.5 py-1 bg-white border border-gray-300 rounded text-gray-700 shadow-sm focus:outline-none focus:ring-1 focus:ring-blue-500 flex-1 min-w-0"
              defaultValue=""
            >
              <option value="" disabled hidden>More...</option>
              <optgroup label="History">
                <option value="undo">Undo</option>
                <option value="redo">Redo</option>
              </optgroup>
            <optgroup label="Blocks">
              <option value="paragraph">Normal</option>
              <option value="h1">Heading 1</option>
              <option value="h2">Heading 2</option>
              <option value="quote">Quote</option>
            </optgroup>
            <optgroup label="Text & Lists">
              <option value="strikethrough">Strikethrough</option>
              <option value="number">Numbered List</option>
            </optgroup>
            <optgroup label="Align">
              <option value="left">Left</option>
              <option value="center">Center</option>
              <option value="right">Right</option>
              <option value="justify">Justify</option>
            </optgroup>
          </select>
          </div>
        </div>
      ) : (
        <>
          <button
            onClick={handleMicClick}
            className={`${buttonClass} ${isRecording ? 'bg-red-100 text-red-700 border-red-300 animate-pulse' : 'text-blue-600 font-bold border-blue-200 hover:bg-blue-50'}`}
            title="Record audio and save to GCP"
          >
            {isRecording ? '🛑 Recording...' : '🎤 Record'}
          </button>

          {/* Server Fallback Signal (Green to Orange) */}
          <span
            className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold flex items-center gap-1.5 cursor-default transition-all ${serverSignalBadge.pillClass}`}
            title={serverSignalBadge.tooltip}
          >
            <span className={`w-2 h-2 rounded-full ${serverSignalBadge.dotClass}`} />
            {serverSignalBadge.label}
          </span>

          {/* Active Session & Patient indicator */}
          <span
            className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-mono bg-gray-100 text-gray-700 border border-gray-300 flex items-center gap-1 cursor-default"
            title={`Active Session: ${finalVisitId || 'unassigned'} | ERP Ref: ${erpRefId || 'none'} | Dept: ${department || 'auto'}`}
          >
            <span>ID:</span>
            <span className="font-bold text-blue-700">
              {finalVisitId ? (finalVisitId.length > 14 ? `${finalVisitId.slice(0, 12)}…` : finalVisitId) : 'none'}
            </span>
          </span>

          {/* Manual Session Reset */}
          <button
            type="button"
            onClick={() => {
              if (confirm(`Reset speech transcripts for session ${finalVisitId}?`)) {
                console.log(`[ScribeState] User triggered manual session reset for ${finalVisitId}`);
                resetSessionRef.current?.({ clearTranscripts: true });
                setLiveTranscript('');
                setAiNotes('');
              }
            }}
            className="shrink-0 text-[10px] text-gray-500 hover:text-red-600 px-1.5 py-0.5 border border-gray-200 hover:border-red-300 rounded bg-white transition-colors"
            title="Reset speech transcription for this session"
          >
            🔄 Reset
          </button>

          <div className="w-px h-5 bg-gray-300 mx-1"></div>

          <select
            value={blockType}
            onChange={handleBlockTypeChange}
            className="px-2 py-1 bg-white border border-gray-300 rounded text-gray-700 shadow-sm focus:outline-none focus:ring-1 focus:ring-blue-500 max-w-[100px]"
          >
            <option value="paragraph">Normal</option>
            <option value="h1">Heading 1</option>
            <option value="h2">Heading 2</option>
            <option value="quote">Quote</option>
          </select>

          <div className="w-px h-5 bg-gray-300 mx-1"></div>

          <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'bold')} className={buttonClass + " font-bold"} title="Bold">B</button>
          <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'italic')} className={buttonClass + " italic font-serif"} title="Italic">I</button>
          <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'underline')} className={buttonClass + " underline"} title="Underline">U</button>
          <button onClick={() => editor.dispatchCommand(FORMAT_TEXT_COMMAND, 'strikethrough')} className={buttonClass + " line-through"} title="Strikethrough">S</button>

          <div className="w-px h-5 bg-gray-300 mx-1"></div>

          <button onClick={() => editor.dispatchCommand(INSERT_UNORDERED_LIST_COMMAND, undefined)} className={buttonClass} title="Bullet List">• List</button>
          <button onClick={() => editor.dispatchCommand(INSERT_ORDERED_LIST_COMMAND, undefined)} className={buttonClass} title="Numbered List">1. List</button>
          <button onClick={insertTable} className={buttonClass} title="Table">⊞</button>

          <div className="w-px h-5 bg-gray-300 mx-1"></div>

          <select
            onChange={(e) => editor.dispatchCommand(FORMAT_ELEMENT_COMMAND, e.target.value)}
            className="px-2 py-1 bg-white border border-gray-300 rounded text-gray-700 shadow-sm focus:outline-none focus:ring-1 focus:ring-blue-500 max-w-[90px]"
            defaultValue=""
          >
            <option value="" disabled hidden>Align</option>
            <option value="left">Left</option>
            <option value="center">Center</option>
            <option value="right">Right</option>
            <option value="justify">Justify</option>
          </select>
        </>
      )}
    </div>

    {/* Fallback Notice Banner (Green to Orange transition) */}
    {isFallbackServer && (
      <div className="w-full bg-amber-50/95 border-b border-amber-200 text-amber-900 text-[11px] px-2.5 py-1 flex items-center justify-between gap-1 font-medium transition-all shadow-sm">
        <div className="flex items-center gap-1.5">
          <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse shrink-0" />
          <span>Fallback to secondary servers. Response might be delayed by few seconds.</span>
        </div>
        <span className="text-[9px] text-amber-800 font-bold bg-amber-200/80 px-1.5 py-0.5 rounded border border-amber-300 uppercase tracking-wider shrink-0">
          Cloud Fallback Active
        </span>
      </div>
    )}
  </div>
  );
}

// Read the study UID directly from the URL query params. On direct viewer
// links (e.g. /viewer?StudyInstanceUIDs=...) the viewport grid service may not
// be populated on mount, so this is the reliable source for auto-fill.
// ─── Webm/mp4 header helpers (same as erp-ui RecordingWidget) ──────────
// Correct EBML VINT parsing: the ID vint and the size vint are two separate
// variable-length integers (ID first, then the size vint that follows it).
// The erp-ui original lumped the size in with the ID bytes, which produced a
// nonsense size and made extractWebmHeader fail -> only chunk_0 (which natively
// carries the init segment) was playable.
const readVint = (data: Uint8Array, offset: number) => {
  if (offset >= data.length) return null;
  const first = data[offset];
  if (first === undefined || first === 0) return null;

  // ID vint length: leading set bit position encodes the byte count.
  let idLength = 1;
  let idMask = 0x80;
  while (idLength <= 8 && !(first & idMask)) {
    idLength += 1;
    idMask >>= 1;
  }
  if (idLength > 8 || offset + idLength > data.length) return null;

  let id = 0;
  for (let i = 0; i < idLength; i += 1) id = id * 256 + data[offset + i];

  // Size vint starts right after the ID bytes.
  const sizePos = offset + idLength;
  if (sizePos >= data.length) return null;

  let sizeLength = 1;
  let sizeMask = 0x80;
  while (sizeLength <= 8 && !(data[sizePos] & sizeMask)) {
    sizeLength += 1;
    sizeMask >>= 1;
  }
  if (sizeLength > 8 || sizePos + sizeLength > data.length) return null;

  let size = data[sizePos] & (sizeMask - 1);
  for (let i = 1; i < sizeLength; i += 1) size = size * 256 + data[sizePos + i];

  const isUnknownSize = size === 2 ** (7 * sizeLength) - 1;

  // dataStart = start of the content (after ID + size vint).
  return { length: idLength, id, size, sizeLength, dataStart: sizePos + sizeLength, isUnknownSize };
};

const WEBM_CLUSTER_ID = 0x1f43b675;
const WEBM_TIMECODE_ID = 0xe7;
const WEBM_CLUSTER_SIGNATURE = [0x1f, 0x43, 0xb6, 0x75];

// Scans raw bytes for the Cluster element signature (0x1F 0x43 0xB6 0x75) and
// keeps hits that parse as a Cluster whose first child is a Timecode element.
// MediaRecorder timeslice blobs (especially after the first) often begin
// mid-cluster / mid-block, so there is no valid EBML header to walk from —
// signature scanning finds clusters regardless of where the blob starts.
const findWebmClusters = (data: Uint8Array) => {
  const limit = data.length;
  const clusters: { offset: number; timecode: any }[] = [];
  let pos = 0;
  while (pos + 4 <= limit) {
    const rel = data.subarray(pos, limit).indexOf(WEBM_CLUSTER_SIGNATURE[0]);
    if (rel === -1) break;
    const cand = pos + rel;
    if (
      cand + 4 <= limit &&
      data[cand + 1] === WEBM_CLUSTER_SIGNATURE[1] &&
      data[cand + 2] === WEBM_CLUSTER_SIGNATURE[2] &&
      data[cand + 3] === WEBM_CLUSTER_SIGNATURE[3]
    ) {
      const cluster = readVint(data, cand);
      if (cluster && cluster.id === WEBM_CLUSTER_ID && cluster.dataStart < limit) {
        const timecode = readVint(data, cluster.dataStart);
        if (
          timecode &&
          timecode.id === WEBM_TIMECODE_ID &&
          timecode.size >= 1 &&
          timecode.size <= 8 &&
          timecode.dataStart + timecode.size <= limit
        ) {
          clusters.push({ offset: cand, timecode });
        }
      }
      pos = cand + 4;
    } else {
      pos = cand + 1;
    }
  }
  return clusters;
};

const extractWebmHeader = (buffer: ArrayBuffer) => {
  const clusters = findWebmClusters(new Uint8Array(buffer));
  return clusters.length ? clusters[0].offset : null;
};

const extractMp4Header = (buffer: ArrayBuffer) => {
  const view = new DataView(buffer);
  let offset = 0;
  while (offset + 8 <= view.byteLength) {
    const size = view.getUint32(offset);
    const type = String.fromCharCode(
      view.getUint8(offset + 4), view.getUint8(offset + 5),
      view.getUint8(offset + 6), view.getUint8(offset + 7)
    );
    if (type === 'moof') return offset;
    if (size < 8 || offset + size > view.byteLength) return null;
    offset += size;
  }
  return null;
};

const extractContainerHeader = (buffer: ArrayBuffer, mimeType: string) => {
  if (mimeType === 'audio/webm') return extractWebmHeader(buffer);
  if (mimeType === 'audio/mp4') return extractMp4Header(buffer);
  return null;
};

// ─── Timeline normalization helpers ──────────────────────────────────────────
// Mid-stream chunks carry ABSOLUTE cluster timecodes (30s, 60s, ...). Prepending
// the init header alone leaves chunk_1+ with a silent lead-in equal to the
// original start time, so only chunk_0 sounds correct. We rewrite every webm
// cluster timecode relative to the chunk's first cluster, and shift mp4 moof
// fragments back by the first fragment's decode time, so each uploaded chunk
// plays audio immediately from t=0.

const readUint64BE = (view: DataView, offset: number) => {
  const hi = view.getUint32(offset);
  const lo = view.getUint32(offset + 4);
  return hi * 2 ** 32 + lo;
};

const writeUint64BE = (view: DataView, offset: number, value: number) => {
  view.setUint32(offset, Math.floor(value / 2 ** 32));
  view.setUint32(offset + 4, value >>> 0);
};

const normalizeWebmTimecodes = (chunkBytes: Uint8Array) => {
  const patch = new Uint8Array(chunkBytes);
  const clusters = findWebmClusters(patch);
  if (!clusters.length) {
    return patch.slice(patch.byteOffset, patch.byteOffset + patch.byteLength);
  }

  let baseTimecode: number | null = null;
  for (const c of clusters) {
    const tc = c.timecode;
    let timecode = 0;
    for (let i = 0; i < tc.size; i += 1) {
      timecode = timecode * 256 + patch[tc.dataStart + i];
    }
    if (baseTimecode === null) baseTimecode = timecode;
    let adjusted = timecode - baseTimecode;
    for (let i = tc.size - 1; i >= 0; i -= 1) {
      patch[tc.dataStart + i] = adjusted & 0xff;
      adjusted = Math.floor(adjusted / 256);
    }
  }

  return patch.slice(patch.byteOffset, patch.byteOffset + patch.byteLength);
};

const findBoxOffset = (view: DataView, start: number, end: number, type: string) => {
  let offset = start;
  while (offset + 8 <= end) {
    const size = view.getUint32(offset);
    if (size < 8) return -1;
    if (
      String.fromCharCode(
        view.getUint8(offset + 4),
        view.getUint8(offset + 5),
        view.getUint8(offset + 6),
        view.getUint8(offset + 7)
      ) === type
    ) {
      return offset;
    }
    offset += size;
  }
  return -1;
};

const normalizeMp4Fragments = (chunkBytes: Uint8Array) => {
  const limit = chunkBytes.length;
  const patch = new Uint8Array(chunkBytes);
  const view = new DataView(patch.buffer, patch.byteOffset, patch.byteLength);

  let baseDecodeTime: number | null = null;
  let offset = 0;
  while (offset + 8 <= limit) {
    const size = view.getUint32(offset);
    if (size < 8 || offset + size > limit) return null;
    const type = String.fromCharCode(
      view.getUint8(offset + 4),
      view.getUint8(offset + 5),
      view.getUint8(offset + 6),
      view.getUint8(offset + 7)
    );
    if (type === 'moof') {
      const moofEnd = offset + size;
      const trafPos = findBoxOffset(view, offset + 8, moofEnd, 'traf');
      const tfdtPos =
        trafPos >= 0
          ? findBoxOffset(view, trafPos + 8, moofEnd, 'tfdt')
          : -1;
      if (tfdtPos >= 0) {
        const version = view.getUint8(tfdtPos + 8);
        const valuePos = tfdtPos + 12 + (version === 1 ? 4 : 0);
        if (valuePos + (version === 1 ? 8 : 4) <= limit) {
          const decodeTime =
            version === 1
              ? readUint64BE(view, valuePos)
              : view.getUint32(valuePos);
          if (baseDecodeTime === null) baseDecodeTime = decodeTime;
          const adjusted = decodeTime - baseDecodeTime;
          if (version === 1) {
            writeUint64BE(view, valuePos, adjusted);
          } else {
            view.setUint32(valuePos, adjusted >>> 0);
          }
        }
      }
      offset += size;
    } else {
      offset += size;
    }
  }
  return patch.slice(patch.byteOffset, patch.byteOffset + patch.byteLength);
};

const prependHeader = async (
  headerBuffer: ArrayBuffer,
  chunkBlob: Blob,
  mimeType: string
) => {
  const chunkBytes = new Uint8Array(await chunkBlob.arrayBuffer());
  let body = chunkBytes;

  // Browsers re-emit the container header (EBML+Segment/Info/Tracks or
  // ftyp+moov) at the start of every timeslice blob. Prepending the chunk-0
  // header on top of that nests two headers and breaks the file. Strip the
  // chunk's own header, keeping only its media payload (clusters / moof+mdat
  // fragments).
  const headerEnd = extractContainerHeader(chunkBytes.buffer, mimeType);
  if (headerEnd !== null && headerEnd > 0 && headerEnd < chunkBytes.byteLength) {
    body = new Uint8Array(chunkBytes.buffer.slice(headerEnd, chunkBytes.byteLength));
  }

  // Rebase the chunk timeline so the uploaded file starts at t=0 (absolute
  // times like 30s/60s make every chunk after the first play with a silent
  // lead-in and puff the reported duration up to 1min/1min30s).
  if (mimeType === 'audio/webm') {
    const normalized = normalizeWebmTimecodes(body);
    if (normalized) body = normalized;
  } else if (mimeType === 'audio/mp4') {
    const normalized = normalizeMp4Fragments(body);
    if (normalized) body = normalized;
  }

  const merged = new Uint8Array(headerBuffer.byteLength + body.byteLength);
  merged.set(new Uint8Array(headerBuffer), 0);
  merged.set(body, headerBuffer.byteLength);
  return new Blob([merged], { type: mimeType });
};

function getStudyUidFromUrl(): string {
  try {
    const params = new URLSearchParams(
      typeof window !== 'undefined' ? window.location.search : ''
    );
    const raw =
      params.get('StudyInstanceUIDs') ||
      params.get('StudyInstanceUID') ||
      '';
    return raw.split(/[,;]/).map((s) => s.trim()).filter(Boolean)[0] || '';
  } catch {
    return '';
  }
}

function ReportingPanel() {
  const { servicesManager, extensionManager, hotkeysManager } = useSystem();
  const { viewportGridService } = servicesManager.services;
  const [draftContent, setDraftContent] = useState<string | null>(null);
  const [studyUid, setStudyUid] = useState('');
  const [isExpanded, setIsExpanded] = useState(false);
  const editorContainerRef = useRef(null);
  const [templates, setTemplates] = useState<any[]>([]);
  const [selectedTemplateId, setSelectedTemplateId] = useState<string>('');
  const [prefillContent, setPrefillContent] = useState<string | null>(null);
  const [erpRefId, setErpRefId] = useState<string>('');
  const [departmentId, setDepartmentId] = useState<string>('');
  const [testId, setTestId] = useState<string>('');
  // Visit id resolved from getAutoFillTemplate (fallback when get-recording-config
  // does not include visit_id).
  const [resolvedVisitId, setResolvedVisitId] = useState<string>('');
  const [patientHistory, setPatientHistory] = useState<any[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const urlSeedAppliedRef = useRef(false);

  // ── Multi-view Switcher: Report, Notes, Transcript ──
  const [viewMode, setViewMode] = useState<'report' | 'notes' | 'transcript'>('report');
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [aiNotes, setAiNotes] = useState<string>('');
  const [isScribeRecording, setIsScribeRecording] = useState<boolean>(false);
  const transcriptRef = useRef<string>('');
  const aiNotesRef = useRef<string>('');

  const handleTranscriptChange = useCallback((text: string) => {
    setLiveTranscript(text);
    transcriptRef.current = text;
  }, []);

  const handleNotesChange = useCallback((notes: string) => {
    setAiNotes(notes);
    aiNotesRef.current = notes;
  }, []);

  const handleRecordingChange = useCallback((rec: boolean) => {
    setIsScribeRecording(rec);
  }, []);

  // Fetch available report templates from the backend (ERP get-templates)
  useEffect(() => {
    let cancelled = false;
    const fetchTemplates = async () => {
      try {
        const apiService = new ApiService();
        const res = await apiService.getTemplates(100, 1);
        const list =
          res?.data?.data?.template || res?.data?.template || [];
        if (!cancelled) setTemplates(list);
      } catch (err) {
        console.warn('Failed to fetch templates:', err);
      }
    };
    fetchTemplates();
    return () => { cancelled = true; };
  }, []);

  // Template selection -> view-template -> fetch presigned URL -> prefill editor
  const handleTemplateSelect = async (templateId: string) => {
    setSelectedTemplateId(templateId);
    if (!templateId) {
      setPrefillContent(null);
      return;
    }
    try {
      const apiService = new ApiService();
      const res = await apiService.viewTemplate(templateId);
      const downloadUrl = res?.data?.data?.url || res?.data?.url;
      if (!downloadUrl) {
        console.warn('Template has no content URL');
        return;
      }
      const fetchRes = await fetch(downloadUrl);
      const text = await fetchRes.text();
      if (text) {
        setPrefillContent(text);
      }
    } catch (err) {
      console.error('Failed to load template content:', err);
    }
  };


  // Track the active study: seed it from the URL (direct viewer links), then
  // subscribe to viewport/grid changes to follow study switching. studyUid is
  // the source for rendering + auto-fill, so the URL seed guarantees the panel
  // opens with the correct study even before the grid service is populated.
  useEffect(() => {
    // Initial seed from the URL query param. Only applied once on mount so it
    // does not override later user-driven study switching.
    if (!urlSeedAppliedRef.current) {
      urlSeedAppliedRef.current = true;
      const urlUid = getStudyUidFromUrl();
      if (urlUid && urlUid !== studyUid) {
        setStudyUid(urlUid);
      }
    }

    const { viewportGridService } = servicesManager.services;

    const resolveActiveStudy = () => {
      const state = viewportGridService.getState();
      const activeViewport = state.viewports[state.activeViewportIndex];
      const currentUid = activeViewport?.StudyInstanceUID;
      if (currentUid && currentUid !== studyUid) {
        setStudyUid(currentUid);
      }
    };

    const subActive = viewportGridService.subscribe(
      viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
      resolveActiveStudy
    );
    const subGrid = viewportGridService.subscribe(
      viewportGridService.EVENTS.GRID_STATE_CHANGED,
      resolveActiveStudy
    );

    // Read the current active study once on mount (covers initial load).
    resolveActiveStudy();

    return () => { subActive.unsubscribe(); subGrid.unsubscribe(); };
  }, [servicesManager, studyUid]);

  // When the active study changes: auto-fill template (based on patient ref no
  // + test) on open, and prefetch the GCP recording config keyed by ref id so
  // recording can start instantly on the mic button.
  useEffect(() => {
    console.log(`[ScribeState] ReportingPanel: studyUid changed to "${studyUid || ''}"`);
    // Immediately clear all previous study state to avoid leaking between patients
    setErpRefId('');
    setResolvedVisitId('');
    setDepartmentId('');
    setTestId('');
    setDraftContent('');
    setPrefillContent(null);
    setSelectedTemplateId('');
    setLiveTranscript('');
    setAiNotes('');
    transcriptRef.current = '';
    aiNotesRef.current = '';
    setViewMode('report');

    if (!studyUid) {
      return;
    }

    let cancelled = false;

    const loadStudyContent = async () => {
      try {
        const apiService = new ApiService();

        // Auto-fill: resolve study -> ref no + test/department -> matching template
        let erpRef = '';
        try {
          const tpl = await apiService.getAutoFillTemplate(studyUid);
          console.log(`[ScribeState] AutoFillTemplate lookup for ${studyUid}:`, tpl);
          if (tpl) {
            erpRef = tpl.erpRefId || '';
            if (!cancelled && erpRef) setErpRefId(erpRef);
            if (!cancelled) {
              if (tpl.departmentId) setDepartmentId(String(tpl.departmentId));
              if (tpl.testId) setTestId(String(tpl.testId));
            }
            // Capture visitId from the auto-fill response as a fallback in
            // case get-recording-config does not include one.
            const tplVisitRaw = tpl?.visitId || tpl?.visit_id || tpl?.visitID;
            const tplVisitId = tplVisitRaw != null && String(tplVisitRaw).trim() !== '' ? String(tplVisitRaw) : '';
            if (!cancelled && tplVisitId) setResolvedVisitId(tplVisitId);
            if (tpl.presignedUrl) {
              const fileRes = await fetch(tpl.presignedUrl);
              const text = await fileRes.text();
              if (text && !cancelled) {
                setDraftContent(''); // ensure editor mounts
                setPrefillContent(text);
                return;
              }
            }
          }
        } catch (err) {
          console.warn('[ScribeState] Auto-fill template lookup failed', err);
        }

        // Prefetch GCP recording config keyed by the patient's ref id (receipt
        // no); backend resolves the latest visit from it for the upload path.
        // Recording itself starts on the mic button (browser mic policy).
        if (erpRef) {
          try {
            await apiService.getRecordingConfig(erpRef);
          } catch (err) {
            console.warn('Recording config prefetch failed', err);
          }
        }

        // Fallback: load any saved draft report content.
        try {
          const response = await apiService.fetchDraftReport(studyUid);
          if (response && response.presignedUrl) {
            const fileRes = await fetch(response.presignedUrl);
            const lexicalJson = await fileRes.json();
            if (!cancelled) setDraftContent(JSON.stringify(lexicalJson));
          } else if (response && response.text) {
            if (!cancelled) setDraftContent(response.text);
          } else if (response && response.report) {
            if (!cancelled) setDraftContent(response.report);
          } else if (!cancelled) {
            setDraftContent('');
          }
          if (response && response.transcript && !cancelled) {
            setLiveTranscript(response.transcript);
            transcriptRef.current = response.transcript;
          }
          if (response && response.aiNotes && !cancelled) {
            setAiNotes(response.aiNotes);
            aiNotesRef.current = response.aiNotes;
          }
        } catch (apiError) {
          console.warn('API fetch failed, falling back to default text', apiError);
          if (!cancelled) setDraftContent('');
        }
      } catch (error) {
        console.error('Failed to load report', error);
        if (!cancelled) setDraftContent('');
      }
    };

    loadStudyContent();
    return () => { cancelled = true; };
  }, [studyUid]);

  // Load the current patient's past test reports (Patient History side panel).
  useEffect(() => {
    if (!studyUid) {
      setPatientHistory([]);
      return;
    }

    let cancelled = false;
    const loadHistory = async () => {
      try {
        const apiService = new ApiService();
        const res = await apiService.getPatientHistory(studyUid);
        const list = res?.data || (Array.isArray(res) ? res : []);
        if (!cancelled) setPatientHistory(Array.isArray(list) ? list : []);
      } catch (err) {
        console.warn('Patient history load failed', err);
        if (!cancelled) setPatientHistory([]);
      }
    };

    loadHistory();
    return () => { cancelled = true; };
  }, [studyUid]);

  const initialConfig = {
    namespace: 'ActecalReportingEditor',
    theme,
    nodes: [HeadingNode, QuoteNode, ListNode, ListItemNode, TableNode, TableCellNode, TableRowNode],
    onError,
  };

  const handleEditorChange = (editorState) => {
    if (studyUid) {
      editorStateCache.set(studyUid, editorState);
    }
  };

  useEffect(() => {
    const handleMobileToggle = () => setIsExpanded(prev => !prev);
    window.addEventListener('toggle-mobile-report', handleMobileToggle);
    return () => window.removeEventListener('toggle-mobile-report', handleMobileToggle);
  }, []);

  return (
    <div className="flex flex-col h-full bg-primary-dark p-2 text-white relative">
      <div className="flex justify-between items-center mb-2">
        <div className="flex items-center gap-2">
          <h3 className="text-lg font-bold">Create Report</h3>
          <select
            value={viewMode}
            onChange={(e) => setViewMode(e.target.value as any)}
            className="text-xs bg-secondary-main border border-secondary-light rounded px-2 py-1 text-white font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-sm hover:bg-secondary-light transition-colors"
            title="Switch between Report, AI Notes, and Live Transcript"
          >
            <option value="report">📄 Report</option>
            <option value="notes">📝 Notes {aiNotes ? '•' : ''}</option>
            <option value="transcript">🎙️ Transcript {liveTranscript ? '•' : ''}</option>
          </select>
        </div>
        <div className="flex items-center gap-1">
          <select
            value={selectedTemplateId}
            onChange={(e) => handleTemplateSelect(e.target.value)}
            className="text-xs bg-secondary-main border border-secondary-light rounded px-1 py-1 text-white focus:outline-none focus:ring-1 focus:ring-blue-500 max-w-[130px]"
            title="Select a template to prefill the report"
          >
            <option value="">Templates</option>
            {templates.map((t: any) => (
              <option key={t.id} value={t.id}>
                {t.department || t.test || `Template ${t.id}`}
              </option>
            ))}
          </select>
          <button
            onClick={() => setIsExpanded(!isExpanded)}
            className="hidden xl:flex text-sm bg-secondary-main hover:bg-primary-main px-2 py-1 rounded transition-colors border border-secondary-light items-center gap-1"
            title={isExpanded ? "Collapse" : "Pop out Editor"}
          >
            {isExpanded ? '🗗 Collapse' : '⛶ Expand'}
          </button>
          <button
            onClick={() => setShowHistory(!showHistory)}
            className="hidden xl:flex text-sm bg-secondary-main hover:bg-primary-main px-2 py-1 rounded transition-colors border border-secondary-light items-center gap-1"
            title={showHistory ? "Hide Patient History" : "Show Patient History"}
          >
            {showHistory ? '🗕 Hide History' : '📋 Patient History'}
          </button>
        </div>
      </div>

      <div className="flex flex-1 min-h-0 gap-2">
        <div className={`flex-1 min-w-0 flex flex-col`}>
      {draftContent !== null ? (
        <div className={`flex flex-col transition-all duration-300 ${
          isExpanded
            ? 'fixed inset-10 z-[9999] bg-white shadow-[0_20px_50px_rgba(0,0,0,0.5)] rounded-xl overflow-hidden ring-1 ring-black/5'
            : 'flex-1 w-full bg-secondary-dark rounded border border-secondary-light overflow-hidden'
        }`}>
          {isExpanded && (
            <div className="flex justify-between items-center px-6 py-4 bg-gray-50 border-b border-gray-200 shrink-0">
              <div className="flex items-center gap-3">
                <h2 className="text-xl font-semibold text-gray-800 tracking-tight">Create Report</h2>
                <select
                  value={viewMode}
                  onChange={(e) => setViewMode(e.target.value as any)}
                  className="text-xs bg-white border border-gray-300 rounded px-2.5 py-1 text-gray-700 font-medium focus:outline-none focus:ring-1 focus:ring-blue-500 cursor-pointer shadow-sm"
                  title="Switch between Report, AI Notes, and Live Transcript"
                >
                  <option value="report">📄 Report</option>
                  <option value="notes">📝 Notes {aiNotes ? '•' : ''}</option>
                  <option value="transcript">🎙️ Transcript {liveTranscript ? '•' : ''}</option>
                </select>
              </div>
              <button
                onClick={() => setIsExpanded(false)}
                className="text-gray-500 hover:text-gray-800 hover:bg-gray-200 p-2 rounded-full transition-colors flex items-center justify-center"
                title="Close"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
          )}

          {/* 1. REPORT VIEW (Lexical) - Kept mounted, hidden via CSS if notes or transcript is active */}
          <div className={`flex-1 flex flex-col h-full min-h-0 ${viewMode === 'report' ? '' : 'hidden'}`}>
            <LexicalComposer initialConfig={initialConfig}>
              <div
                ref={editorContainerRef}
                className="h-full w-full relative flex flex-col flex-1"
                onKeyDown={(e) => e.stopPropagation()}
                onKeyUp={(e) => e.stopPropagation()}
                onKeyPress={(e) => e.stopPropagation()}
              >
                <ToolbarPlugin
                  isExpanded={isExpanded}
                  studyUid={studyUid}
                  erpRefId={erpRefId}
                  department={departmentId}
                  testType={testId}
                  resolvedVisitId={resolvedVisitId}
                  onTranscriptChange={handleTranscriptChange}
                  onNotesChange={handleNotesChange}
                  onRecordingChange={handleRecordingChange}
                />
                <div className="flex-1 relative overflow-y-auto bg-white text-black">
                  <RichTextPlugin
                    contentEditable={<ContentEditable className={`h-full w-full outline-none resize-none p-4 ${isExpanded ? 'text-lg leading-relaxed max-w-4xl mx-auto' : 'text-sm'}`} />}
                    placeholder={<div className="absolute top-4 left-4 text-gray-400 pointer-events-none">Enter report...</div>}
                    ErrorBoundary={LexicalErrorBoundary}
                  />
                </div>
                <ListPlugin />
                <TablePlugin />
                <HistoryPlugin />
                <OnChangePlugin onChange={handleEditorChange} />
                <InitialStatePlugin content={draftContent} studyUid={studyUid} prefillContent={prefillContent} />
                <MeasurementInjectionPlugin />
                <TextInjectionPlugin />
                <SubmitReportPlugin studyUid={studyUid} transcriptRef={transcriptRef} aiNotesRef={aiNotesRef} />
              </div>
            </LexicalComposer>
          </div>

          {/* 2. AI CLINICAL NOTES VIEW */}
          {viewMode === 'notes' && (
            <div className={`flex-1 flex flex-col min-h-0 ${isExpanded ? 'p-6 bg-gray-50 text-gray-900' : 'p-3 bg-secondary-dark text-white'} overflow-hidden gap-3`}>
              <div className="flex justify-between items-center pb-2 border-b border-gray-400/20 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm">📝 AI Clinical Notes</span>
                  {aiNotes && (
                    <span className="text-[10px] bg-blue-500/20 text-blue-400 border border-blue-500/30 px-1.5 py-0.5 rounded font-mono">
                      Live AI Synced
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      if (!aiNotes) return;
                      window.dispatchEvent(new CustomEvent('actecal:insertTextToReport', { detail: { text: `\n--- AI Clinical Notes ---\n${aiNotes}\n` } }));
                      setViewMode('report');
                    }}
                    disabled={!aiNotes}
                    className="text-xs px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded shadow-sm disabled:opacity-40 transition-colors"
                    title="Insert these notes into the main report editor"
                  >
                    ➕ Insert to Report
                  </button>
                  <button
                    onClick={() => {
                      if (!aiNotes) return;
                      navigator.clipboard.writeText(aiNotes);
                    }}
                    disabled={!aiNotes}
                    className="text-xs px-2 py-1 bg-secondary-main hover:bg-primary-main rounded border border-secondary-light disabled:opacity-40 transition-colors text-white"
                    title="Copy notes to clipboard"
                  >
                    📋 Copy
                  </button>
                </div>
              </div>
              <div className={`flex-1 overflow-y-auto rounded p-4 font-mono text-sm leading-relaxed whitespace-pre-wrap ${
                isExpanded ? 'bg-white border border-gray-200 text-gray-800' : 'bg-primary-dark/60 border border-secondary-light/40 text-gray-200'
              }`}>
                {aiNotes ? (
                  aiNotes
                ) : (
                  <div className="text-gray-400 italic text-center py-12 font-sans">
                    No AI clinical notes generated yet.<br />
                    Notes will summarize automatically from speech as you record doctor-patient audio.
                  </div>
                )}
              </div>
            </div>
          )}

          {/* 3. LIVE TRANSCRIPT VIEW */}
          {viewMode === 'transcript' && (
            <div className={`flex-1 flex flex-col min-h-0 ${isExpanded ? 'p-6 bg-gray-50 text-gray-900' : 'p-3 bg-secondary-dark text-white'} overflow-hidden gap-3`}>
              <div className="flex justify-between items-center pb-2 border-b border-gray-400/20 shrink-0">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-sm">🎙️ Speech-to-Text Transcript</span>
                  {isScribeRecording && (
                    <span className="flex items-center gap-1.5 text-[10px] bg-red-500/20 text-red-400 border border-red-500/30 px-2 py-0.5 rounded animate-pulse font-mono font-bold">
                      <span className="w-2 h-2 rounded-full bg-red-500"></span> LISTENING
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      if (!liveTranscript) return;
                      window.dispatchEvent(new CustomEvent('actecal:insertTextToReport', { detail: { text: `\n--- Speech Transcript ---\n${liveTranscript}\n` } }));
                      setViewMode('report');
                    }}
                    disabled={!liveTranscript}
                    className="text-xs px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded shadow-sm disabled:opacity-40 transition-colors"
                    title="Insert transcript into the main report editor"
                  >
                    ➕ Insert to Report
                  </button>
                  <button
                    onClick={() => {
                      if (!liveTranscript) return;
                      navigator.clipboard.writeText(liveTranscript);
                    }}
                    disabled={!liveTranscript}
                    className="text-xs px-2 py-1 bg-secondary-main hover:bg-primary-main rounded border border-secondary-light disabled:opacity-40 transition-colors text-white"
                    title="Copy transcript to clipboard"
                  >
                    📋 Copy
                  </button>
                </div>
              </div>
              <div className={`flex-1 overflow-y-auto rounded p-4 font-sans text-sm leading-relaxed whitespace-pre-wrap ${
                isExpanded ? 'bg-white border border-gray-200 text-gray-800' : 'bg-primary-dark/60 border border-secondary-light/40 text-gray-200'
              }`}>
                {liveTranscript ? (
                  liveTranscript
                ) : (
                  <div className="text-gray-400 italic text-center py-12">
                    Speech transcript will stream here in real-time as you speak into the microphone.
                  </div>
                )}
              </div>
              {liveTranscript && (
                <div className="text-[11px] text-gray-400 flex justify-between px-1 shrink-0">
                  <span>Characters: {liveTranscript.length}</span>
                  <span>Words: {liveTranscript.trim().split(/\s+/).filter(Boolean).length}</span>
                </div>
              )}
            </div>
          )}
          {isExpanded ? (
            <div className="px-6 py-4 bg-gray-50 border-t border-gray-200 flex justify-end shrink-0">
               <button
                 onClick={() => window.dispatchEvent(new Event('trigger-submit-report'))}
                 className="bg-[#5b65d6] hover:bg-[#4a54c4] text-white font-medium py-2 px-8 rounded-md shadow-sm transition-all focus:ring-2 focus:ring-offset-2 focus:ring-[#5b65d6] flex items-center gap-2 text-sm"
               >
                 ✓ Submit Report
               </button>
            </div>
          ) : (
            <div className="p-2 bg-secondary-main border-t border-secondary-light flex justify-center shrink-0">
               <button
                 onClick={() => window.dispatchEvent(new Event('trigger-submit-report'))}
                 className="bg-[#5b65d6] hover:bg-[#4a54c4] w-full text-white font-bold py-1.5 px-4 rounded shadow flex justify-center items-center gap-2 text-sm"
               >
                 ✓ Submit Report
               </button>
            </div>
          )}
        </div>
      ) : (
        <div className="flex-1 w-full bg-secondary-dark text-white p-2 border border-secondary-light rounded flex items-center justify-center">
          Loading...
        </div>
      )}
        </div>
        {showHistory && (
          <div className="w-72 shrink-0 bg-secondary-dark text-white rounded border border-secondary-light overflow-y-auto flex flex-col max-h-full">
            <div className="flex justify-between items-center px-3 py-2 border-b border-secondary-light shrink-0">
              <h4 className="text-sm font-bold">Patient History</h4>
              <button
                onClick={() => setShowHistory(false)}
                className="text-gray-400 hover:text-white text-sm px-1"
                title="Close history"
              >
                ✕
              </button>
            </div>
            <div className="p-2">
              {patientHistory.length === 0 ? (
                <div className="text-xs text-gray-400 p-2">No past reports found for this patient.</div>
              ) : (
                <ul className="space-y-2">
                  {patientHistory.map((item: any) => (
                    <li key={item.reportId || item.erpRefId || item.createdDate} className="bg-secondary-main rounded p-2 border border-secondary-light">
                      <div className="text-sm font-semibold">{item.testName || item.departmentName || item.patientName || 'Report'}</div>
                      <div className="text-xs text-gray-400">{item.testName && item.departmentName && item.departmentName !== item.testName ? `Dept: ${item.departmentName}` : ''}</div>
                      <div className="text-xs text-gray-400 mt-1">{(item.reportType || 'report').toUpperCase()} • {item.createdDate || ''}</div>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Backdrop overlay when expanded */}
      {isExpanded && (
        <div
          className="fixed inset-0 z-[9998] bg-black/80 backdrop-blur-sm"
          onClick={() => setIsExpanded(false)}
        />
      )}
    </div>
  );
}

ReportingPanel.propTypes = {
  servicesManager: PropTypes.shape({
    services: PropTypes.shape({
      viewportGridService: PropTypes.shape({
        getState: PropTypes.func.isRequired,
      }).isRequired,
    }).isRequired,
  }),
  extensionManager: PropTypes.object,
};

export default ReportingPanel;
