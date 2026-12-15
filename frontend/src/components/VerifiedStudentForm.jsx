import { useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { UserPlus, X } from 'lucide-react';

const IDENTITY_FIELDS = [
  { name: 'name', label: 'Full name', maxLength: 120, autoComplete: 'name' },
  { name: 'email', label: 'Google sign-in email', type: 'email', maxLength: 254, autoComplete: 'off' },
  { name: 'university', label: 'University or institution', maxLength: 200 },
  { name: 'studentId', label: 'Student ID', maxLength: 100 },
  { name: 'degreeProgram', label: 'Degree program', maxLength: 200 },
];
const inputClass = 'w-full rounded-md border border-stone-300 bg-white px-3 py-2 text-sm dark:border-neutral-700 dark:bg-neutral-950';

export default function VerifiedStudentForm({ onClose, onCreated }) {
  const dialog = useRef(null);
  const submitting = useRef(false);
  const [planCode, setPlanCode] = useState('free');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const hasPaidGrant = planCode === 'premium_6m' || planCode === 'pro_max_12m';

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting.current) return;
    const details = Object.fromEntries(new FormData(event.currentTarget));
    submitting.current = true;
    setBusy(true);
    setError('');
    try {
      const { data } = await axios.post('/api/admin/students', details);
      onCreated(data);
    } catch (err) {
      setError(err.response?.data?.message || 'The account could not be created. Check the roster before retrying.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="verified-student-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      className="fixed inset-0 m-auto max-h-[92dvh] w-[calc(100%-2rem)] max-w-lg overflow-y-auto rounded-xl border border-stone-200 bg-[#FAF9F5] p-0 text-[#1C1B18] shadow-2xl backdrop:bg-black/50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100">
      <form onSubmit={handleSubmit}>
        <header className="flex items-start justify-between gap-4 border-b border-stone-200 px-5 py-4 dark:border-neutral-800">
          <div>
            <h2 id="verified-student-title" className="font-serif-title text-2xl">Add verified student</h2>
            <p className="mt-1 text-sm text-stone-600 dark:text-neutral-300">
              Enter the exact Gmail or Google Workspace address the student will use to sign in.
            </p>
          </div>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="cursor-pointer rounded p-1">
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        <div className="space-y-4 px-5 py-4">
          {error && <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-800 dark:bg-red-950 dark:text-red-200">{error}</p>}
          <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
            <legend className="sr-only">Student details and membership</legend>
            {IDENTITY_FIELDS.map(({ name, label, type = 'text', maxLength, autoComplete }) => (
              <label key={name} className={`space-y-1 text-sm ${name === 'email' ? 'sm:col-span-2' : ''}`}>
                <span className="block font-medium">{label}</span>
                <input name={name} type={type} maxLength={maxLength} autoComplete={autoComplete} required className={inputClass} />
              </label>
            ))}
            <label className="space-y-1 text-sm sm:col-span-2">
              <span className="block font-medium">Membership</span>
              <select name="planCode" value={planCode} onChange={event => setPlanCode(event.target.value)} className={inputClass}>
                <option value="free">Standard free</option>
                <option value="trial_v2">7-day research trial</option>
                <option value="premium_6m">Premium research access · 6 months</option>
                <option value="pro_max_12m">Pro Max research access · 12 months</option>
              </select>
            </label>
            {planCode !== 'free' && (
              <p className="text-sm text-stone-600 dark:text-neutral-300 sm:col-span-2">
                Membership starts as soon as the account is created. The student can sign in at any time.
              </p>
            )}
            {hasPaidGrant && (
              <label className="space-y-1 text-sm sm:col-span-2">
                <span className="block font-medium">Membership grant reason</span>
                <textarea name="grantReason" rows={2} required minLength={5} maxLength={500} className={inputClass} />
              </label>
            )}
          </fieldset>
        </div>

        <footer className="flex flex-wrap justify-end gap-2 border-t border-stone-200 px-5 py-4 dark:border-neutral-800">
          <button type="button" onClick={onClose} disabled={busy} className="cursor-pointer rounded-md border border-stone-300 px-3 py-2 text-sm dark:border-neutral-700">Cancel</button>
          <button type="submit" disabled={busy} className="inline-flex cursor-pointer items-center gap-2 rounded-md bg-emerald-800 px-3 py-2 text-sm font-semibold text-white disabled:opacity-60">
            <UserPlus size={16} aria-hidden="true" /> {busy ? 'Creating account…' : 'Create verified account'}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
