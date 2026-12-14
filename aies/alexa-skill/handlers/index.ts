import type { ConversationResponseMode } from '@aies/shared-types';
import * as Ask from 'ask-sdk-core';
import type { IntentRequest, Response } from 'ask-sdk-model';
import {
  AIES_INTENTS,
  normalizeAlexaLocale,
  type SupportedAlexaLocale,
} from '../intents/index.js';
import type {
  AlexaBackendBridge,
  CreateAiesSkillOptions,
  LinkedAlexaUser,
} from '../services/bridge.js';
import { sendProgressiveResponse } from '../services/progressiveResponse.js';
import { buildAlexaSsml } from '../services/ssmlBuilder.js';

interface AiesSessionAttributes {
  aiesSessionId?: string;
  hasMoreChunks?: boolean;
  responseMode?: ConversationResponseMode;
}

const LOCALE_COPY: Record<
  SupportedAlexaLocale,
  {
    welcome: string;
    reprompt: string;
    linkAccount: string;
    help: string;
    goodbye: string;
    fallback: string;
    error: string;
    thinking: string;
    emptyQuery: string;
  }
> = {
  'en-IN': {
    welcome: 'Welcome to My AI, powered by AIES. What would you like to ask?',
    reprompt: 'You can ask me a question, check weather, convert currency, or ask for crypto prices.',
    linkAccount:
      'Please link your AIES account in the Amazon Alexa app to use My AI securely. I have sent a link card to your Alexa app.',
    help: 'You can ask me general questions, coding explanations, weather, currency conversions, crypto prices, or say switch to concise mode. What would you like to try?',
    goodbye: 'Goodbye! Talk to you soon.',
    fallback:
      'Sorry, I did not quite catch that. You can ask any question directly, such as who invented the telephone, or check weather and exchange rates.',
    error: 'Sorry, I had trouble answering that right now. Please try again in a moment.',
    thinking: 'Let me check that for you.',
    emptyQuery: 'What would you like me to answer?',
  },
  'en-US': {
    welcome: 'Welcome to My AI, powered by AIES. How can I help you today?',
    reprompt: 'You can ask a question, check weather, convert currencies, or check crypto prices.',
    linkAccount:
      'Please link your AIES account in the Amazon Alexa app to get started. I have sent an account linking card to your Alexa app.',
    help: 'Ask me any question, check weather, convert currencies, check crypto prices, or say switch to concise or detailed mode. What would you like to ask?',
    goodbye: 'Goodbye!',
    fallback:
      'Sorry, I did not catch that. You can ask any question directly, such as who invented the telephone, or check weather and currency rates.',
    error: 'Sorry, I ran into a temporary problem. Please try again shortly.',
    thinking: 'One moment while I check that.',
    emptyQuery: 'What would you like to ask?',
  },
  'hi-IN': {
    welcome: 'माय एआई में आपका स्वागत है। आप क्या पूछना चाहते हैं?',
    reprompt: 'आप कोई भी सवाल पूछ सकते हैं, मौसम जान सकते हैं, या करेंसी कन्वर्ट कर सकते हैं।',
    linkAccount:
      'कृपया अमेज़न एलेक्सा ऐप में अपना एआईईएस अकाउंट लिंक करें। मैंने आपके ऐप पर लिंक कार्ड भेज दिया है।',
    help: 'आप मुझसे सामान्य ज्ञान, मौसम, करेंसी रेट या क्रिप्टो की कीमत पूछ सकते हैं। आप क्या जानना चाहते हैं?',
    goodbye: 'अलविदा! फिर मिलेंगे।',
    fallback: 'माफ़ कीजिए, मैं समझ नहीं पाया। कृपया अपना सवाल दोबारा पूछें।',
    error: 'माफ़ कीजिए, अभी जवाब देने में दिक्कत आ रही है। कृपया थोड़ी देर बाद फिर कोशिश करें।',
    thinking: 'एक सेकंड, मैं चेक कर रहा हूँ।',
    emptyQuery: 'आप क्या पूछना चाहते हैं?',
  },
};

function getLocale(handlerInput: Ask.HandlerInput): SupportedAlexaLocale {
  const rawLocale = (handlerInput.requestEnvelope.request as { locale?: string }).locale;
  return normalizeAlexaLocale(rawLocale);
}

