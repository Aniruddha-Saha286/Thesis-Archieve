import React, { useRef, useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { AlertCircle, ArrowUpRight, BookOpen, Search, Lightbulb, FileText, Bookmark, Moon, Sun } from 'lucide-react';
import { preferredScrollBehavior } from '../utils/scrollBehavior';
import { GoogleLogin } from '@react-oauth/google';
import readingRoom from '../assets/archive-reading-room.webp';

export default function LoginView() {
  const { loginWithGoogle } = useAuth();
  const { resolvedTheme, toggleTheme } = useTheme();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [signInIntent, setSignInIntent] = useState('');
  const signInHeadingRef = useRef(null);

  const goToSignIn = (event, intent) => {
    event.preventDefault();
    setSignInIntent(intent || '');
    signInHeadingRef.current?.focus({ preventScroll: true });
    document.getElementById('sign-in')?.scrollIntoView({
      behavior: preferredScrollBehavior(),
      block: 'start',
    });
  };

  const rawClientId = import.meta.env.VITE_GOOGLE_CLIENT_ID;
  const isGoogleConfigured = Boolean(
    rawClientId &&
    rawClientId !== '—' &&
    !rawClientId.includes('placeholder') &&
    rawClientId.trim().length > 5
  );

  const handleGoogleSuccess = async (credentialResponse) => {
    setError('');
    setLoading(true);
    try {
      await loginWithGoogle({
        credential: credentialResponse.credential,
      });
    } catch (err) {
      console.error('Google sign-in error:', err);
      const serverMessage = err.response?.data?.message;
      if (serverMessage && typeof serverMessage === 'string') {
        setError(serverMessage);
      } else if (!err.response) {
        setError(
          'Cannot connect to the server (Network or CORS error). Please ensure the backend is running and reachable.'
        );
      } else if (err.response.status === 404 || err.response.status === 405) {
        setError(
          'API address not found (404/405). If running on Vercel, please ensure VITE_API_URL is configured in your Vercel Project Settings.'
        );
      } else if (err.response.status === 401 || err.response.status === 403) {
        setError(
          err.response?.data?.detail || 'Authentication was rejected by the depository server. Please verify your Google account.'
        );
      } else {
        setError(
          err.message || 'Sign-in did not work. Please try again, or use a different Google account.'
        );
      }
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleError = () => {
    setError('The Google sign-in window was closed before it finished. Please try again.');
  };

  const tools = [
    { icon: Search, title: 'Find papers', description: 'Search theses, papers and open datasets.' },
    { icon: Lightbulb, title: 'Explore your topic', description: 'See how your question fits into existing research.' },
    { icon: FileText, title: 'Read with purpose', description: 'Explore methods, findings and research gaps.' },
    { icon: Bookmark, title: 'Build a reading list', description: 'Save, compare and cite the papers that matter.' },
  ];

  return (
    <div className="welcome-page">
      <header className="archive-masthead archive-width">
        <div className="archive-wordmark">
          <span className="archive-mark"><BookOpen size={19} aria-hidden="true" /></span>
          <span>The Thesis Archive</span>
        </div>
        <div className="archive-header-actions">
          <button type="button" className="archive-theme-button" onClick={toggleTheme}
            aria-label={resolvedTheme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
            {resolvedTheme === 'dark' ? <Sun size={17} aria-hidden="true" /> : <Moon size={17} aria-hidden="true" />}
          </button>
          <a href="#sign-in" onClick={goToSignIn}>Sign in <ArrowUpRight size={15} aria-hidden="true" /></a>
        </div>
      </header>
      <main className="archive-width">
        <div className="archive-hero">
          <div className="archive-intro">
            <p className="archive-eyebrow">A workspace for thesis students</p>
            <h1>Good research begins<br className="archive-headline-break" /> <em>with a question.</em></h1>
            <p className="archive-lede">Find papers and datasets, explore your ideas, and keep your thesis research together.</p>

            <section id="sign-in" className="archive-sign-in" aria-labelledby="archive-sign-in-heading">
              <h2 id="archive-sign-in-heading" ref={signInHeadingRef} tabIndex={-1}>Sign in to start</h2>
              <p>Continue with Google. New students add their university details for verification.</p>
              {signInIntent && <p role="status" className="archive-intent">Sign in to {signInIntent.toLowerCase()}.</p>}
              {error && (
                <div role="alert" className="rounded-lg p-3 bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-red-800 dark:text-red-300 text-sm flex items-start gap-2">
                  <AlertCircle size={16} className="shrink-0 mt-0.5" /> <span>{error}</span>
                </div>
              )}
              {isGoogleConfigured ? (
                <div className="archive-google">
                  <GoogleLogin
                    onSuccess={handleGoogleSuccess}
                    onError={handleGoogleError}
                    theme={resolvedTheme === 'dark' ? 'filled_black' : 'outline'}
                    size="large"
                    text="continue_with"
                    shape="rectangular"
                  />
                  {loading && <span role="status">Signing you in…</span>}
                </div>
              ) : (
                <p role="status" className="rounded-lg p-3 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300">
                  Google Sign-In is currently unavailable.
                </p>
              )}
            </section>
          </div>
          <div className="archive-picture" aria-hidden="true">
            <img src={readingRoom} alt="" width="1000" height="1250" fetchPriority="high" />
          </div>
        </div>

        <ul className="archive-tools" aria-label="Research tools">
          {tools.map(({ icon: Icon, title, description }) => (
            <li key={title}>
              <a href="#sign-in" onClick={event => goToSignIn(event, title)}>
                <span className="archive-tool-icon"><Icon size={18} aria-hidden="true" /></span>
                <span><strong>{title}</strong><span>{description}</span></span>
                <ArrowUpRight className="archive-tool-arrow" size={15} aria-hidden="true" />
              </a>
            </li>
          ))}
        </ul>
      </main>

      <footer className="archive-footer archive-width">Prepared and developed by CSE IMPOSTERS TEAM</footer>
    </div>
  );
}
