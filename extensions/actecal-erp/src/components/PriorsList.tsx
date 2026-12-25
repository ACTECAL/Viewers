import React, { useEffect, useState } from 'react';
import ApiService from '../services/ApiService';

type Prior = {
  study_instance_uid: string;
  modality?: string | null;
  description?: string | null;
  study_date?: string | null;
  accession_number?: string | null;
  report_status?: string | null;
  dicom_store_path?: string | null;
};

// A study opens in a new tab through the same viewer address, with the study ids replaced.
const openStudies = (uids: string[]) => {
  const params = new URLSearchParams(window.location.search);
  params.delete('StudyInstanceUID');
  params.set('StudyInstanceUIDs', uids.join(','));
  window.open(`${window.location.pathname}?${params.toString()}`, '_blank');
};

// Earlier studies of the same patient. "Open" shows the prior alone; "Compare" opens the current and
// the prior together, so the study browser offers both for a second viewport.
const PriorsList = ({ studyInstanceUid }: { studyInstanceUid: string }) => {
  const [priors, setPriors] = useState<Prior[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    new ApiService()
      .getPriors(studyInstanceUid)
      .then(res => {
        if (!cancelled) {
          setPriors(Array.isArray(res?.data) ? res.data : []);
          setError(null);
        }
      })
      .catch((e: any) => {
        if (!cancelled) setError(e?.message || 'Could not load earlier studies');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [studyInstanceUid]);

  return (
    <div className="mb-4 flex flex-col gap-2 text-sm">
      <h4 className="font-bold text-primary-light">Priors</h4>
      {loading && <p className="text-xs text-gray-400">Loading earlier studies...</p>}
      {error && <p className="text-xs text-red-400">{error}</p>}
      {!loading && !error && priors.length === 0 && <p className="text-xs text-gray-400">No earlier studies.</p>}
      {priors.map(p => (
        <div key={p.study_instance_uid} className="flex flex-col rounded bg-secondary-dark p-3">
          <span className="font-bold text-white">
            {p.modality || 'Study'} {p.description ? `• ${p.description}` : ''}
          </span>
          <span className="mt-1 text-xs text-gray-400">
            {(p.study_date || '').slice(0, 10)}
            {p.report_status ? ` • ${p.report_status}` : ''}
          </span>
          <div className="mt-2 flex gap-2">
            <button
              className="rounded bg-primary-main px-2 py-1 text-xs font-semibold text-white"
              onClick={() => openStudies([p.study_instance_uid])}
            >
              Open
            </button>
            <button
              className="rounded bg-gray-600 px-2 py-1 text-xs font-semibold text-white"
              onClick={() => openStudies([studyInstanceUid, p.study_instance_uid])}
            >
              Compare
            </button>
          </div>
        </div>
      ))}
    </div>
  );
};

export default PriorsList;
