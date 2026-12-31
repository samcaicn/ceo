/** The DingTalk (钉钉 Stream 模式) channel, as the binding editor shows it. */
import type {
  DingtalkBindingInfo,
  DingtalkBindingPutRequest,
  DingtalkTestRequest,
} from "@prismshadow/penguin-library-messaging/vocabulary";
import * as api from "@prismshadow/penguin-web/internal";
import { S } from "@prismshadow/penguin-web/internal";
import { plainTestOutcome, type MessagingChannelForm } from "../channel-form";
import { DingtalkFields } from "./fields";
import {
  dingtalkDirty,
  dingtalkTestable,
  dingtalkToPut,
  dingtalkToTest,
  emptyDingtalkFields,
  loadDingtalkFields,
  type DingtalkFormFields,
} from "./form";

export const dingtalkForm: MessagingChannelForm<
  DingtalkFormFields,
  DingtalkBindingInfo,
  DingtalkBindingPutRequest,
  DingtalkTestRequest
> = {
  empty: emptyDingtalkFields,
  load: loadDingtalkFields,
  toPut: dingtalkToPut,
  toTest: dingtalkToTest,
  dirty: dingtalkDirty,
  testable: dingtalkTestable,
  accountId: (info) => info.appKey,
  secretMasked: (info) => info.appSecretMasked,
  put: (sessionId, body) => api.putDingtalkBinding(sessionId, body),
  test: async (sessionId, body) => plainTestOutcome(await api.testDingtalkBinding(sessionId, body)),
  // No scan on this channel: the credentials are copied out of the developer console.
  enableFocus: "credential",
  Fields: DingtalkFields,
  copy: () => S.dingtalk,
  renderMarkdownHelp: () => S.messaging.renderMarkdownHelpDingtalk,
  troubles: () => [S.messaging.troubleDingtalkReconnect],
  tutorial: "https://open.dingtalk.com/document/direction/stream-mode-protocol-access-description",
};
