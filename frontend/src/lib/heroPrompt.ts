const HERO_PROMPT_EVENT = "hero-prompt-submit";

export type HeroPromptRequest = { mode: "voice" } | { message: string };

let pendingRequest: HeroPromptRequest | null = null;

/** Hands a request to the chat widget, keeping it until the widget has loaded. */
export function submitHeroPrompt(request: HeroPromptRequest): void {
  pendingRequest = request;
  window.dispatchEvent(new Event(HERO_PROMPT_EVENT));
}

/** Calls the handler with any waiting request, then with each new one. */
export function subscribeToHeroPrompts(
  handler: (request: HeroPromptRequest) => void,
): () => void {
  const deliver = () => {
    const request = pendingRequest;
    pendingRequest = null;
    if (request) handler(request);
  };
  window.addEventListener(HERO_PROMPT_EVENT, deliver);
  deliver();
  return () => window.removeEventListener(HERO_PROMPT_EVENT, deliver);
}
