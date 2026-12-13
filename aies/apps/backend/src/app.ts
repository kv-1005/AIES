import type { ProgressiveFetchFn } from '@aies/alexa-skill';
import cors from 'cors';
import express, { type Express } from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import type { Redis } from 'ioredis';
import type { Logger } from 'pino';
import {
  AiService,
  CircuitBreakerRegistry,
  CostCalculator,
  FallbackManager,
  GoogleGenAiClient,
  InMemoryUsageStore,
  ModelRouter,
  PromptManager,
  ResponseProcessor,
  UsageTracker,
  type ICachedResponseProvider,
  type IGeminiClient,
  type IUsageStore,
} from './ai/index.js';
import { createAlexaBackendBridge } from './alexa/alexaBridge.js';
import { AuthService, InMemoryAuthStore, type IAuthStore } from './auth/index.js';
import type { AppEnv } from './config/env.js';
import { AiController } from './controllers/ai.controller.js';
import { AuthController } from './controllers/auth.controller.js';
import { ConversationController } from './controllers/conversation.controller.js';
import { HealthController } from './controllers/health.controller.js';
import { MemoryController } from './controllers/memory.controller.js';
import { OAuthController } from './controllers/oauth.controller.js';
import { ToolController } from './controllers/tool.controller.js';
import {
  ContextBuilder,
  ConversationHistoryRepository,
  ConversationService,
  InMemoryContinuationStore,
  InMemoryConversationStore,
  InMemoryIdempotencyStore,
  InMemorySessionCache,
  IntentClassifier,
  LanguageManager,
  ReferenceResolver,
  ResponseModeManager,
  SessionManager,
  VoiceContinuationManager,
  type IContinuationStore,
  type IConversationStore,
  type IIdempotencyStore,
  type ISessionCache,
} from './conversation/index.js';
import type { HttpFetchFn } from './integrations/httpClient.js';
import {
  AsyncSummarizationWorker,
  EpisodicMemoryManager,
  GoogleGenAiEmbeddingClient,
  InMemoryEmbeddingCache,
  InMemoryMemoryCache,
  InMemoryMemoryJobStore,
  InMemoryMemoryStore,
  MemoryExtractionEngine,
  MemoryLifecycleManager,
  MemoryService,
  SemanticMemoryEngine,
  SensitiveDataFilter,
  type IEmbeddingCache,
  type IEmbeddingClient,
  type IMemoryCache,
  type IMemoryJobStore,
  type IMemoryStore,
} from './memory/index.js';
import { createRequireAuth } from './middleware/auth.js';
import { correlationIdMiddleware } from './middleware/correlationId.js';
import { createErrorHandler, notFoundHandler } from './middleware/errorHandler.js';
import {
  InMemoryOAuthStore,
  OAuthService,
  buildDefaultAlexaOAuthClient,
  type IOAuthStore,
} from './oauth/index.js';
import { createAlexaRouter } from './routes/alexa.routes.js';
import { createApiV1Router } from './routes/index.js';
import { createLegalRouter } from './routes/legal.routes.js';
import { createOAuthRouter } from './routes/oauth.routes.js';
import { HealthService, type HealthDependencies } from './services/health.service.js';
import {
  FunctionCallingOrchestrator,
  InMemoryToolAuditStore,
  InMemoryToolCache,
  InMemoryToolConfirmationStore,
  InMemoryToolRateLimiter,
  PermissionGateway,
  ResultNormalizer,
  ToolAuditLogger,
  ToolExecutor,
  ToolRegistry,
  registerBuiltinTools,
  type IToolAuditStore,
  type IToolCache,
  type IToolConfirmationStore,
  type IToolRateLimiter,
  type RegisteredTool,
} from './tools/index.js';

