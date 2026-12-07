import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";

// omp 19.4.7+ (catalog rule litellm.kdl, #19927) puts cache_control on the last tool message's
// text part for Claude behind LiteLLM. LiteLLM nests part-level markers inside
// tool_result.content, which Anthropic rejects with 400. LiteLLM copies a message-level
// cache_control onto the tool_result block itself, so move the marker there.
type Part = { type?: string; text?: string; cache_control?: unknown };
type Msg = { role?: string; content?: unknown; cache_control?: unknown };

export default function (api: ExtensionAPI) {
  api.on("before_provider_request", (event, ctx) => {
    const payload = event.payload as { messages?: Msg[] } | null;
    const messages = payload?.messages;
    if (!ctx.model?.provider.startsWith("litellm") || !Array.isArray(messages)) return;
    let changed = false;
    const fixed = messages.map(msg => {
      if (msg.role !== "tool" || !Array.isArray(msg.content)) return msg;
      const parts = msg.content as Part[];
      const marked = parts.find(p => p.cache_control !== undefined);
      if (!marked) return msg;
      changed = true;
      const stripped = parts.map(({ cache_control: _, ...rest }) => rest);
      return {
        ...msg,
        content: stripped.length === 1 && stripped[0].type === "text" ? stripped[0].text : stripped,
        cache_control: marked.cache_control,
      };
    });
    return changed ? { ...payload, messages: fixed } : undefined;
  });
}
