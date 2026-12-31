/**
 * DingTalk's form logic: the AppKey / AppSecret pair from the open platform's robot page —
 * the same two-field shape as WeCom, with no gateway override (the Stream endpoint is fixed).
 * Pure, unit-tested without a DOM.
 */
import type {
  DingtalkBindingInfo,
  DingtalkBindingPutRequest,
  DingtalkTestRequest,
} from "@prismshadow/penguin-library-messaging/vocabulary";
import type { MessagingDeliveryFields, MessagingFormErrors } from "../channel-form";

export interface DingtalkFormFields extends MessagingDeliveryFields {
  appKey: string;
  /** Always starts empty; a non-empty value replaces the stored secret on save. */
  appSecret: string;
  /** The stored-secret clear checkbox (models idiom): applied on save, a typed secret wins over it. */
  clearSecret: boolean;
}

export function emptyDingtalkFields(): DingtalkFormFields {
  return {
    appKey: "",
    appSecret: "",
    clearSecret: false,
    linePerMessage: false,
    finalReplyOnly: false,
    renderMarkdown: true,
  };
}

/** Nothing is projected into the binding info beyond the pair, so the form loads from that alone. */
export function loadDingtalkFields(info: DingtalkBindingInfo): DingtalkFormFields {
  return {
    appKey: info.appKey,
    appSecret: "",
    clearSecret: false,
    linePerMessage: info.linePerMessage,
    finalReplyOnly: info.finalReplyOnly,
    renderMarkdown: info.renderMarkdown,
  };
}

export function dingtalkToPut(
  fields: DingtalkFormFields,
  hasStoredSecret: boolean,
): { ok: true; body: DingtalkBindingPutRequest } | { ok: false; errors: MessagingFormErrors } {
  const errors: MessagingFormErrors = {};
  const appKey = fields.appKey.trim();
  if (appKey === "") errors.appKey = "required";
  const secret = fields.appSecret.trim();
  const clearing = secret === "" && fields.clearSecret && hasStoredSecret;
  if (secret === "" && !hasStoredSecret) errors.appSecret = "required";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return {
    ok: true,
    body: {
      appKey,
      ...(secret !== "" ? { appSecret: secret } : {}),
      ...(clearing ? { clearSecret: true } : {}),
      // Always sent, for the same reason as the other channels': an omitted flag means "keep".
      linePerMessage: fields.linePerMessage,
      finalReplyOnly: fields.finalReplyOnly,
      renderMarkdown: fields.renderMarkdown,
    },
  };
}

export function dingtalkToTest(fields: DingtalkFormFields): DingtalkTestRequest {
  const appKey = fields.appKey.trim();
  const appSecret = fields.appSecret.trim();
  return {
    ...(appKey !== "" ? { appKey } : {}),
    ...(appSecret !== "" ? { appSecret } : {}),
  };
}

export function dingtalkDirty(fields: DingtalkFormFields, baseline: DingtalkFormFields): boolean {
  return (
    fields.appKey !== baseline.appKey ||
    fields.appSecret.trim() !== "" ||
    fields.clearSecret ||
    fields.linePerMessage !== baseline.linePerMessage ||
    fields.finalReplyOnly !== baseline.finalReplyOnly ||
    fields.renderMarkdown !== baseline.renderMarkdown
  );
}

/** A draft needs both halves of the credential pair. */
export function dingtalkTestable(fields: DingtalkFormFields, secretConfigured: boolean): boolean {
  return (fields.appKey.trim() !== "" && fields.appSecret.trim() !== "") || secretConfigured;
}
