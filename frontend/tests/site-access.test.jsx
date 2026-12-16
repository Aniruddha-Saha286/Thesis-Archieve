import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import axios from 'axios';
import { parseMaintenance } from '../src/utils/maintenanceStatus';
import SiteAccessGate from '../src/components/SiteAccessGate';

const authMock = vi.hoisted(() => ({
  state: {
    user: null,
    token: null,
    loading: false,
    isAuthenticated: false,
    needsRegistration: false,
    isApproved: false,
    isAdmin: false,
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUserStatus: vi.fn(),
  },
}));

vi.mock('axios', () => ({
  default: {
    get: vi.fn(),
    interceptors: { response: { use: vi.fn(() => 1), eject: vi.fn() } },
  },
}));
vi.mock('../src/context/AuthContext', () => ({ useAuth: () => authMock.state }));
vi.mock('../src/context/SocketContext', () => ({ useSocket: () => ({ socket: null }) }));
vi.mock('../src/App', () => ({ default: () => <div>Workspace app</div> }));
vi.mock('../src/components/LoginView', () => ({ default: () => <div>Login view</div> }));
vi.mock('../src/components/PendingView', () => ({ default: () => <div>Pending view</div> }));
vi.mock('../src/components/SharedCollectionPage', () => ({ default: () => <div>Shared page</div> }));
vi.mock('../src/components/StudentRegistrationView', () => ({ default: () => <div>Registration view</div> }));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  authMock.state = {
    user: null,
    token: null,
    loading: false,
    isAuthenticated: false,
    needsRegistration: false,
    isApproved: false,
    isAdmin: false,
    logout: vi.fn(),
    refreshUser: vi.fn(),
    updateUserStatus: vi.fn(),
  };
});

afterEach(() => {
  vi.useRealTimers();
});

it('parseMaintenance ignores null maintenance wrapper and reads flat fields', () => {
  expect(parseMaintenance({ maintenance: null, enabled: true, message: 'Paused' })).toEqual({
    maintenance: null,
    enabled: true,
    message: 'Paused',
  });
  expect(parseMaintenance({ maintenance: null, enabled: false })).toEqual({
    maintenance: null,
    enabled: false,
    message: '',
  });
});

it('stops polling while offline and keeps maintenance screen if maintenance was enabled', async () => {
  vi.useFakeTimers();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  authMock.state.user = { id: 's1', role: 'student', status: 'approved', offline: true };
  axios.get.mockResolvedValue({ data: { enabled: true, message: 'Maintenance active' } });

  render(<SiteAccessGate />);
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });

  expect(screen.getByRole('heading', { name: 'Back soon' })).toBeVisible();
  expect(axios.get).toHaveBeenCalledTimes(1);

  await act(async () => {
    vi.advanceTimersByTime(15000);
  });
  expect(axios.get).toHaveBeenCalledTimes(1);
});

it('Check again retries both status check and refreshUser for cached offline sessions', async () => {
  authMock.state.token = 'cached-token';
  authMock.state.user = { id: 's1', role: 'student', status: 'approved', offline: true };
  axios.get.mockResolvedValue({ data: { enabled: false } });

  render(<SiteAccessGate />);
  await screen.findByRole('heading', { name: 'Reconnecting to the archive' });

  const initialCalls = axios.get.mock.calls.length;
  authMock.state.refreshUser.mockClear();

  fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
  await waitFor(() => expect(axios.get.mock.calls.length).toBeGreaterThan(initialCalls));
  expect(authMock.state.refreshUser).toHaveBeenCalledTimes(1);
});
