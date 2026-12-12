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

const FeedbackModal = lazy(() => import('./FeedbackModal'));

function parseMaintenance(payload) {
  // Older deployments and local browser fixtures use the nested form.
  const status = typeof payload?.maintenance === 'object' ? payload.maintenance : payload;
  const enabled = status?.enabled ?? status?.maintenance;
  return typeof enabled === 'boolean' ? { enabled, message: typeof status.message === 'string' ? status.message : '' } : null;
}

export default function SiteAccessGate() {
  const { user, loading, isAuthenticated, needsRegistration, isApproved, isAdmin, logout, updateUserStatus } = useAuth();
  const { socket } = useSocket();
  const [status, setStatus] = useState(null);
  const [checked, setChecked] = useState(false);
  const [supportOpen, setSupportOpen] = useState(false);
  const [showSignIn, setShowSignIn] = useState(false);
  const revision = useRef(0);

  const refresh = useCallback(async () => {
    const id = ++revision.current;
    try {
      const response = await axios.get('/api/system/status', { timeout: 8000 });
      if (revision.current === id) setStatus(parseMaintenance(response.data));
    } catch {
      if (revision.current === id) setStatus(current => current?.enabled ? current : null);
    } finally {
      if (revision.current === id) setChecked(true);
    }
  }, []);

  useEffect(() => {
    const onModeChanged = (payload) => {
      const next = parseMaintenance(payload);
      if (!next) return;
      ++revision.current;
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
    const timer = setInterval(refresh, 30000);
    const onRestore = event => {
      if (event.persisted) {
        setChecked(false);
        refresh();
      }
    };
    window.addEventListener('online', refresh);
    window.addEventListener('pageshow', onRestore);
    socket?.on('connect', refresh);
    socket?.on('system:maintenance_changed', onModeChanged);
    return () => {
      ++revision.current;
      clearInterval(timer);
      axios.interceptors.response.eject(interceptor);
      window.removeEventListener('online', refresh);
      window.removeEventListener('pageshow', onRestore);
      socket?.off('connect', refresh);
      socket?.off('system:maintenance_changed', onModeChanged);
    };
  }, [socket, refresh, updateUserStatus]);

  if (loading || !checked) {
    return <main className="welcome-page grid place-items-center p-6"><p role="status">Checking site access…</p></main>;
  }
  if (user?.status === 'banned') return <PendingView />;

  if ((!status || status.enabled) && (!isAdmin || user?.offline)) {
    return (
      <main className="welcome-page grid place-items-center p-6">
        <div className="max-w-lg w-full space-y-5">
          <div className="archive-sign-in mx-auto mt-0">
            <AlertTriangle aria-hidden="true" />
            <h1 className="font-serif-title text-4xl">{status ? 'Back soon' : 'Site status unavailable'}</h1>
            <p role="status">{status?.message || (status ? 'The Thesis Archive is undergoing maintenance.' : 'Site access could not be verified. Check your connection and try again.')}</p>
            <div className="flex flex-wrap items-center gap-4 text-sm">
              <button type="button" onClick={refresh} className="archive-support-link px-3"><RefreshCw size={15} /> Check again</button>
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
