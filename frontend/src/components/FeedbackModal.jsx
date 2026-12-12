import { useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { ArrowLeft, LockKeyhole, MessageSquare, Plus, Send, X } from 'lucide-react';
import { useSocket } from '../context/SocketContext';
import { timeAgo } from '../utils/timeAgo';
import SupportTranscript from './SupportTranscript';

const CATEGORIES = {
  question: 'Question', bug: 'Something is not working', idea: 'Idea or suggestion',
  complaint: 'Complaint', other: 'Other',
};
const STATES = { new: 'Awaiting team', in_progress: 'In review', answered: 'Answered', closed: 'Closed' };
const MAX_MESSAGE_LENGTH = 2000;
const MAX_REPLIES = 24;

export default function FeedbackModal({ isOpen, ...props }) {
  return isOpen ? <SupportInbox {...props} /> : null;
}

function SupportInbox({ onClose, pageContext = '', initialThreadId, appeal = false }) {
  const dialog = useRef(null);
  const detailHeading = useRef(null);
  const newMessageButton = useRef(null);
  const { notificationTick } = useSocket();
  const [threads, setThreads] = useState([]);
  const [selection, setSelection] = useState(initialThreadId || '');
  const [category, setCategory] = useState(appeal ? 'complaint' : 'question');
  const [drafts, setDrafts] = useState({});
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [sendError, setSendError] = useState('');
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState('');
  const selected = threads.find(item => item._id === selection);
  const draft = drafts[selection] || '';
  const seen = useRef(new Set());

  useEffect(() => {
    const element = dialog.current;
    element.showModal();
    return () => element.close();
  }, []);
  useEffect(() => {
    if (selection) detailHeading.current?.focus();
  }, [selection, Boolean(selected)]);
  const load = useCallback(async (signal) => {
    setLoadError(false);
    try {
      const { data } = await axios.get('/api/feedback/mine', { signal });
      if (!signal?.aborted) setThreads(Array.isArray(data?.feedback) ? data.feedback : []);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [notificationTick, load]);

  useEffect(() => {
    if (!selected?.adminReply || selected.userSeenReply) return;
    const key = selected._id + ':' + selected.repliedAt;
    if (seen.current.has(key)) return;
    seen.current.add(key);
    axios.put('/api/feedback/' + selected._id + '/seen', { repliedAt: selected.repliedAt })
      .then(() => setThreads(current => current.map(item => item._id === selected._id && item.repliedAt === selected.repliedAt
        ? { ...item, userSeenReply: true }
        : item)))
      .catch(() => seen.current.delete(key));
  }, [selected]);

  const choose = (next) => {
    setSelection(next);
    setNotice('');
    setSendError('');
  };

  const send = async (event) => {
    event.preventDefault();
    if (sending || draft.trim().length < 5) return;
    setSending(true);
    setSendError('');
    try {
      const { data } = selected
        ? await axios.post('/api/feedback/' + selected._id + '/replies', { message: draft.trim() })
        : await axios.post('/api/feedback', { message: draft.trim(), category, pageContext });
      setThreads(current => [data.feedback, ...current.filter(thread => thread._id !== data.feedback._id)]);
      setDrafts(current => ({ ...current, [selection]: '' }));
      setSelection(data.feedback._id);
      setNotice('Message sent.');
    } catch (error) {
      setSendError(error.response?.data?.message || 'Your message could not be sent. Try again.');
    } finally {
      setSending(false);
    }
  };
  const composing = selection === 'compose';
  const canReply = selected && selected.status !== 'closed' && (selected.replies?.length || 0) < MAX_REPLIES;
  const detail = Boolean(selection);

  return (
    <dialog ref={dialog} className="support-dialog" aria-labelledby="support-title"
      onCancel={event => { event.preventDefault(); onClose(); }}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
      <div className="support-shell">
        <header className="support-header">
          <span className="support-icon"><MessageSquare size={20} aria-hidden="true" /></span>
          <div><h2 id="support-title">Support Inbox</h2><p><LockKeyhole size={13} aria-hidden="true" /> Private with the archive team</p></div>
          <button className="support-close" type="button" aria-label="Close support inbox" onClick={onClose}><X size={20} /></button>
        </header>
        <div className="support-layout" data-detail={detail}>
          <aside className="support-threads" aria-label="Your conversations">
            <button ref={newMessageButton} className="support-primary w-full" type="button" onClick={() => choose('compose')} disabled={sending}><Plus size={16} /> New message</button>
            <ul>
              {threads.map(item => <li key={item._id}>
                <button type="button" aria-pressed={selection === item._id} disabled={sending} onClick={() => choose(item._id)}>
                  <strong>{CATEGORIES[item.category] || 'Other'}</strong>
                  <small className="truncate">{item.message}</small>
                  <span>{item.adminReply && !item.userSeenReply && !seen.current.has(item._id + ':' + item.repliedAt) ? 'New reply · ' : ''}{STATES[item.status]}</span>
                  <small>{timeAgo(item.updatedAt || item.createdAt)}</small>
                </button>
              </li>)}
            </ul>
            {loading && <p role="status">Loading conversations…</p>}
            {loadError && <p role="alert">Could not load messages. <button className="underline" onClick={() => load()}>Try again</button></p>}
            {!loading && !loadError && !threads.length && <p>Your conversations will appear here.</p>}
          </aside>
          <section className="support-detail" aria-label="Message details">
            {detail && <button className="support-back" type="button" disabled={sending} onClick={() => {
              choose('');
              requestAnimationFrame(() => newMessageButton.current?.focus());
            }}><ArrowLeft size={16} /> Conversations</button>}
            {selected ? <>
              <div className="support-thread-title"><h3 ref={detailHeading} tabIndex={-1}>{CATEGORIES[selected.category] || 'Other'}</h3><span>{STATES[selected.status]}</span></div>
              <SupportTranscript item={selected} />
              {!canReply && <p className="support-hint">{selected.status === 'closed' ? 'This conversation is closed.' : 'This conversation has reached its reply limit.'} <button type="button" className="underline" onClick={() => choose('compose')}>Start a new message</button></p>}
            </> : composing ? <h3 ref={detailHeading} tabIndex={-1}>{appeal ? 'Request a suspension review' : 'How can we help?'}</h3> :
              <div className="support-empty"><MessageSquare size={30} aria-hidden="true" /><h3>Talk to the archive team</h3><p>Ask a question or open an earlier conversation to see your replies.</p>
                <button type="button" className="support-primary" onClick={() => choose('compose')}><Plus size={16} /> New message</button></div>}
            {detail && !selected && !composing && <p role="status">{loading ? 'Loading conversation…' : 'This conversation is unavailable. Choose another conversation.'}</p>}
            {(composing || canReply) && <form className="support-form" onSubmit={send}>
              {composing && !appeal && <label>Topic <select value={category} onChange={event => setCategory(event.target.value)}>
                {Object.entries(CATEGORIES).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>}
              <label>{composing ? 'Your message' : 'Your reply'}<textarea rows={3} maxLength={MAX_MESSAGE_LENGTH} value={draft} onChange={event => setDrafts(current => ({ ...current, [selection]: event.target.value }))} /></label>
              {sendError && <p role="alert" className="support-error">{sendError} <button type="button" className="underline" onClick={() => load()}>Refresh inbox</button></p>}
              <button className="support-primary" disabled={sending || draft.trim().length < 5}><Send size={15} />{sending ? 'Sending…' : composing ? 'Send message' : 'Send reply'}</button>
            </form>}
            {notice && <p role="status" className="support-hint">{notice}</p>}
          </section>
        </div>
      </div>
    </dialog>
  );
}