function getSlotValue(handlerInput: Ask.HandlerInput, slotName: string): string | undefined {
  const req = handlerInput.requestEnvelope.request;
  if (req.type !== 'IntentRequest') return undefined;
  const val = req.intent.slots?.[slotName]?.value;
  return typeof val === 'string' && val.trim().length > 0 ? val.trim() : undefined;
}

function getAccessTokenAndAlexaUser(handlerInput: Ask.HandlerInput): {
  accessToken?: string;
  alexaUserId?: string;
} {
  const env = handlerInput.requestEnvelope;
  const ctxToken = env.context?.System?.user?.accessToken?.trim();
  const sessToken = env.session?.user?.accessToken?.trim();
  const ctxUser = env.context?.System?.user?.userId?.trim();
  const sessUser = env.session?.user?.userId?.trim();
  return {
    accessToken: ctxToken || sessToken || undefined,
    alexaUserId: ctxUser || sessUser || undefined,
  };
}

function buildUnlinkedResponse(handlerInput: Ask.HandlerInput): Response {
  const locale = getLocale(handlerInput);
  const copy = LOCALE_COPY[locale];
  const ssml = buildAlexaSsml({ text: copy.linkAccount, locale }).ssml;
  return handlerInput.responseBuilder
    .speak(ssml)
    .withLinkAccountCard()
    .withShouldEndSession(true)
    .getResponse();
}

async function resolveAuthOrPromptLink(
  handlerInput: Ask.HandlerInput,
  bridge: AlexaBackendBridge,
): Promise<LinkedAlexaUser | null> {
  const { accessToken, alexaUserId } = getAccessTokenAndAlexaUser(handlerInput);
  const locale = getLocale(handlerInput);
  return bridge.resolveLinkedUser({ accessToken, alexaUserId, locale });
}

function parseModeSlot(rawMode?: string): ConversationResponseMode | undefined {
  if (!rawMode) return undefined;
  const lower = rawMode.toLowerCase().trim();
  if (lower.includes('concise') || lower.includes('short') || lower.includes('quick') || lower.includes('brief')) {
    return 'CONCISE';
  }
  if (lower.includes('detail')) return 'DETAILED';
  if (lower.includes('tech')) return 'TECHNICAL';
  if (lower.includes('voice')) return 'VOICE_FRIENDLY';
  if (lower.includes('normal') || lower.includes('default')) return 'NORMAL';
  return undefined;
}

async function runConversationAndRespond(params: {
  handlerInput: Ask.HandlerInput;
  options: CreateAiesSkillOptions;
  message: string;
  responseMode?: ConversationResponseMode;
  sendProgressive?: boolean;
}): Promise<Response> {
  const { handlerInput, options, message, responseMode } = params;
  const locale = getLocale(handlerInput);
  const copy = LOCALE_COPY[locale];

  const linkedUser = await resolveAuthOrPromptLink(handlerInput, options.bridge);
  if (!linkedUser) {
    return buildUnlinkedResponse(handlerInput);
  }

  // Fire-and-forget progressive response (UX-only; never assumed to extend 8s Alexa deadline)
  if (params.sendProgressive && options.enableProgressiveResponses !== false) {
    void sendProgressiveResponse({
      requestEnvelope: handlerInput.requestEnvelope,
      speechText: copy.thinking,
      fetchFn: options.progressiveFetchFn,
    });
  }

  const attrs = handlerInput.attributesManager.getSessionAttributes<AiesSessionAttributes>();
  const alexaSessionId =
    handlerInput.requestEnvelope.session?.sessionId ??
    handlerInput.requestEnvelope.request.requestId;

  const chatRes = await options.bridge.handleConversationTurn({
    userId: linkedUser.userId,
    userRole: linkedUser.role,
    alexaSessionId,
    existingAiesSessionId: attrs.aiesSessionId,
    message,
    locale,
    responseMode,
    requestId: handlerInput.requestEnvelope.request.requestId,
  });

  attrs.aiesSessionId = chatRes.sessionId;
  attrs.hasMoreChunks = chatRes.hasMoreChunks;
  attrs.responseMode = chatRes.responseMode;
  handlerInput.attributesManager.setSessionAttributes(attrs);

  const built = buildAlexaSsml({
    text: chatRes.spokenText ?? chatRes.reply,
    locale,
    preValidatedSsml: chatRes.ssml,
  });

  const repromptText = chatRes.hasMoreChunks
    ? 'Would you like me to continue, or ask another question?'
    : copy.reprompt;
  const repromptSsml = buildAlexaSsml({ text: repromptText, locale }).ssml;

  return handlerInput.responseBuilder
    .speak(built.ssml)
    .reprompt(repromptSsml)
    .withSimpleCard('AIES – My AI', chatRes.reply.slice(0, 2000))
    .withShouldEndSession(false)
    .getResponse();
}