export interface CreateAppOptions {
  env: AppEnv;
  logger: Logger;
  healthDeps: Omit<HealthDependencies, 'env'>;
  authDeps?: {
    authStore?: IAuthStore;
    oauthStore?: IOAuthStore;
    now?: () => number;
  };
  aiDeps?: {
    geminiClient?: IGeminiClient;
    usageStore?: IUsageStore;
    cacheProvider?: ICachedResponseProvider;
    circuitBreakers?: CircuitBreakerRegistry;
    functionCallingOrchestrator?: FunctionCallingOrchestrator;
  };
  conversationDeps?: {
    conversationStore?: IConversationStore;
    sessionCache?: ISessionCache;
    continuationStore?: IContinuationStore;
    idempotencyStore?: IIdempotencyStore;
    now?: () => number;
  };
  memoryDeps?: {
    memoryStore?: IMemoryStore;
    memoryCache?: IMemoryCache;
    embeddingClient?: IEmbeddingClient;
    embeddingCache?: IEmbeddingCache;
    jobStore?: IMemoryJobStore;
    redis?: Redis;
    now?: () => number;
  };
  toolDeps?: {
    toolCache?: IToolCache;
    rateLimiter?: IToolRateLimiter;
    auditStore?: IToolAuditStore;
    confirmationStore?: IToolConfirmationStore;
    fetchFn?: HttpFetchFn;
    extraTools?: Array<RegisteredTool<unknown, unknown>>;
    now?: () => number;
  };
  alexaDeps?: {
    verifySignature?: boolean;
    verifyTimestamp?: boolean;
    progressiveFetchFn?: ProgressiveFetchFn;
    enableProgressiveResponses?: boolean;
  };
}

export function buildToolEngineFromEnv(
  env: AppEnv,
  logger: Logger,
  geminiClient: IGeminiClient,
  overrides?: CreateAppOptions['toolDeps'],
): {
  registry: ToolRegistry;
  permissionGateway: PermissionGateway;
  auditLogger: ToolAuditLogger;
  executor: ToolExecutor;
  orchestrator: FunctionCallingOrchestrator;
} {
  const now = overrides?.now;
  const registry = new ToolRegistry();
  registerBuiltinTools(registry, {
    env,
    geminiClient,
    fetchFn: overrides?.fetchFn,
  });

  for (const extra of overrides?.extraTools ?? []) {
    registry.register(extra);
  }

  const confirmationStore =
    overrides?.confirmationStore ?? new InMemoryToolConfirmationStore();
  const permissionGateway = new PermissionGateway(
    confirmationStore,
    env.TOOL_CONFIRMATION_TTL_SECONDS,
    now,
  );
  const toolCache = overrides?.toolCache ?? new InMemoryToolCache(now);
  const rateLimiter = overrides?.rateLimiter ?? new InMemoryToolRateLimiter(now);
  const auditStore = overrides?.auditStore ?? new InMemoryToolAuditStore();
  const auditLogger = new ToolAuditLogger(auditStore, logger);
  const normalizer = new ResultNormalizer();

  const executor = new ToolExecutor(
    registry,
    permissionGateway,
    toolCache,
    rateLimiter,
    auditLogger,
    normalizer,
    {
      maxConcurrency: env.TOOL_MAX_CONCURRENCY,
      defaultTimeoutMs: env.TOOL_DEFAULT_TIMEOUT_MS,
    },
  );

  const orchestrator = new FunctionCallingOrchestrator(
    geminiClient,
    registry,
    executor,
    logger,
    {
      maxRounds: env.TOOL_MAX_CALL_ROUNDS,
    },
  );

  return { registry, permissionGateway, auditLogger, executor, orchestrator };
}

export function buildAiServiceFromEnv(
  env: AppEnv,
  logger: Logger,
  overrides?: CreateAppOptions['aiDeps'],
): AiService {
  const geminiClient =
    overrides?.geminiClient ?? new GoogleGenAiClient({ apiKey: env.GEMINI_API_KEY });

  const circuitBreakers =
    overrides?.circuitBreakers ??
    new CircuitBreakerRegistry({
      failureThreshold: env.CIRCUIT_BREAKER_FAILURE_THRESHOLD,
      resetTimeoutMs: env.CIRCUIT_BREAKER_RESET_MS,
    });

  const modelRouter = new ModelRouter({
    defaultModel: env.GEMINI_DEFAULT_MODEL,
    reasoningModel: env.GEMINI_REASONING_MODEL,
    fastModel: env.GEMINI_FAST_MODEL,
    fallbackModel: env.GEMINI_FALLBACK_MODEL,
    allowedModels: env.GEMINI_ALLOWED_MODELS,
  });

  const promptManager = new PromptManager();
  const costCalculator = new CostCalculator(env.GEMINI_MODEL_PRICING_JSON || undefined);
  const usageStore = overrides?.usageStore ?? new InMemoryUsageStore();
  const usageTracker = new UsageTracker(usageStore, {
    dailyTokenLimit: env.USAGE_DAILY_TOKEN_LIMIT,
    monthlyCostLimitUsd: env.USAGE_MONTHLY_COST_LIMIT_USD,
    softWarningPercent: env.USAGE_SOFT_WARNING_PERCENT,
    action: env.USAGE_LIMIT_ACTION,
  });

  const fallbackManager = new FallbackManager({
    geminiClient,
    circuitBreakers,
    logger,
    cacheProvider: overrides?.cacheProvider,
  });

  const responseProcessor = new ResponseProcessor();

  return new AiService({
    config: {
      alexaMaxLatencyMs: env.ALEXA_MAX_LATENCY_MS,
      geminiVoiceTimeoutMs: env.GEMINI_TIMEOUT_MS,
      geminiFallbackTimeoutMs: env.GEMINI_FALLBACK_TIMEOUT_MS,
      geminiWebTimeoutMs: env.GEMINI_WEB_TIMEOUT_MS,
      fallbackBehavior: env.GEMINI_FALLBACK_BEHAVIOR,
      searchGroundingEnabled: env.GEMINI_SEARCH_GROUNDING_ENABLED,
    },
    modelRouter,
    promptManager,
    fallbackManager,
    costCalculator,
    usageTracker,
    responseProcessor,
    circuitBreakers,
    functionCallingOrchestrator: overrides?.functionCallingOrchestrator,
    logger,
  });
}

