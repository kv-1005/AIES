import { createAiesAlexaSkill, type AlexaBackendBridge, type ProgressiveFetchFn } from '@aies/alexa-skill';
import { ExpressAdapter } from 'ask-sdk-express-adapter';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { Logger } from 'pino';

export interface AlexaRouteOptions {
  bridge: AlexaBackendBridge;
  expectedSkillId?: string;
  verifySignature: boolean;
  verifyTimestamp: boolean;
  progressiveFetchFn?: ProgressiveFetchFn;
  enableProgressiveResponses?: boolean;
  logger: Logger;
}

/**
 * Mounts POST /api/v1/alexa/request using official ask-sdk-express-adapter.
 * MUST be registered BEFORE global express.json() so ExpressAdapter receives
 * the raw HTTP body required for Amazon Alexa signature verification.
 */
export function createAlexaRouter(options: AlexaRouteOptions): Router {
  const router = Router();

  const skill = createAiesAlexaSkill({
    bridge: options.bridge,
    expectedSkillId: options.expectedSkillId,
    progressiveFetchFn: options.progressiveFetchFn,
    enableProgressiveResponses: options.enableProgressiveResponses,
  });

  const adapter = new ExpressAdapter(
    skill,
    options.verifySignature,
    options.verifyTimestamp,
  );

  // Guard against requestId replay attacks within the 150s Alexa timestamp window
  const recentRequestIds = new Map<string, number>();
  const REPLAY_WINDOW_MS = 180_000;

  const replayAndEnvelopeGuard = (req: Request, res: Response, next: NextFunction): void => {
    const rawBody = Buffer.isBuffer(req.body)
      ? req.body.toString('utf8')
      : typeof req.body === 'string'
        ? req.body
        : '';
    if (!rawBody) {
      res.status(400).json({ error: 'Malformed Alexa request body' });
      return;
    }

    let parsed: {
      version?: string;
      request?: { requestId?: string; type?: string };
      session?: { application?: { applicationId?: string } };
      context?: { System?: { application?: { applicationId?: string } } };
    };
    try {
      parsed = JSON.parse(rawBody) as typeof parsed;
    } catch {
      res.status(400).json({ error: 'Malformed Alexa JSON payload' });
      return;
    }

    const requestId = parsed.request?.requestId;
    const requestType = parsed.request?.type;
    const intentObj = (
      parsed.request as
        | {
            locale?: string;
            intent?: { name?: string; slots?: Record<string, { value?: string }> };
          }
        | undefined
    );
    const locale = intentObj?.locale ?? 'unknown';
    const intentName = intentObj?.intent?.name ?? requestType;
    const slotsMap = intentObj?.intent?.slots ?? {};
    const slotNames = Object.keys(slotsMap);
    const primaryQuerySlot =
      slotsMap.query?.value?.trim() ??
      slotsMap.subject?.value?.trim() ??
      slotsMap.topic?.value?.trim() ??
      '';
    const appId =
      parsed.context?.System?.application?.applicationId ??
      parsed.session?.application?.applicationId;

    if (!parsed.version || !requestId || !requestType) {
      res.status(400).json({ error: 'Missing required Alexa request envelope fields' });
      return;
    }

    // Enforce ALEXA_SKILL_ID allowlist explicitly
    if (options.expectedSkillId && options.expectedSkillId.trim().length > 0) {
      if (appId !== options.expectedSkillId.trim()) {
        options.logger.warn({ appId, alexaRequestId: requestId }, 'Rejected Alexa request with mismatched applicationId');
        res.status(403).json({ error: 'Invalid Alexa applicationId' });
        return;
      }
    }

    const requestStartMs = performance.now();
    res.on('finish', () => {
      options.logger.info(
        {
          event: 'alexa_http_request',
          alexaRequestId: requestId,
          skillId: appId ?? 'unset',
          locale,
          requestType,
          intentName,
          slotNames,
          hasQuerySlot: primaryQuerySlot.length > 0,
          querySlotLength: primaryQuerySlot.length,
          httpStatus: res.statusCode,
          totalLatencyMs: Math.max(1, Math.round(performance.now() - requestStartMs)),
        },
        'Alexa HTTPS request processed',
      );
    });

    // Prune stale replay entries & reject duplicate requestIds
    const now = Date.now();
    for (const [seenId, seenAt] of recentRequestIds.entries()) {
      if (now - seenAt > REPLAY_WINDOW_MS) {
        recentRequestIds.delete(seenId);
      }
    }
    if (recentRequestIds.has(requestId)) {
      options.logger.warn({ requestId }, 'Rejected replayed Alexa requestId');
      res.status(400).json({ error: 'Duplicate Alexa requestId rejected' });
      return;
    }
    recentRequestIds.set(requestId, now);

    next();
  };

  const askHandlers = adapter.getRequestHandlers();
  // ExpressAdapter returns [preBodyCheck, bodyParser.text({ type: '*/*' }), verifyAndDispatch].
  // Insert replayAndEnvelopeGuard AFTER bodyParser.text() and BEFORE verifyAndDispatch!
  const [preBodyCheck, rawTextParser, ...verifiersAndInvoker] = askHandlers;

  if (preBodyCheck && rawTextParser) {
    router.post(
      '/request',
      preBodyCheck,
      rawTextParser,
      replayAndEnvelopeGuard,
      ...verifiersAndInvoker,
      (err: unknown, _req: Request, res: Response, _next: NextFunction) => {
        // Never leak internal error stack traces or secrets to Alexa
        const errName = err instanceof Error ? err.name : 'AlexaRequestError';
        options.logger.warn({ errName }, 'Alexa request rejected by verifier or adapter');
        const isVerificationError =
          errName.includes('Signature') ||
          errName.includes('Timestamp') ||
          errName.includes('AskSdk');
        res.status(isVerificationError ? 400 : 500).json({
          error: isVerificationError
            ? 'Invalid Alexa request signature or timestamp'
            : 'Unable to process Alexa request',
        });
      },
    );
  }

  return router;
}