export function createAiesAlexaSkill(options: CreateAiesSkillOptions): Ask.Skill {
  const LaunchRequestHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return Ask.getRequestType(handlerInput.requestEnvelope) === 'LaunchRequest';
    },
    async handle(handlerInput) {
      const linked = await resolveAuthOrPromptLink(handlerInput, options.bridge);
      if (!linked) {
        return buildUnlinkedResponse(handlerInput);
      }
      const locale = getLocale(handlerInput);
      const copy = LOCALE_COPY[locale];
      const speech = buildAlexaSsml({ text: copy.welcome, locale }).ssml;
      const reprompt = buildAlexaSsml({ text: copy.reprompt, locale }).ssml;

      return handlerInput.responseBuilder
        .speak(speech)
        .reprompt(reprompt)
        .withShouldEndSession(false)
        .getResponse();
    },
  };

  const GeneralQueryIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.GENERAL_QUERY
      );
    },
    async handle(handlerInput) {
      const query = getSlotValue(handlerInput, 'query');
      if (!query) {
        const locale = getLocale(handlerInput);
        const ssml = buildAlexaSsml({ text: LOCALE_COPY[locale].emptyQuery, locale }).ssml;
        return handlerInput.responseBuilder
          .speak(ssml)
          .reprompt(ssml)
          .withShouldEndSession(false)
          .getResponse();
      }
      return runConversationAndRespond({
        handlerInput,
        options,
        message: query,
        sendProgressive: true,
      });
    },
  };

  const createFramedQuestionHandler = (
    intentName: string,
    slotName: string,
    formatMessage: (slotValue: string) => string,
  ): Ask.RequestHandler => ({
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === intentName
      );
    },
    async handle(handlerInput) {
      const value = getSlotValue(handlerInput, slotName);
      if (!value) {
        const locale = getLocale(handlerInput);
        const ssml = buildAlexaSsml({ text: LOCALE_COPY[locale].emptyQuery, locale }).ssml;
        return handlerInput.responseBuilder
          .speak(ssml)
          .reprompt(ssml)
          .withShouldEndSession(false)
          .getResponse();
      }
      return runConversationAndRespond({
        handlerInput,
        options,
        message: formatMessage(value),
        sendProgressive: true,
      });
    },
  });

  const WhoQuestionIntentHandler = createFramedQuestionHandler(
    AIES_INTENTS.WHO_QUESTION,
    'subject',
    (subject) => `Who invented, discovered, created, or is ${subject}?`,
  );

  const WhatQuestionIntentHandler = createFramedQuestionHandler(
    AIES_INTENTS.WHAT_QUESTION,
    'topic',
    (topic) => `What is ${topic}?`,
  );

  const WhyQuestionIntentHandler = createFramedQuestionHandler(
    AIES_INTENTS.WHY_QUESTION,
    'topic',
    (topic) => `Explain why ${topic}.`,
  );

  const HowQuestionIntentHandler = createFramedQuestionHandler(
    AIES_INTENTS.HOW_QUESTION,
    'topic',
    (topic) => `Explain how ${topic}.`,
  );

  const ExplainTopicIntentHandler = createFramedQuestionHandler(
    AIES_INTENTS.EXPLAIN_TOPIC,
    'topic',
    (topic) => `Explain ${topic}.`,
  );

  const WeatherIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.WEATHER
      );
    },
    async handle(handlerInput) {
      const location = getSlotValue(handlerInput, 'location') ?? 'my location';
      const days = getSlotValue(handlerInput, 'forecastDays');
      const message = days
        ? `What is the ${days}-day weather forecast for ${location}?`
        : `What is the current weather in ${location}?`;
      return runConversationAndRespond({
        handlerInput,
        options,
        message,
        sendProgressive: true,
      });
    },
  };

  const CurrencyIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.CURRENCY
      );
    },
    async handle(handlerInput) {
      const amount = getSlotValue(handlerInput, 'amount') ?? '1';
      const source = getSlotValue(handlerInput, 'sourceCurrency') ?? 'USD';
      const target = getSlotValue(handlerInput, 'targetCurrency') ?? 'INR';
      const message = `Convert ${amount} ${source} to ${target}.`;
      return runConversationAndRespond({
        handlerInput,
        options,
        message,
        sendProgressive: true,
      });
    },
  };

  const CryptoIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.CRYPTO
      );
    },
    async handle(handlerInput) {
      const coin = getSlotValue(handlerInput, 'coin') ?? 'Bitcoin';
      const vsCurrency = getSlotValue(handlerInput, 'vsCurrency') ?? 'USD';
      const message = `What is the current cryptocurrency price of ${coin} in ${vsCurrency}?`;
      return runConversationAndRespond({
        handlerInput,
        options,
        message,
        sendProgressive: true,
      });
    },
  };

  const ContinueIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      if (Ask.getRequestType(handlerInput.requestEnvelope) !== 'IntentRequest') {
        return false;
      }
      const intentName = Ask.getIntentName(handlerInput.requestEnvelope);
      if (intentName === AIES_INTENTS.CONTINUE) {
        return true;
      }
      if (intentName === AIES_INTENTS.YES) {
        const attrs = handlerInput.attributesManager.getSessionAttributes<AiesSessionAttributes>();
        return Boolean(attrs.hasMoreChunks);
      }
      return false;
    },
    async handle(handlerInput) {
      const attrs = handlerInput.attributesManager.getSessionAttributes<AiesSessionAttributes>();
      const message = attrs.hasMoreChunks
        ? 'continue'
        : 'Please elaborate further on your previous answer.';
      return runConversationAndRespond({
        handlerInput,
        options,
        message,
        sendProgressive: !attrs.hasMoreChunks,
      });
    },
  };

  const ChangeResponseModeIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.CHANGE_RESPONSE_MODE
      );
    },
    async handle(handlerInput) {
      const rawMode = getSlotValue(handlerInput, 'mode');
      const parsedMode = parseModeSlot(rawMode);
      const message = parsedMode
        ? `Switch to ${parsedMode.toLowerCase().replace('_', ' ')} mode`
        : 'Switch to normal mode';
      return runConversationAndRespond({
        handlerInput,
        options,
        message,
        responseMode: parsedMode,
        sendProgressive: false,
      });
    },
  };

  const HelpIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.HELP
      );
    },
    handle(handlerInput) {
      const locale = getLocale(handlerInput);
      const copy = LOCALE_COPY[locale];
      const speech = buildAlexaSsml({ text: copy.help, locale }).ssml;
      return handlerInput.responseBuilder
        .speak(speech)
        .reprompt(buildAlexaSsml({ text: copy.reprompt, locale }).ssml)
        .withShouldEndSession(false)
        .getResponse();
    },
  };

  const CancelIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.CANCEL
      );
    },
    async handle(handlerInput) {
      const attrs = handlerInput.attributesManager.getSessionAttributes<AiesSessionAttributes>();
      const linked = await resolveAuthOrPromptLink(handlerInput, options.bridge).catch(() => null);
      if (linked && attrs.aiesSessionId) {
        await options.bridge
          .terminateSession({ userId: linked.userId, aiesSessionId: attrs.aiesSessionId })
          .catch(() => {});
      }
      const locale = getLocale(handlerInput);
      const speech = buildAlexaSsml({ text: LOCALE_COPY[locale].goodbye, locale }).ssml;
      return handlerInput.responseBuilder.speak(speech).withShouldEndSession(true).getResponse();
    },
  };

  const StopIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      if (Ask.getRequestType(handlerInput.requestEnvelope) !== 'IntentRequest') return false;
      const name = Ask.getIntentName(handlerInput.requestEnvelope);
      return name === AIES_INTENTS.STOP || name === AIES_INTENTS.NO;
    },
    async handle(handlerInput) {
      const attrs = handlerInput.attributesManager.getSessionAttributes<AiesSessionAttributes>();
      const req = handlerInput.requestEnvelope.request as IntentRequest;
      if (req.intent.name === AIES_INTENTS.NO && attrs.hasMoreChunks) {
        attrs.hasMoreChunks = false;
        handlerInput.attributesManager.setSessionAttributes(attrs);
        const locale = getLocale(handlerInput);
        const ssml = buildAlexaSsml({
          text: 'Okay, what else would you like to ask?',
          locale,
        }).ssml;
        return handlerInput.responseBuilder
          .speak(ssml)
          .reprompt(ssml)
          .withShouldEndSession(false)
          .getResponse();
      }

      const linked = await resolveAuthOrPromptLink(handlerInput, options.bridge).catch(() => null);
      if (linked && attrs.aiesSessionId) {
        await options.bridge
          .terminateSession({ userId: linked.userId, aiesSessionId: attrs.aiesSessionId })
          .catch(() => {});
      }
      const locale = getLocale(handlerInput);
      const speech = buildAlexaSsml({ text: LOCALE_COPY[locale].goodbye, locale }).ssml;
      return handlerInput.responseBuilder.speak(speech).withShouldEndSession(true).getResponse();
    },
  };

  const FallbackIntentHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return (
        Ask.getRequestType(handlerInput.requestEnvelope) === 'IntentRequest' &&
        Ask.getIntentName(handlerInput.requestEnvelope) === AIES_INTENTS.FALLBACK
      );
    },
    handle(handlerInput) {
      const locale = getLocale(handlerInput);
      const copy = LOCALE_COPY[locale];
      const speech = buildAlexaSsml({ text: copy.fallback, locale }).ssml;
      return handlerInput.responseBuilder
        .speak(speech)
        .reprompt(buildAlexaSsml({ text: copy.reprompt, locale }).ssml)
        .withShouldEndSession(false)
        .getResponse();
    },
  };

  const SessionEndedRequestHandler: Ask.RequestHandler = {
    canHandle(handlerInput) {
      return Ask.getRequestType(handlerInput.requestEnvelope) === 'SessionEndedRequest';
    },
    async handle(handlerInput) {
      const attrs = handlerInput.attributesManager.getSessionAttributes<AiesSessionAttributes>();
      const linked = await resolveAuthOrPromptLink(handlerInput, options.bridge).catch(() => null);
      if (linked && attrs.aiesSessionId) {
        await options.bridge
          .terminateSession({ userId: linked.userId, aiesSessionId: attrs.aiesSessionId })
          .catch(() => {});
      }
      return handlerInput.responseBuilder.getResponse();
    },
  };

  const GlobalErrorHandler: Ask.ErrorHandler = {
    canHandle() {
      return true;
    },
    handle(handlerInput, _error) {
      // Never expose stack traces, backend errors, or API keys to Alexa
      const locale = getLocale(handlerInput);
      const copy = LOCALE_COPY[locale];
      const speech = buildAlexaSsml({ text: copy.error, locale }).ssml;
      return handlerInput.responseBuilder
        .speak(speech)
        .reprompt(buildAlexaSsml({ text: copy.reprompt, locale }).ssml)
        .withShouldEndSession(false)
        .getResponse();
    },
  };

  const builder = Ask.SkillBuilders.custom()
    .addRequestHandlers(
      LaunchRequestHandler,
      GeneralQueryIntentHandler,
      WhoQuestionIntentHandler,
      WhatQuestionIntentHandler,
      WhyQuestionIntentHandler,
      HowQuestionIntentHandler,
      ExplainTopicIntentHandler,
      WeatherIntentHandler,
      CurrencyIntentHandler,
      CryptoIntentHandler,
      ContinueIntentHandler,
      ChangeResponseModeIntentHandler,
      HelpIntentHandler,
      CancelIntentHandler,
      StopIntentHandler,
      FallbackIntentHandler,
      SessionEndedRequestHandler,
    )
    .addErrorHandlers(GlobalErrorHandler);

  if (options.expectedSkillId && options.expectedSkillId.trim().length > 0) {
    builder.withSkillId(options.expectedSkillId.trim());
  }

  return builder.create();
}
