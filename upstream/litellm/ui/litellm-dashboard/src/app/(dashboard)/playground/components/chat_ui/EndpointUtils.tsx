import { ModelGroup } from "@/components/llm_calls/fetch_models";
import {
  EndpointType,
  ModelMode,
  getEndpointType,
  isModeCompatibleWithEndpoint,
} from "@/components/chat_ui/mode_endpoint_mapping";

const LIVE_ENDPOINT = "/v1/live/sessions";
const REALTIME_ENDPOINT = "/v1/realtime";
const TRANSLATIONS_ENDPOINT = "/v1/realtime/translations";

// An Azure deployment without known endpoints may be GPT-Live under its own name.
const mayBeLive = (model: ModelGroup): boolean =>
  model.mode === ModelMode.REALTIME &&
  (model.supported_endpoints ?? []).length === 0 &&
  (model.providers ?? []).includes("azure");

// GPT-Live shares mode "realtime" with the Realtime models but is served on its own path only.
// A price list without endpoints, such as upstream's, leaves the name as the only hint.
const isLiveOnly = (model: ModelGroup): boolean => {
  const endpoints = model.supported_endpoints ?? [];
  if (endpoints.length > 0) return endpoints.includes(LIVE_ENDPOINT) && !endpoints.includes(REALTIME_ENDPOINT);
  return mayBeLive(model) && /\bgpt-live-\d/.test(model.model_group);
};

// Realtime translation models are served on their own path only and refuse /v1/realtime and /v1/live/sessions.
// Without known endpoints, the name is the only hint.
const isTranslationOnly = (model: ModelGroup): boolean => {
  const endpoints = model.supported_endpoints ?? [];
  if (endpoints.length > 0) {
    return (
      endpoints.includes(TRANSLATIONS_ENDPOINT) &&
      !endpoints.includes(REALTIME_ENDPOINT) &&
      !endpoints.includes(LIVE_ENDPOINT)
    );
  }
  return model.mode === ModelMode.REALTIME && /translat/i.test(model.model_group);
};

export const endpointTypeForModel = (model: ModelGroup): EndpointType => {
  if (isLiveOnly(model)) return EndpointType.LIVE;
  return model.mode ? getEndpointType(model.mode) : EndpointType.CHAT;
};

export const determineEndpointType = (selectedModel: string, modelInfo: ModelGroup[]): EndpointType => {
  const selectedModelInfo = modelInfo.find((option) => option.model_group === selectedModel);

  return selectedModelInfo ? endpointTypeForModel(selectedModelInfo) : EndpointType.CHAT;
};

export const isModelCompatibleWithEndpoint = (model: ModelGroup, endpointType: EndpointType): boolean => {
  // Voice sessions need a model that speaks; models without a mode, such as routers, cannot serve them.
  if (endpointType === EndpointType.LIVE) {
    if (!model.mode || isTranslationOnly(model)) return false;
    return (model.supported_endpoints ?? []).includes(LIVE_ENDPOINT) || mayBeLive(model);
  }
  if (endpointType === EndpointType.REALTIME) {
    if (!model.mode || isLiveOnly(model) || isTranslationOnly(model)) return false;
  }
  return isModeCompatibleWithEndpoint(model.mode, endpointType);
};

export const filterModelsForEndpoint = (models: ModelGroup[], endpointType: EndpointType): ModelGroup[] =>
  models.filter((model) => isModelCompatibleWithEndpoint(model, endpointType));
