import React, { useState } from 'react';
import useEscapeToClose from '../hooks/useEscapeToClose';
import { Check, X, FileText, Eye } from 'lucide-react';
import DocumentViewerModal from './DocumentViewerModal';
import { useAuth } from '../context/AuthContext';

export default function VerificationDrawer({ isOpen, onClose, pendingStudents, onEvaluate, loading }) {
  const { hasPermission } = useAuth();
  const canView = hasPermission('students.view');
  const canVerify = hasPermission('students.verify');
  const canViewDocuments = hasPermission('documents.view');
  useEscapeToClose(onClose, isOpen && canView);
  const [inspectingCandidate, setInspectingCandidate] = useState(null);

  if (!isOpen || !canView) return null;
  const candidates = (pendingStudents || []).filter(student => student.role === 'student' && student.status === 'pending');

  return (
    <div className="motion-overlay fixed inset-0 z-50 overflow-hidden">
      <div
        className="absolute inset-0 bg-neutral-900/50 backdrop-blur-xs transition-opacity"
        onClick={onClose}
      />

      <div className="fixed inset-y-0 right-0 max-w-full flex pl-10">
        <div className="w-screen max-w-lg bg-white dark:bg-neutral-900 border-l border-[#D5D1C7] dark:border-neutral-800 p-6 shadow-2xl overflow-y-auto text-[#1C1B18] dark:text-neutral-100">
          
          <div className="flex items-center justify-between pb-4 border-b border-[#E2DFD8] dark:border-neutral-800 mb-5">
            <div>
              <h3 className="text-xl font-serif-title font-semibold text-[#1C1B18] dark:text-neutral-100">
                Candidate Verification Desk
              </h3>
              <p className="text-xs font-mono-meta text-[#737067] dark:text-neutral-400 mt-0.5">
                Administrative evaluation of registered student credentials
              </p>
            </div>
            <button
              onClick={onClose}
              className="text-[#737067] dark:text-neutral-400 hover:text-[#1C1B18] dark:hover:text-white font-mono-meta text-xs cursor-pointer"
            >
              [✕ CLOSE]
            </button>
          </div>

          {/* List of Applications */}
          {candidates.length === 0 ? (
            <div className="py-12 text-center text-xs font-mono-meta text-[#737067] dark:text-neutral-400 space-y-2">
              <div className="text-2xl text-emerald-600 dark:text-emerald-400">✓</div>
              <p>No student applications currently pending review.</p>
              <p className="text-[11px] text-[#99958C] dark:text-neutral-500">All registered researchers have been evaluated.</p>
            </div>
          ) : (
            <div className="space-y-4">
              {candidates.map((candidate) => (
                <div
                  key={candidate._id}
                  className="border border-[#E2DFD8] dark:border-neutral-800 p-4 rounded-sm space-y-3 bg-[#FAF9F5] dark:bg-neutral-800/60"
                >
                  <div className="flex items-start justify-between">
                    <div>
                      <h4 className="text-sm font-bold text-[#1C1B18] dark:text-neutral-100">{candidate.name}</h4>
                      <p className="text-xs font-mono-meta text-[#737067] dark:text-neutral-400">{candidate.email}</p>
                    </div>
                    <span className="px-2 py-0.5 border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 text-[11px] font-mono-meta font-bold">
                      AWAITING REVIEW
                    </span>
                  </div>

                  <div className="text-xs font-mono-meta space-y-1.5 text-[#524F47] dark:text-neutral-300 bg-white dark:bg-neutral-900 p-3 border border-[#E5E2DA] dark:border-neutral-700">
                    <div>
                      <span className="text-[#8C887E] dark:text-neutral-400">INSTITUTION:</span>{' '}
                      <strong className="text-[#1C1B18] dark:text-neutral-100">{candidate.university || 'University Student'}</strong>
                    </div>
                    <div>
                      <span className="text-[#8C887E] dark:text-neutral-400">STUDENT ID:</span>{' '}
                      <code className="bg-[#FAF9F5] dark:bg-neutral-800 px-1 py-0.5 rounded text-[#1C1B18] dark:text-neutral-100">
                        {candidate.studentId || 'N/A'}
                      </code>
                    </div>
                    <div>
                      <span className="text-[#8C887E] dark:text-neutral-400">DEGREE:</span> {candidate.degreeProgram}
                    </div>
                    <div>
                      <span className="text-[#8C887E] dark:text-neutral-400">DOMAIN:</span> {candidate.researchDomain}
                    </div>
                    {candidate.thesisGoal && (
                      <div>
                        <span className="text-[#8C887E] dark:text-neutral-400">TOPIC:</span>{' '}
                        <em className="text-[#1C1B18] dark:text-neutral-100">{candidate.thesisGoal}</em>
                      </div>
                    )}
                    {canViewDocuments && (candidate.hasVerificationDocument || candidate.idCardProof) && (
                      <div className="pt-2 border-t border-[#E5E2DA] dark:border-neutral-700 space-y-1">
                        <div className="flex items-center gap-1.5 text-[#1C1B18] dark:text-neutral-200">
                          <FileText className="w-3.5 h-3.5 text-[#737067] dark:text-neutral-400" />
                          <span className="font-bold">STUDENT ID PROOF:</span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setInspectingCandidate(candidate)}
                          className="inline-flex items-center gap-1.5 text-[11px] font-bold text-blue-700 dark:text-blue-400 hover:text-blue-900 dark:hover:text-blue-300 bg-[#FAF9F5] dark:bg-neutral-800 hover:bg-blue-50 dark:hover:bg-neutral-700 border border-[#D5D1C7] dark:border-neutral-700 px-2.5 py-1 rounded-sm cursor-pointer transition"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Inspect Verification Document (Protected) &rarr;</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {canVerify && <div className="flex items-center gap-2 pt-1 font-mono-meta text-xs">
                    <button
                      onClick={() => onEvaluate(candidate._id, 'approve')}
                      disabled={loading}
                      className="flex-1 bg-[#1C1B18] hover:bg-[#2E2C28] dark:bg-amber-500 dark:hover:bg-amber-400 text-white dark:text-neutral-950 py-2 rounded-sm font-semibold transition flex items-center justify-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <Check className="w-3.5 h-3.5" />
                      <span>Grant Full Access</span>
                    </button>
                    <button
                      onClick={() => onEvaluate(candidate._id, 'reject')}
                      disabled={loading}
                      className="px-3 bg-white dark:bg-neutral-800 border border-[#D5D1C7] dark:border-neutral-700 hover:bg-red-50 dark:hover:bg-red-950/40 text-red-700 dark:text-red-400 py-2 rounded-sm transition flex items-center gap-1 cursor-pointer disabled:opacity-50"
                    >
                      <X className="w-3.5 h-3.5" />
                      <span>Decline</span>
                    </button>
                  </div>}
                </div>
              ))}
            </div>
          )}

        </div>
      </div>

      {/* Protected Document Viewer Modal */}
      {canViewDocuments && inspectingCandidate && (
        <DocumentViewerModal
          isOpen={!!inspectingCandidate}
          onClose={() => setInspectingCandidate(null)}
          studentId={inspectingCandidate._id}
          studentName={inspectingCandidate.name}
        />
      )}
    </div>
  );
}