export function buildMemoryServiceFromEnv(
  env: AppEnv,
  logger: Logger,
  aiService: AiService,
  conversationStore: IConversationStore,
  overrides?: CreateAppOptions['memoryDeps'],
): { memoryService: MemoryService; summarizationWorker: AsyncSummarizationWorker } {
  const now = overrides?.now;
  const memoryStore = overrides?.memoryStore ?? new InMemoryMemoryStore(now);
  const memoryCache = overrides?.memoryCache ?? new InMemoryMemoryCache(now);
  const embeddingCache = overrides?.embeddingCache ?? new InMemoryEmbeddingCache(now);
  const jobStore = overrides?.jobStore ?? new InMemoryMemoryJobStore();

  const embeddingClient =
    overrides?.embeddingClient ??
    new GoogleGenAiEmbeddingClient({
      apiKey: env.GEMINI_API_KEY,
      model: env.GEMINI_EMBEDDING_MODEL,
      expectedDimensions: env.GEMINI_EMBEDDING_DIMENSIONS,
      timeoutMs: env.EMBEDDING_TIMEOUT_MS,
      cacheTtlSeconds: env.EMBEDDING_CACHE_TTL_SECONDS,
      cache: embeddingCache,
    });

  const sensitiveFilter = new SensitiveDataFilter();
  const extractionEngine = new MemoryExtractionEngine(sensitiveFilter);
  const lifecycle = new MemoryLifecycleManager(memoryStore, {
    duplicateThreshold: env.MEMORY_DUPLICATE_THRESHOLD,
    defaultRetentionDays: env.MEMORY_DEFAULT_RETENTION_DAYS,
    now,
  });

  const semanticEngine = new SemanticMemoryEngine(
    embeddingClient,
    memoryStore,
    lifecycle,
    logger,
    {
      similarityThreshold: env.MEMORY_SIMILARITY_THRESHOLD,
      minConfidence: env.MEMORY_MIN_CONFIDENCE,
      defaultTopK: env.MEMORY_TOP_K,
    },
  );

  const episodicManager = new EpisodicMemoryManager(
    memoryStore,
    semanticEngine,
    lifecycle,
    sensitiveFilter,
  );

  const summarizationWorker = new AsyncSummarizationWorker({
    jobStore,
    conversationStore,
    episodicManager,
    aiService,
    redis: overrides?.redis,
    logger,
    maxAttempts: env.MEMORY_JOB_MAX_ATTEMPTS,
  });

  const memoryService = new MemoryService({
    config: {
      cacheTtlSeconds: env.MEMORY_CACHE_TTL_SECONDS,
      defaultRetentionDays: env.MEMORY_DEFAULT_RETENTION_DAYS,
      voiceContextTokenBudget: env.MEMORY_VOICE_CONTEXT_TOKEN_BUDGET,
      webContextTokenBudget: env.MEMORY_WEB_CONTEXT_TOKEN_BUDGET,
      summaryTriggerTurns: env.CONVERSATION_SUMMARY_TRIGGER_TURNS,
      now,
    },
    store: memoryStore,
    cache: memoryCache,
    sensitiveFilter,
    extractionEngine,
    semanticEngine,
    lifecycle,
    summarizationWorker,
    logger,
  });

  return { memoryService, summarizationWorker };
}

