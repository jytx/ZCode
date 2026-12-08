import {
  extensionViewInputSchema,
  notificationsShowResultSchema,
  resolvedScopeSchema,
  viewRequestInputSchema,
} from "@zcode/shared/extension-host";
import type { ExtensionDraftRelay } from "#src/extensions/draftRelay.js";
import type { NotificationRelay } from "#src/extensions/notificationRelay.js";
import type { ExtensionSelectionSideChatRelay } from "#src/extensions/selectionSideChatRelay.js";
import type { ExtensionViewRelay } from "#src/extensions/viewRelay.js";
import type { IExtensionViewsService } from "#src/extensions/views/contract.js";

/**
 * 装配 IExtensionViewsService 门面：将视图实例、views.open、workbench.startDraft、
 * notifications.show 与 workbench.openSelectionSideChat 统一收口到扩展视图频道。
 */
export function createExtensionViewsService(deps: {
  views: ExtensionViewRelay;
  drafts: ExtensionDraftRelay;
  notifications: NotificationRelay;
  selectionSideChatRelay: ExtensionSelectionSideChatRelay;
}): IExtensionViewsService {
  const { views, drafts, notifications, selectionSideChatRelay } = deps;
  return {
    prepareView: (input) =>
      views.prepareView({
        ...input,
        scope: resolvedScopeSchema.parse(input.scope),
        ...(input.input ? { input: extensionViewInputSchema.parse(input.input) } : {}),
      }),
    viewRequest: (input) => views.viewRequest(viewRequestInputSchema.parse(input)),
    closeView: (input) => views.closeView(input.instanceId),
    onDynamicViewNotifications: (input) => views.onViewNotifications(input.instanceId),
    onDynamicViewOpenRequests: () => views.onOpenRequests,
    async ackViewOpen(ack) {
      views.ackOpen(ack);
    },
    onDynamicDraftRequests: () => drafts.onRequests,
    async ackDraftRequest(ack) {
      drafts.ack(ack);
    },
    onDynamicNotificationRequests: () => notifications.onRequests,
    async ackNotificationRequest(ack) {
      notifications.ack({
        requestId: ack.requestId,
        result: notificationsShowResultSchema.parse(ack.result),
      });
    },
    onDynamicSelectionSideChatRequests: () => selectionSideChatRelay.onRequests,
    async ackSelectionSideChatRequest(ack) {
      selectionSideChatRelay.ack(ack);
    },
  };
}
