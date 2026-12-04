import type { ConversationAiConfig } from "@solvemate/contracts";
import { localRequest } from "../storage/local-client";

export interface ServicePlan {
  selection: ConversationAiConfig;
  change: {
    fromConnectionId: string;
    fromSessionId: string;
    toConnectionId: string;
  } | null;
  needsConfirmation: boolean;
  fromName: string;
  toName: string;
}

/** 选择时与发送前使用本机同一个判断，不从界面配置猜测原生会话归属。 */
export async function servicePlan(
  conversationId: string,
  selection?: ConversationAiConfig,
  confirmation?: ServicePlan,
): Promise<ServicePlan> {
  return (
    await localRequest(
      `/send-queue/${encodeURIComponent(conversationId)}/service-plan`,
      {
        method: "POST",
        body: JSON.stringify({
          selection,
          confirmation: confirmation
            ? { selection: confirmation.selection, change: confirmation.change }
            : undefined,
        }),
      },
    )
  ).json();
}