export function buildConversationServiceFromEnv(
  env: AppEnv,
  logger: Logger,
  aiService: AiService,
  overrides?: CreateAppOptions['conversationDeps'],
  memoryService?: MemoryService,
): ConversationService {
  const now = overrides?.now;
  const conversationStore = overrides?.conversationStore ?? new InMemoryConversationStore(now);
  const sessionCache = overrides?.sessionCache ?? new InMemorySessionCache(now);
  const continuationStore = overrides?.continuationStore ?? new InMemoryContinuationStore(now);
  const idempotencyStore = overrides?.idempotencyStore ?? new InMemoryIdempotencyStore(now);

  const sessionManager = new SessionManager(conversationStore, sessionCache, logger, {
    sessionTtlSeconds: env.SESSION_TTL_SECONDS,
    lockTtlMs: env.SESSION_LOCK_TTL_MS,
    now,
  });

  const historyRepo = new ConversationHistoryRepository(
    conversationStore,
    env.CONVERSATION_MAX_HISTORY_MESSAGES,
  );

  const contextBuilder = new ContextBuilder(historyRepo, {
    voiceContextTokenBudget: env.CONVERSATION_VOICE_CONTEXT_TOKEN_BUDGET,
    webContextTokenBudget: env.CONVERSATION_WEB_CONTEXT_TOKEN_BUDGET,
    summaryTriggerTurns: env.CONVERSATION_SUMMARY_TRIGGER_TURNS,
  });

  const voiceContinuationManager = new VoiceContinuationManager(
    continuationStore,
    env.CONTINUATION_TTL_SECONDS,
    now,
  );

  return new ConversationService({
    config: {
      alexaMaxLatencyMs: env.ALEXA_MAX_LATENCY_MS,
      idempotencyTtlSeconds: env.IDEMPOTENCY_TTL_SECONDS,
    },
    aiService,
    sessionManager,
    historyRepo,
    contextBuilder,
    intentClassifier: new IntentClassifier(),
    referenceResolver: new ReferenceResolver(),
    responseModeManager: new ResponseModeManager(),
    languageManager: new LanguageManager(),
    voiceContinuationManager,
    idempotencyStore,
    memoryService,
    logger,
  });
}

