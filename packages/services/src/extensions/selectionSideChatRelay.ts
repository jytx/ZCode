import { randomUUID } from "node:crypto";
import { Emitter, type Event } from "@zcode/rpc";
import { ExtensionError, type WorkspaceRef } from "@zcode/shared/extension-host";
import type { ServiceLogger } from "#src/logger/serviceLogger.js";
import type {
  ExtensionSelectionSideChatAck,
  ExtensionSelectionSideChatRequest,
} from "#src/extensions/views/contract.js";

// 照 draftRelay.ts 的请求与回执模型（docs/plugins/extension-host.md §19）。
// 经 IExtensionViewsService 请 Renderer 在右侧 Side Pane 以原生标签页重开已有辅助对话。
// 没有窗口在听时直接 host-unavailable；最后一个监听退订或销毁时在途请求一起失败，不靠超时。

export interface ExtensionSelectionSideChatRelay {
  readonly onRequests: Event<ExtensionSelectionSideChatRequest>;
  requestOpen(
    pluginId: string,
    target: {
      parentSessionId: string;
      childSessionId: string;
      workspace: WorkspaceRef;
    },
  ): Promise<undefined>;
  ack(ack: ExtensionSelectionSideChatAck): void;
  dispose(): void;
}

export function createExtensionSelectionSideChatRelay(deps: {
  logger: Pick<ServiceLogger, "info">;
}): ExtensionSelectionSideChatRelay {
  const pending = new Map<
    string,
    { resolve(): void; reject(error: Error): void; pluginId: string }
  >();
  const requests = new Emitter<ExtensionSelectionSideChatRequest>({
    onDidRemoveLastListener: () => {
      for (const entry of pending.values()) {
        entry.reject(new ExtensionError("host-unavailable", "no window is listening"));
      }
      pending.clear();
    },
  });
  let listeners = 0;
  const countedRequests: Event<ExtensionSelectionSideChatRequest> = (listener) => {
    listeners += 1;
    const subscription = requests.event(listener);
    let disposed = false;
    return {
      dispose() {
        if (disposed) return;
        disposed = true;
        listeners -= 1;
        subscription.dispose();
      },
    };
  };

  return {
    onRequests: countedRequests,
    requestOpen(pluginId, target) {
      if (listeners === 0) {
        return Promise.reject(new ExtensionError("host-unavailable", "no window is listening"));
      }
      const requestId = randomUUID();
      deps.logger.info(
        undefined,
        `workbench.openSelectionSideChat requested plugin=${pluginId} parent=${target.parentSessionId} child=${target.childSessionId}`,
      );
      return new Promise<undefined>((resolve, reject) => {
        pending.set(requestId, { resolve: () => resolve(undefined), reject, pluginId });
        requests.fire({
          requestId,
          pluginId,
          parentSessionId: target.parentSessionId,
          childSessionId: target.childSessionId,
          workspace: target.workspace,
        });
      });
    },
    ack(ack) {
      const entry = pending.get(ack.requestId);
      if (!entry) return;
      pending.delete(ack.requestId);
      deps.logger.info(
        undefined,
        `workbench.openSelectionSideChat acked plugin=${entry.pluginId} ok=${ack.ok}`,
      );
      if (ack.ok) entry.resolve();
      else
        entry.reject(
          new ExtensionError("internal", ack.error ?? "the window could not open side chat"),
        );
    },
    dispose() {
      for (const entry of pending.values()) {
        entry.reject(new ExtensionError("host-unavailable", "extensions service disposed"));
      }
      pending.clear();
      requests.dispose();
    },
  };
}
