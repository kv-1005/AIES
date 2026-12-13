import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';
import { resolveApiBaseUrl } from '../services/api';

function makeHealthResponse() {
  return new Response(
    JSON.stringify({
      success: true,
      data: {
        status: 'healthy',
        service: 'aies-backend',
        version: '0.1.0',
        environment: 'test',
        timestamp: new Date().toISOString(),
        uptimeSeconds: 10,
        alexaDeadlineMs: 6000,
        components: {
          postgres: { status: 'up', latencyMs: 2, pgvectorEnabled: true },
          redis: { status: 'up', latencyMs: 1 },
          gemini: {
            status: 'up',
            defaultModel: 'gemini-3.8-flash',
            fallbackModel: 'gemini-3.5-flash-lite',
          },
        },
      },
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );
}

describe('AIES Frontend Registration & Login Pages', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/');
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('validates registration fields client-side before calling the backend', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(makeHealthResponse());

    render(<App />);
    fireEvent.click(screen.getByRole('button', { name: /Create Account/i }));

    const main = screen.getByRole('main');
    expect(within(main).getByRole('heading', { name: /Create your AIES account/i })).toBeInTheDocument();

    fireEvent.change(within(main).getByLabelText(/Display Name/i), { target: { value: 'A' } });
    fireEvent.change(within(main).getByLabelText(/Email Address/i), {
      target: { value: 'invalid-email' },
    });
    fireEvent.change(within(main).getByLabelText(/^Password$/i), { target: { value: 'weak' } });
    fireEvent.change(within(main).getByLabelText(/Confirm Password/i), {
      target: { value: 'mismatch' },
    });

    fireEvent.click(within(main).getByRole('button', { name: /^Create Account$/i }));

    expect(within(main).getByText(/Display name must be at least 2 characters/i)).toBeInTheDocument();
    expect(within(main).getByText(/Enter a valid email address/i)).toBeInTheDocument();
    expect(within(main).getByText(/Password must be at least 10 characters/i)).toBeInTheDocument();
    expect(within(main).getByText(/Passwords do not match/i)).toBeInTheDocument();
    // Only the initial health check was fetched; registration API was NOT called
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('registers a new account via POST /api/v1/auth/register and shows OAuth Account Linking confirmation', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(makeHealthResponse())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              user: {
                id: 'usr-1234',
                email: 'priya@example.com',
                displayName: 'Priya Sharma',
                role: 'user',
                alexaUserId: null,
                isActive: true,
                createdAt: new Date().toISOString(),
              },
              tokens: {
                accessToken: 'jwt-access-token',
                refreshToken: 'aies_rt_refresh_token_1234567890',
                tokenType: 'Bearer',
                expiresInSeconds: 900,
              },
            },
          }),
          { status: 201, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    window.history.replaceState({}, '', '/register');
    render(<App />);
    const main = screen.getByRole('main');

    fireEvent.change(within(main).getByLabelText(/Display Name/i), {
      target: { value: '  Priya Sharma  ' },
    });
    fireEvent.change(within(main).getByLabelText(/Email Address/i), {
      target: { value: '  Priya@Example.COM ' },
    });
    fireEvent.change(within(main).getByLabelText(/^Password$/i), {
      target: { value: 'StrongPass2026!' },
    });
    fireEvent.change(within(main).getByLabelText(/Confirm Password/i), {
      target: { value: 'StrongPass2026!' },
    });

    fireEvent.click(within(main).getByRole('button', { name: /^Create Account$/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(
        /Account created for priya@example\.com.*OAuth 2\.0 Account Linking/i,
      );
    });

    expect(screen.getByText(/Priya Sharma/i)).toBeInTheDocument();

    const registerCall = fetchSpy.mock.calls[1];
    expect(registerCall?.[0]).toMatch(/\/api\/v1\/auth\/register$/);
    expect(registerCall?.[1]?.method).toBe('POST');
    expect(JSON.parse(String(registerCall?.[1]?.body))).toEqual({
      displayName: 'Priya Sharma',
      email: 'priya@example.com',
      password: 'StrongPass2026!',
    });
  });

  it('handles duplicate email 409 EMAIL_ALREADY_REGISTERED cleanly and allows switching to Sign In', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(makeHealthResponse())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: false,
            error: {
              code: 'EMAIL_ALREADY_REGISTERED',
              message: 'An account with this email already exists',
            },
          }),
          { status: 409, headers: { 'Content-Type': 'application/json' } },
        ),
      );

    window.history.replaceState({}, '', '/register');
    render(<App />);
    const main = screen.getByRole('main');

    fireEvent.change(within(main).getByLabelText(/Display Name/i), {
      target: { value: 'Priya Sharma' },
    });
    fireEvent.change(within(main).getByLabelText(/Email Address/i), {
      target: { value: 'priya@example.com' },
    });
    fireEvent.change(within(main).getByLabelText(/^Password$/i), {
      target: { value: 'StrongPass2026!' },
    });
    fireEvent.change(within(main).getByLabelText(/Confirm Password/i), {
      target: { value: 'StrongPass2026!' },
    });

    fireEvent.click(within(main).getByRole('button', { name: /^Create Account$/i }));

    await waitFor(() => {
      expect(within(main).getByRole('alert')).toHaveTextContent(/already exists/i);
    });

    fireEvent.click(within(main).getByRole('button', { name: /Go to Sign In/i }));
    expect(within(main).getByRole('heading', { name: /Sign in to AIES/i })).toBeInTheDocument();
  });

  it('supports login and sign out using the existing backend auth endpoints', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(makeHealthResponse())
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: {
              user: {
                id: 'usr-99',
                email: 'alex@example.com',
                displayName: 'Alex Rivera',
                role: 'user',
                alexaUserId: null,
                isActive: true,
                createdAt: new Date().toISOString(),
              },
              tokens: {
                accessToken: 'jwt-login-token',
                refreshToken: 'aies_rt_login_refresh_1234567890',
                tokenType: 'Bearer',
                expiresInSeconds: 900,
              },
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ success: true, data: { loggedOut: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    window.history.replaceState({}, '', '/login');
    render(<App />);
    const main = screen.getByRole('main');

    fireEvent.change(within(main).getByLabelText(/Email Address/i), {
      target: { value: 'alex@example.com' },
    });
    fireEvent.change(within(main).getByLabelText(/^Password$/i), {
      target: { value: 'StrongPass2026!' },
    });
    fireEvent.click(within(main).getByRole('button', { name: /^Sign In$/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/Signed in as Alex Rivera/i);
    });

    fireEvent.click(screen.getByRole('button', { name: /Sign Out/i }));

    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/signed out/i);
    });

    const logoutCall = fetchSpy.mock.calls[2];
    expect(logoutCall?.[0]).toMatch(/\/api\/v1\/auth\/logout$/);
    expect(logoutCall?.[1]?.headers).toMatchObject({ Authorization: 'Bearer jwt-login-token' });
  });

  it('uses relative paths in dev / empty VITE_API_BASE_URL and preserves explicit production API URL', () => {
    expect(resolveApiBaseUrl({ VITE_API_BASE_URL: '', DEV: true })).toBe('');
    expect(resolveApiBaseUrl({ VITE_API_BASE_URL: undefined, DEV: true })).toBe('');
    expect(
      resolveApiBaseUrl({
        VITE_API_BASE_URL: 'https://24b55tw754.execute-api.ap-southeast-2.amazonaws.com/',
        DEV: false,
      }),
    ).toBe('https://24b55tw754.execute-api.ap-southeast-2.amazonaws.com');
  });
});