export function createApp(options: CreateAppOptions): Express {
  const {
    env,
    logger,
    healthDeps,
    authDeps,
    aiDeps,
    conversationDeps,
    memoryDeps,
    toolDeps,
    alexaDeps,
  } = options;
  const app = express();

  if (env.TRUST_PROXY) {
    app.set('trust proxy', 1);
  }

  app.use(helmet());
  app.use(correlationIdMiddleware);

  const apiCors = cors({
    origin: (origin, callback) => {
      if (!origin || env.CORS_ALLOWED_ORIGINS.includes(origin)) {
        callback(null, true);
        return;
      }
      // Omit CORS headers for disallowed browser origins without throwing 500
      callback(null, false);
    },
    credentials: true,
  });

  // Build shared services first so Alexa raw-body endpoint can be mounted BEFORE express.json()
  const authStore = authDeps?.authStore ?? new InMemoryAuthStore(authDeps?.now);
  const oauthStore = oauthDepsStore(authDeps);
  const authService = new AuthService(authStore, logger, {
    jwtAccessSecret: env.JWT_ACCESS_SECRET,
    jwtAccessTtl: env.JWT_ACCESS_TTL,
    refreshTtlSeconds: 7 * 86400,
    now: authDeps?.now,
  });
  const authController = new AuthController(authService);

  const defaultAlexaOAuthClient = buildDefaultAlexaOAuthClient({
    clientId: env.OAUTH_ALEXA_CLIENT_ID,
    clientSecret: env.OAUTH_ALEXA_CLIENT_SECRET,
    redirectUris: env.OAUTH_ALLOWED_REDIRECT_URIS,
    allowedScopes: env.OAUTH_ALLOWED_SCOPES,
    requirePkce: env.OAUTH_REQUIRE_PKCE,
  });

  const oauthService = new OAuthService(oauthStore, authStore, authService, logger, {
    codeTtlSeconds: env.OAUTH_CODE_TTL_SECONDS,
    accessTokenTtlSeconds: env.OAUTH_ACCESS_TOKEN_TTL_SECONDS,
    refreshTokenTtlSeconds: env.OAUTH_REFRESH_TOKEN_TTL_SECONDS,
    defaultClient: defaultAlexaOAuthClient,
    now: authDeps?.now,
  });
  const oauthController = new OAuthController(oauthService, env.NODE_ENV === 'production', logger);

  const healthService = new HealthService({ env, ...healthDeps });
  const healthController = new HealthController(healthService);

  const sharedGeminiClient =
    aiDeps?.geminiClient ?? new GoogleGenAiClient({ apiKey: env.GEMINI_API_KEY });

  const toolEngine = buildToolEngineFromEnv(env, logger, sharedGeminiClient, toolDeps);
  const toolController = new ToolController(
    toolEngine.registry,
    toolEngine.executor,
    toolEngine.auditLogger,
    toolEngine.permissionGateway,
  );

  const aiService = buildAiServiceFromEnv(env, logger, {
    ...aiDeps,
    geminiClient: sharedGeminiClient,
    functionCallingOrchestrator:
      aiDeps?.functionCallingOrchestrator ?? toolEngine.orchestrator,
  });
  const aiController = new AiController(aiService);

  const sharedConversationStore =
    conversationDeps?.conversationStore ?? new InMemoryConversationStore(conversationDeps?.now);

  const { memoryService } = buildMemoryServiceFromEnv(
    env,
    logger,
    aiService,
    sharedConversationStore,
    memoryDeps,
  );
  const memoryController = new MemoryController(memoryService);

  const conversationService = buildConversationServiceFromEnv(
    env,
    logger,
    aiService,
    { ...conversationDeps, conversationStore: sharedConversationStore },
    memoryService,
  );
  const conversationController = new ConversationController(conversationService);
  const requireAuth = createRequireAuth(env.JWT_ACCESS_SECRET);

  // CRITICAL: Mount Alexa HTTPS endpoint BEFORE global express.json() so ask-sdk-express-adapter
  // receives the exact raw request body needed for Amazon signature verification.
  const alexaBridge = createAlexaBackendBridge({ oauthService, conversationService, logger });
  app.use(
    '/api/v1/alexa',
    createAlexaRouter({
      bridge: alexaBridge,
      expectedSkillId: env.ALEXA_SKILL_ID || undefined,
      verifySignature: alexaDeps?.verifySignature ?? env.ALEXA_VERIFY_SIGNATURE,
      verifyTimestamp: alexaDeps?.verifyTimestamp ?? env.ALEXA_VERIFY_SIGNATURE,
      progressiveFetchFn: alexaDeps?.progressiveFetchFn,
      enableProgressiveResponses: alexaDeps?.enableProgressiveResponses ?? true,
      logger,
    }),
  );

  // Public Privacy Policy & Terms of Use required for Alexa Developer Console Account Linking
  app.use('/legal', createLegalRouter());

  // OAuth 2.0 Authorization Server routes (/oauth/authorize, /oauth/token, /oauth/revoke)
  app.use('/oauth', createOAuthRouter(oauthController));

  // Global JSON body parser & CORS policy for standard REST API routes (/api/v1/*)
  // Mounted AFTER /api/v1/alexa (raw body) and /oauth (CSRF-protected HTML form & OAuth server)
  app.use('/api/v1', apiCors);
  app.use(express.json({ limit: '1mb' }));

  // Authenticated Alexa account unlink endpoint
  app.post('/api/v1/alexa/unlink', requireAuth, async (req, res, next) => {
    try {
      await oauthService.unlinkUserAlexaAccounts(req.auth!.userId);
      res.status(200).json({ success: true, data: { unlinked: true } });
    } catch (err) {
      next(err);
    }
  });

  app.use(
    '/api/v1',
    rateLimit({
      windowMs: 60_000,
      limit: 120,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      skip: (req) =>
        req.path === '/system/health' ||
        req.path === '/system/live' ||
        req.path === '/alexa/request',
    }),
  );

  app.use(
    '/api/v1',
    createApiV1Router({
      healthController,
      authController,
      aiController,
      conversationController,
      memoryController,
      toolController,
      requireAuth,
    }),
  );

  app.use(notFoundHandler);
  app.use(createErrorHandler(logger));

  return app;
}

function oauthDepsStore(authDeps?: CreateAppOptions['authDeps']): IOAuthStore {
  return authDeps?.oauthStore ?? new InMemoryOAuthStore(authDeps?.now);
}
