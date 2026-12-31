/** The WeCom (企业微信智能机器人) channel, as the binding editor shows it. */
import type {
  WeComBindingInfo,
  WeComBindingPutRequest,
  WeComTestRequest,
} from "@prismshadow/penguin-library-messaging/vocabulary";
import * as api from "@prismshadow/penguin-web/internal";
import { S } from "@prismshadow/penguin-web/internal";
import { plainTestOutcome, type MessagingChannelForm } from "../channel-form";
import { WeComFields } from "./fields";
import {
  emptyWeComFields,
  loadWeComFields,
  wecomDirty,
  wecomTestable,
  wecomToPut,
  wecomToTest,
  type WeComFormFields,
} from "./form";

export const wecomForm: MessagingChannelForm<
  WeComFormFields,
  WeComBindingInfo,
  WeComBindingPutRequest,
  WeComTestRequest
> = {
  empty: emptyWeComFields,
  load: loadWeComFields,
  toPut: wecomToPut,
  toTest: wecomToTest,
  dirty: wecomDirty,
  testable: wecomTestable,
  accountId: (info) => info.botId,
  secretMasked: (info) => info.secretMasked,
  put: (sessionId, body) => api.putWecomBinding(sessionId, body),
  test: async (sessionId, body) => plainTestOutcome(await api.testWecomBinding(sessionId, body)),
  // No scan on this channel: the credentials are copied out of the developer console.
  enableFocus: "credential",
  Fields: WeComFields,
  copy: () => S.wecom,
  renderMarkdownHelp: () => S.messaging.renderMarkdownHelpWeCom,
  troubles: () => [S.messaging.troubleWecomReconnect],
  tutorial: "https://developer.work.weixin.qq.com/document/path/101463",
};
