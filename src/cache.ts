import type { ModelMessage } from "ai";

// 只標第一則（最初的 user prompt）和最後一則訊息：前者讓穩定的前綴被快取，
// 後者讓下一步能從這裡接續讀快取；中間不標，免得超過 provider 每次請求的 breakpoint 上限
// AI SDK 會把 prepareStep 回傳的訊息當成下一步的輸入，上一步標的「最後一則」會留在中間，
// 所以中間訊息要把舊標記拿掉，不然每步多一個，第 5 步就超過 Anthropic 的 4 個上限
export function addCacheControl(messages: ModelMessage[]): ModelMessage[] {
  return messages.map((msg, i) => {
    if (i === 0 || i === messages.length - 1) {
      return {
        ...msg,
        providerOptions: {
          ...msg.providerOptions,
          anthropic: { ...msg.providerOptions?.anthropic, cacheControl: { type: "ephemeral" } },
        },
      };
    }
    return removeCacheControl(msg);
  });
}

function removeCacheControl(msg: ModelMessage): ModelMessage {
  const anthropic = msg.providerOptions?.anthropic;
  if (!anthropic || !("cacheControl" in anthropic)) return msg;
  const { cacheControl: _, ...restAnthropic } = anthropic;
  const { anthropic: __, ...restProviders } = msg.providerOptions!;
  const providerOptions =
    Object.keys(restAnthropic).length > 0 ? { ...restProviders, anthropic: restAnthropic } : restProviders;
  return Object.keys(providerOptions).length > 0 ? { ...msg, providerOptions } : { ...msg, providerOptions: undefined };
}
