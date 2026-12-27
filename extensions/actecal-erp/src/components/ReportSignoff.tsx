import React, { useCallback, useEffect, useState } from 'react';
import ApiService from '../services/ApiService';

type Version = {
  id: number;
  version: number;
  status: 'DRAFT' | 'PRELIMINARY' | 'FINAL' | 'ADDENDUM';
  addendum_reason?: string | null;
  signed_by_name?: string | null;
  signed_at?: string | null;
  author_name?: string | null;
  created_at?: string | null;
};

const LABEL: Record<string, string> = {
  DRAFT: 'Draft',
  PRELIMINARY: 'Preliminary',
  FINAL: 'Final',
  ADDENDUM: 'Addendum',
};

// Report states of the open study: draft, preliminary, final (locked) and addendum.
// The buttons ask the report editor (ReportingPanel) to save with that state.
const ReportSignoff = ({ studyInstanceUid }: { studyInstanceUid: string }) => {
  const [versions, setVersions] = useState<Version[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await new ApiService().getReportVersions(studyInstanceUid);
      setVersions(Array.isArray(res?.data) ? res.data : []);
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load the report versions');
    }
  }, [studyInstanceUid]);

  useEffect(() => {
    load();
    window.addEventListener('report-submitted', load);
    return () => window.removeEventListener('report-submitted', load);
  }, [load]);

  const latest = versions[versions.length - 1];
  const locked = latest && (latest.status === 'FINAL' || latest.status === 'ADDENDUM');
  const send = (reportType: string, addendumReason?: string) =>
    window.dispatchEvent(new CustomEvent('trigger-submit-report', { detail: { reportType, addendumReason } }));
  const addAddendum = () => {
    const reason = window.prompt('Reason for the addendum (required):');
    if (reason && reason.trim()) send('addendum', reason.trim());
  };
  const btn = 'rounded px-2 py-1 text-xs font-semibold disabled:opacity-40 ';

  return (
    <div className="mb-4 flex flex-col gap-2 rounded bg-secondary-dark p-3 text-sm">
      <div className="flex items-center justify-between">
        <span className="font-bold text-primary-light">Report status</span>
        <span className="text-xs text-gray-400">{latest ? LABEL[latest.status] : 'Not started'}</span>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={btn + 'bg-primary-main text-white'} disabled={!!locked} onClick={() => send('draft')}>
          Save draft
        </button>
        <button className={btn + 'bg-primary-main text-white'} disabled={!!locked} onClick={() => send('preliminary')}>
          Save preliminary
        </button>
        <button className={btn + 'bg-green-600 text-white'} disabled={!!locked} onClick={() => send('final')}>
          Sign final
        </button>
        <button className={btn + 'bg-gray-600 text-white'} disabled={!locked} onClick={addAddendum}>
          Add addendum
        </button>
      </div>
      {locked && <p className="text-xs text-gray-400">The report is final and locked. Changes go in an addendum.</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
      {versions.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs text-gray-300">
          {versions.map(v => (
            <li key={v.id}>
              <b>v{v.version}</b> {LABEL[v.status] || v.status}
              {v.signed_at ? ` • signed by ${v.signed_by_name || 'a doctor'} on ${v.signed_at}` : ''}
              {v.addendum_reason ? ` • ${v.addendum_reason}` : ''}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
};

export default ReportSignoff;
