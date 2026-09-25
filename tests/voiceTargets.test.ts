import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined)
}));

import { invoke } from "@tauri-apps/api/core";
import {
  createConversationAdapter,
  WindowsConversationAdapter
} from "../src/desktopConversation";
import {
  defaultVoiceSettings,
  loadVoiceSettings,
  saveVoiceSettings,
  type ConversationTargetChoice
} from "../src/voiceSettings";

const store = new Map<string, string>();
(globalThis as { localStorage?: unknown }).localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => { store.set(key, String(value)); },
  removeItem: (key: string) => { store.delete(key); },
  clear: () => store.clear()
};

const invokeMock = vi.mocked(invoke);

beforeEach(() => {
  localStorage.clear();
  invokeMock.mockClear();
});

describe("voice companion desktop targets", () => {
  it("routes every ChatGPT operation to the ChatGPT target", async () => {
    const adapter = new WindowsConversationAdapter("chatgpt");

    await adapter.status();
    await adapter.insertDraft("hello");
    await adapter.sendMessage("send this");
    await adapter.responseState();
    await adapter.streamingReply();
    await adapter.readCopiedResponse();
    await adapter.clearDraft();
    await adapter.targetForeground();

    expect(invokeMock.mock.calls).toEqual([
      ["conversation_target_status", { target: "chatgpt" }],
      ["insert_conversation_draft", { draft: "hello", target: "chatgpt" }],
      ["send_conversation_message", { draft: "send this", target: "chatgpt" }],
      ["conversation_response_state", { target: "chatgpt" }],
      ["streaming_reply", { target: "chatgpt" }],
      ["copy_latest_conversation_response", { target: "chatgpt" }],
      ["clear_conversation_draft", { target: "chatgpt" }],
      ["conversation_is_foreground", { target: "chatgpt" }]
    ]);
  });

  it("keeps Codex selected when the Windows adapter is created by the factory", async () => {
    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: { __TAURI_INTERNALS__: {} }
    });

    try {
      const adapter = createConversationAdapter("codex");
      expect(adapter).toBeInstanceOf(WindowsConversationAdapter);

      await adapter.insertDraft("codex draft");
      expect(invokeMock).toHaveBeenCalledWith("insert_conversation_draft", {
        draft: "codex draft",
        target: "codex"
      });
    } finally {
      Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("uses backend auto-detection when auto is selected", async () => {
    const adapter = new WindowsConversationAdapter("auto");
    await adapter.status();
    expect(invokeMock).toHaveBeenCalledWith("conversation_target_status", {
      target: null
    });
  });
});

describe("voice target settings", () => {
  it.each<ConversationTargetChoice>(["codex", "chatgpt", "current"])(
    "round-trips the %s target",
    (target) => {
      const settings = { ...defaultVoiceSettings, target };
      saveVoiceSettings("owner", settings);
      expect(loadVoiceSettings("owner")).toEqual(settings);
    }
  );

  it("keeps each profile's selected target separate", () => {
    saveVoiceSettings("owner", { ...defaultVoiceSettings, target: "chatgpt" });
    saveVoiceSettings("editor", { ...defaultVoiceSettings, target: "codex" });

    expect(loadVoiceSettings("owner").target).toBe("chatgpt");
    expect(loadVoiceSettings("editor").target).toBe("codex");
  });
});
