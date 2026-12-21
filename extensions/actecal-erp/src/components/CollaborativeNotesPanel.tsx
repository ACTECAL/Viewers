import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useSystem } from '@ohif/core';
import ApiService from '../services/ApiService';

// Study chat for everyone who has the study open: signed-in doctors and share-link guests.
// Messages are stored by erp-api (GET/POST /dicom/studies/:uid/notes) and arrive live on the study's IoT topic,
// which IoTService turns into ACTECAL_NEW_NOTE events.

const studyFromViewportGrid = viewportGridService => {
  const state = viewportGridService.getState();
  const viewports = state.viewports instanceof Map ? [...state.viewports.values()] : state.viewports || [];
  const active =
    (state.viewports instanceof Map ? state.viewports.get(state.activeViewportId) : null) ||
    viewports[state.activeViewportIndex] ||
    viewports[0];
  return active?.StudyInstanceUID || active?.displaySetOptions?.[0]?.StudyInstanceUID || null;
};

const studyFromUrl = () => {
  try {
    const value = new URLSearchParams(window.location.search).get('StudyInstanceUIDs') || '';
    return value.split(',')[0] || null;
  } catch (err) {
    return null;
  }
};

function CollaborativeNotesPanel() {
  const { servicesManager } = useSystem();
  const [notes, setNotes] = useState([]);
  const [inputText, setInputText] = useState('');
  const [studyUid, setStudyUid] = useState(() => studyFromUrl());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const scrollRef = useRef(null);

  // Add messages once each: the sender gets its own message from the POST and again from the IoT echo.
  const mergeNotes = useCallback(incoming => {
    setNotes(prev => {
      const seen = new Set(prev.map(n => n.id));
      const added = incoming.filter(n => n && !seen.has(n.id));
      return added.length ? [...prev, ...added] : prev;
    });
  }, []);

  useEffect(() => {
    const { viewportGridService } = servicesManager.services;
    const fromGrid = studyFromViewportGrid(viewportGridService);
    if (fromGrid) {
      setStudyUid(fromGrid);
    }
    const subscription = viewportGridService.subscribe(
      viewportGridService.EVENTS.ACTIVE_VIEWPORT_ID_CHANGED,
      () => {
        const current = studyFromViewportGrid(viewportGridService);
        if (current) {
          setStudyUid(current);
        }
      }
    );
    return () => subscription.unsubscribe();
  }, [servicesManager]);

  useEffect(() => {
    if (!studyUid) {
      return undefined;
    }
    let cancelled = false;
    setNotes([]);
    setError('');
    setLoading(true);
    new ApiService()
      .fetchStudyNotes(studyUid)
      .then(rows => {
        if (!cancelled) {
          mergeNotes(Array.isArray(rows) ? rows : []);
        }
      })
      .catch(err => {
        if (!cancelled) {
          setError(err.message || 'Chat could not be loaded');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });
    const handleNewNote = event => {
      const note = event.detail;
      if (note && (!note.studyInstanceUid || note.studyInstanceUid === studyUid)) {
        mergeNotes([note]);
      }
    };
    window.addEventListener('ACTECAL_NEW_NOTE', handleNewNote);
    return () => {
      cancelled = true;
      window.removeEventListener('ACTECAL_NEW_NOTE', handleNewNote);
    };
  }, [studyUid, mergeNotes]);

  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [notes]);

  const submitNote = async () => {
    const text = inputText.trim();
    if (!text || !studyUid || sending) {
      return;
    }
    setSending(true);
    setError('');
    try {
      const saved = await new ApiService().addStudyNote(studyUid, text);
      setInputText('');
      mergeNotes([saved]);
    } catch (err) {
      setError(err.message || 'Message not sent');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col bg-black text-white">
      <div
        className="flex-1 space-y-4 overflow-y-auto p-4"
        ref={scrollRef}
      >
        {!studyUid ? (
          <div className="text-gray-400">Open a study to chat about it.</div>
        ) : loading && notes.length === 0 ? (
          <div className="text-gray-400">Loading chat...</div>
        ) : notes.length === 0 ? (
          <div className="text-sm text-gray-400">
            No messages yet. Messages here reach everyone who has this study open.
          </div>
        ) : (
          notes.map(note => (
            <div
              key={note.id}
              className="bg-secondary-dark rounded-md p-3"
            >
              <div className="mb-1 flex justify-between text-xs text-gray-400">
                <span className="text-primary-light font-bold">
                  {note.authorName || 'Doctor'}
                  {note.isGuest ? ' (guest)' : ''}
                </span>
                <span>{note.createdAt ? new Date(note.createdAt).toLocaleTimeString() : ''}</span>
              </div>
              <p className="whitespace-pre-wrap break-words text-sm">{note.text}</p>
            </div>
          ))
        )}
      </div>
      {error && <div className="px-3 pb-1 text-xs text-red-400">{error}</div>}
      {studyUid && (
        <div className="border-secondary-main border-t p-3">
          <div className="flex gap-2">
            <input
              type="text"
              maxLength={2000}
              className="bg-secondary-main flex-1 rounded-md p-2 text-white outline-none"
              placeholder="Type a message..."
              value={inputText}
              onChange={e => setInputText(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && submitNote()}
            />
            <button
              onClick={submitNote}
              disabled={sending || !inputText.trim()}
              className="rounded-md bg-primary-main px-4 py-2 font-semibold hover:bg-primary-light disabled:opacity-50"
            >
              {sending ? '...' : 'Send'}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default CollaborativeNotesPanel;
