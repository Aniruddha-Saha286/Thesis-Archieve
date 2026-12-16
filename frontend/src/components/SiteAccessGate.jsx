import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useSocket } from '../context/SocketContext';
import App from '../App';
import LoginView from './LoginView';
import PendingView from './PendingView';
import SharedCollectionPage from './SharedCollectionPage';
import StudentRegistrationView from './StudentRegistrationView';
import { parseMaintenance } from '../utils/maintenanceStatus';
import { offlineLibrary } from '../utils/offlineLibrary';
import { safeResourceLink } from '../utils/resourceLinks';

const FeedbackModal = lazy(() => import('./FeedbackModal'));
const STATUS_RETRY_MS = 5000;
const STATUS_POLL_MS = 30000;

export default function SiteAccessGate() {
  const { user, token, loading, isAuthenticated, needsRegistration, isApproved, isAdmin, logout, refreshUser, updateUserStatus } = useAuth();
  const { socket } = useSocket();
  const [status, setStatus] = useState(null);
  const [checked, setChecked] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [showSignIn, setShowSignIn] = useState(false);
  const [online, setOnline] = useState(() => navigator.onLine);
  const activeCheck = useRef(null);

  const refresh = useCallback(async () => {
    if (activeCheck.current) return;
    const controller = new AbortController();
    activeCheck.current = controller;
    try {
      const response = await axios.get('/api/system/status', { timeout: 8000, signal: controller.signal });
      if (activeCheck.current !== controller) return;
      const next = parseMaintenance(response.data);
      setStatus(current => next || (current?.enabled ? current : null));
    } catch {
      if (activeCheck.current === controller) setStatus(current => current?.enabled ? current : null);
    } finally {
      if (activeCheck.current === controller) {
        activeCheck.current = null;
        setChecked(true);
      }
    }
  }, []);

  useEffect(() => {
    const cancelCheck = () => {
      activeCheck.current?.abort();
      activeCheck.current = null;
    };
    const onModeChanged = (payload) => {
      const next = parseMaintenance(payload);
      if (!next) return;
      cancelCheck();
      if (!next.enabled) {
        refresh();
        return;
      }
      setStatus(next);
      setChecked(true);
    };
    const interceptor = axios.interceptors.response.use(undefined, error => {
      const data = error.response?.data;
      if (data?.code === 'MAINTENANCE_MODE') onModeChanged({ enabled: true, message: data.message });
      if (data?.code === 'STATUS_UNAVAILABLE') setStatus(current => current?.enabled ? current : null);
      if (data?.code === 'ACCOUNT_SUSPENDED') {
        const token = localStorage.getItem('thesis_vault_token');
        if (token && error.config?.headers?.get?.('Authorization') === `Bearer ${token}`) {
          updateUserStatus('banned', { banReason: data.banReason });
        }
      }
      return Promise.reject(error);
    });
    refresh();
    const onRestore = event => {
      if (event.persisted) {
        setChecked(false);
        refresh();
      }
    };
    const reconnect = () => {
      cancelCheck();
      setChecked(false);
      setOnline(true);
      refresh();
    };
    const disconnect = () => setOnline(false);
    window.addEventListener('online', reconnect);
    window.addEventListener('offline', disconnect);
    window.addEventListener('pageshow', onRestore);
    socket?.on('connect', refresh);
    socket?.on('system:maintenance_changed', onModeChanged);
    return () => {
      cancelCheck();
      axios.interceptors.response.eject(interceptor);
      window.removeEventListener('online', reconnect);
      window.removeEventListener('offline', disconnect);
      window.removeEventListener('pageshow', onRestore);
      socket?.off('connect', refresh);
      socket?.off('system:maintenance_changed', onModeChanged);
    };
  }, [socket, refresh, updateUserStatus]);

  const pollDelay = status ? STATUS_POLL_MS : STATUS_RETRY_MS;
  useEffect(() => {
    if (!online) return;
    const timer = setInterval(refresh, pollDelay);
    return () => clearInterval(timer);
  }, [pollDelay, refresh, online]);

  const recoverSession = Boolean(status && token && !loading && (!user || user.offline));
  useEffect(() => {
    if (recoverSession) refreshUser();
  }, [recoverSession, refreshUser]);

  const handleRetry = () => {
    refresh();
    if (token && (!user || user.offline)) refreshUser();
  };

  if (!loading && !online && !status?.enabled && user?.role === 'student' && user.status === 'approved') {
    const papers = offlineLibrary(localStorage, user.id || user._id)?.papers || [];
    return (
      <main className="welcome-page min-h-dvh p-6">
        <section className="mx-auto max-w-3xl space-y-4">
          <header className="flex flex-wrap items-center justify-between gap-3">
            <h1 className="font-serif-title text-3xl">Offline saved papers</h1>
            <button type="button" className="min-h-11 underline" onClick={logout}>Sign out</button>
          </header>
          <p role="status">Your saved reading list is available on this device. Reconnect for live search and edits.</p>
          {papers.length ? <ul className="space-y-4">{papers.map(paper => {
            const link = safeResourceLink(paper.pdfUrl);
            return <li key={paper.paperId} className="space-y-1 rounded-lg border p-4">
              <h2 className="font-semibold">{paper.title}</h2>
              {paper.authors && <p className="text-sm">{paper.authors}</p>}
              {paper.abstract && <p>{paper.abstract}</p>}
              {paper.notes && <p className="whitespace-pre-wrap">{paper.notes}</p>}
              {link && <a href={link} target="_blank" rel="noreferrer" className="underline">Open source PDF when online</a>}
            </li>;
          })}</ul> : <p>No saved papers are available on this device yet.</p>}
        </section>
      </main>
    );
  }

  if (loading || !checked) {
    return <main className="welcome-page grid place-items-center p-6"><p role="status">Checking site access…</p></main>;
  }
  if (user?.status === 'banned') return <PendingView />;

  if ((!status || status.enabled || user?.offline) && (!isAdmin || user?.offline)) {
    return (
      <main className="welcome-page grid place-items-center p-6">
        <div className="max-w-lg w-full space-y-5">
          <div className="archive-sign-in mx-auto mt-0">
            <AlertTriangle aria-hidden="true" />
            <h1 className="font-serif-title text-4xl">{status?.enabled ? 'Back soon' : 'Reconnecting to the archive'}</h1>
            <p role="status">{status?.enabled ? status.message || 'The Thesis Archive is undergoing maintenance.' : 'The archive server is taking longer than usual to respond. This page checks again automatically.'}</p>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <button type="button" onClick={handleRetry} className="archive-support-link px-3"><RefreshCw size={15} /> Check again</button>
              {user ? <>
                <button type="button" className="underline" onClick={() => setSupportOpen(true)}>Contact the archive team</button>
                <button type="button" className="underline" onClick={logout}>Sign out</button>
              </> : <button type="button" className="underline" onClick={() => setShowSignIn(value => !value)} aria-expanded={showSignIn}>Sign in for staff or support</button>}
            </div>
          </div>
          {!user && showSignIn && <LoginView compact />}
        </div>
        {user && supportOpen && <Suspense fallback={null}>
          <FeedbackModal isOpen onClose={() => setSupportOpen(false)} pageContext="maintenance" />
        </Suspense>}
      </main>
    );
  }

  const collection = new URLSearchParams(window.location.search).get('collection');
  if (collection !== null) return <SharedCollectionPage token={collection} />;
  if (!isAuthenticated) return <LoginView />;
  if (needsRegistration) return <StudentRegistrationView />;
  if (!isApproved) return <PendingView />;
  return <App systemMaintenance={status || { enabled: false }} />;
}
