import { EndpointType } from "@/components/chat_ui/mode_endpoint_mapping";
import LivePlayground from "../chat_ui/LivePlayground";
import RealtimePlayground from "../chat_ui/RealtimePlayground";

export function VoicePane({
  endpoint,
  accessToken,
  selectedModel,
  customProxyBaseUrl,
  selectedGuardrails,
  providers,
}: {
  endpoint: EndpointType;
  accessToken: string;
  selectedModel: string;
  customProxyBaseUrl?: string;
  selectedGuardrails?: string[];
  providers?: readonly string[];
}) {
  const connection = { accessToken, selectedModel, customProxyBaseUrl };
  if (endpoint === EndpointType.LIVE) return <LivePlayground {...connection} />;
  return <RealtimePlayground {...connection} selectedGuardrails={selectedGuardrails} providers={providers} />;
}
