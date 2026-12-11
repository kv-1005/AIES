import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '../App';

describe('AIES Frontend Baseline Shell', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders baseline layout, Voice Testing Lab roadmap item, and live health metrics', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          success: true,
          data: {
            status: 'healthy',
            service: 'aies-backend',
            version: '0.1.0',
            environment: 'test',
            timestamp: new Date().toISOString(),
            uptimeSeconds: 12,
            alexaDeadlineMs: 6500,
            components: {
              postgres: { status: 'up', latencyMs: 3, pgvectorEnabled: true },
              redis: { status: 'up', latencyMs: 1 },
              gemini: {
                status: 'up',
                defaultModel: 'gemini-3.8-flash',
                fallbackModel: 'gemini-3.1-flash-lite',
              },
            },
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    render(<App />);

    expect(screen.getByText(/System Environment & Readiness/i)).toBeInTheDocument();
    expect(screen.getByText('Voice Testing Lab')).toBeInTheDocument();

    await waitFor(() => {
      expect(screen.getByText(/Overall: HEALTHY/i)).toBeInTheDocument();
      expect(screen.getByText(/6500ms/i)).toBeInTheDocument();
      expect(screen.getByText(/gemini-3.8-flash/i)).toBeInTheDocument();
    });
  });

  it('displays a graceful error banner when backend health endpoint is unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new Error('Network error'));

    render(<App />);

    await waitFor(() => {
      expect(screen.getByText(/Unable to reach backend health endpoint: Network error/i)).toBeInTheDocument();
    });
  });
});
