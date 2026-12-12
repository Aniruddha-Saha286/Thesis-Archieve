import React, { createContext, useCallback, useContext, useState, useEffect, useRef } from 'react';
import axios from 'axios';
import { cacheOfflineSession, offlineSession, clearOfflineData } from '../utils/offlineLibrary';

const AuthContext = createContext();

if (import.meta.env.VITE_API_URL) {
  axios.defaults.baseURL = import.meta.env.VITE_API_URL.replace(/\/+$/, '');
}

axios.interceptors.request.use((config) => {
  const api = new URL(axios.defaults.baseURL || '/', window.location.origin);
  const destination = new URL(axios.getUri(config), window.location.origin);
  const savedToken = localStorage.getItem('thesis_vault_token');
  if (savedToken && destination.origin === api.origin && destination.pathname.startsWith('/api/')) {
    config.headers['Authorization'] = `Bearer ${savedToken}`;
  }
  return config;
});

export const AuthProvider = ({ children }) => {
  const [user, setUser] = useState(null);
  const [token, setToken] = useState(localStorage.getItem('thesis_vault_token') || null);
  const [loading, setLoading] = useState(true);
  const accountRequest = useRef(0);

  const fetchCurrentUser = useCallback(async () => {
    const requestToken = localStorage.getItem('thesis_vault_token');
    if (!requestToken) return;
    const request = ++accountRequest.current;
    const isCurrent = () => request === accountRequest.current && requestToken === localStorage.getItem('thesis_vault_token');
    try {
      const res = await axios.get('/api/auth/me', { timeout: 8000 });
      if (!isCurrent()) return;
      setUser(res.data.user);
      if (res.data.user?.status !== 'approved') clearOfflineData(localStorage);
      cacheOfflineSession(localStorage, res.data.user);
    } catch (err) {
      if (!isCurrent()) return;
      if (err.response?.data?.status === 'banned') {
        clearOfflineData(localStorage);
        setUser(prev => prev ? { ...prev, status: 'banned', banReason: err.response.data.banReason } : null);
        return;
      }
      if (!navigator.onLine || !err.response || err.response.status >= 500) {
        const cached = await offlineSession(localStorage);
        if (!isCurrent()) return;
        if (cached) { setUser(cached); return; }
        return;
      }
      clearOfflineData(localStorage);
      console.warn('Session expired or invalid token:', err.message);
      setToken(null);
      setUser(null);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (token) {
      localStorage.setItem('thesis_vault_token', token);
      fetchCurrentUser();
    } else {
      localStorage.removeItem('thesis_vault_token');
      setUser(null);
      setLoading(false);
    }
  }, [token, fetchCurrentUser]);

  useEffect(() => {
    const reconnect = () => { if (token && document.visibilityState !== 'hidden') fetchCurrentUser(); };
    window.addEventListener('online', reconnect);
    document.addEventListener('visibilitychange', reconnect);
    const timer = token ? setInterval(reconnect, 60000) : null;
    return () => {
      window.removeEventListener('online', reconnect);
      document.removeEventListener('visibilitychange', reconnect);
      clearInterval(timer);
    };
  }, [token, fetchCurrentUser]);

  const login = async (email, password) => {
    const res = await axios.post('/api/auth/login', { email, password });
    localStorage.setItem('thesis_vault_token', res.data.token);
    setToken(res.data.token);
    setUser(res.data.user);
    return res.data;
  };

  const loginWithGoogle = async (googlePayload) => {
    const res = await axios.post('/api/auth/google', googlePayload);
    localStorage.setItem('thesis_vault_token', res.data.token);
    setToken(res.data.token);
    setUser(res.data.user);
    return res.data;
  };

  const updateUserStatus = useCallback((newStatus, extraFields = {}) => {
    // A live status change supersedes any account lookup already in flight.
    ++accountRequest.current;
    setLoading(false);
    if (newStatus !== 'approved') clearOfflineData(localStorage);
    setUser((prev) => (prev ? { ...prev, status: newStatus, ...extraFields } : prev));
  }, []);

  const logout = () => {
    ++accountRequest.current;
    localStorage.removeItem('thesis_vault_token');
    clearOfflineData(localStorage);
    setToken(null);
    setUser(null);
  };

  const value = {
    user,
    token,
    loading,
    isAuthenticated: !!user,
    needsRegistration: !!user && user.status !== 'banned' && !user.isProfileComplete && user.role === 'student',
    isApproved: !!user && user.status !== 'banned' && (user.role === 'admin' || user.role === 'editor' || user.status === 'approved'),
    isAdmin: user?.status !== 'banned' && user?.role === 'admin',
    isEditor: user?.status !== 'banned' && user?.role === 'editor',
    isStaff: user?.status !== 'banned' && (user?.role === 'admin' || user?.role === 'editor'),
    isPending: user?.role === 'student' && ['pending', 'banned', 'rejected'].includes(user?.status),
    hasPermission: (perm) => user?.status !== 'banned' && (user?.role === 'admin' || (user?.role === 'editor' && Array.isArray(user?.permissions) && user.permissions.includes(perm))),
    login,
    loginWithGoogle,
    logout,
    refreshUser: fetchCurrentUser,
    updateUserStatus,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => useContext(AuthContext);
