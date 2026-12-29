/**
 * WeCom's form logic: the BotID / Secret pair plus an optional private-deployment gateway —
 * the same shape as QQ's App ID / Secret, with the gateway field Feishu's domain slot maps
 * onto. Pure, unit-tested without a DOM.
 */
import type {
  WeComBindingInfo,
  WeComBindingPutRequest,
  WeComTestRequest,
} from "@prismshadow/penguin-library-messaging/vocabulary";
import type { MessagingDeliveryFields, MessagingFormErrors } from "../channel-form";

export interface WeComFormFields extends MessagingDeliveryFields {
  botId: string;
  /** Always starts empty; a non-empty value replaces the stored secret on save. */
  secret: string;
  /** Private-deployment gateway; blank keeps the official host (or the stored override). */
  wsUrl: string;
  /** The stored-secret clear checkbox (models idiom): applied on save, a typed secret wins over it. */
  clearSecret: boolean;
}

export function emptyWeComFields(): WeComFormFields {
  return {
    botId: "",
    secret: "",
    wsUrl: "",
    clearSecret: false,
    linePerMessage: false,
    finalReplyOnly: false,
    renderMarkdown: true,
  };
}

/** The gateway is not projected into the binding info, so a stored one loads back from nothing. */
export function loadWeComFields(info: WeComBindingInfo): WeComFormFields {
  return {
    botId: info.botId,
    secret: "",
    wsUrl: "",
    clearSecret: false,
    linePerMessage: info.linePerMessage,
    finalReplyOnly: info.finalReplyOnly,
    renderMarkdown: info.renderMarkdown,
  };
}

export function wecomToPut(
  fields: WeComFormFields,
  hasStoredSecret: boolean,
): { ok: true; body: WeComBindingPutRequest } | { ok: false; errors: MessagingFormErrors } {
  const errors: MessagingFormErrors = {};
  const botId = fields.botId.trim();
  if (botId === "") errors.botId = "required";
  const secret = fields.secret.trim();
  const clearing = secret === "" && fields.clearSecret && hasStoredSecret;
  if (secret === "" && !hasStoredSecret) errors.secret = "required";
  if (Object.keys(errors).length > 0) return { ok: false, errors };
  // A typed gateway always rides along (blank clears a stored override); an omitted or
  // untouched field is omitted, and the server then carries the stored value forward.
  const wsUrl = fields.wsUrl.trim();
  return {
    ok: true,
    body: {
      botId,
      ...(secret !== "" ? { secret } : {}),
      ...(wsUrl !== "" ? { wsUrl } : {}),
      ...(clearing ? { clearSecret: true } : {}),
      // Always sent, for the same reason as the other channels': an omitted flag means "keep".
      linePerMessage: fields.linePerMessage,
      finalReplyOnly: fields.finalReplyOnly,
      renderMarkdown: fields.renderMarkdown,
    },
  };
}

export function wecomToTest(fields: WeComFormFields): WeComTestRequest {
  const botId = fields.botId.trim();
  const secret = fields.secret.trim();
  return {
    ...(botId !== "" ? { botId } : {}),
    ...(secret !== "" ? { secret } : {}),
  };
}

export function wecomDirty(fields: WeComFormFields, baseline: WeComFormFields): boolean {
  return (
    fields.botId !== baseline.botId ||
    fields.secret.trim() !== "" ||
    fields.wsUrl.trim() !== "" ||
    fields.clearSecret ||
    fields.linePerMessage !== baseline.linePerMessage ||
    fields.finalReplyOnly !== baseline.finalReplyOnly ||
    fields.renderMarkdown !== baseline.renderMarkdown
  );
}

/** A draft needs both halves of the credential pair. */
export function wecomTestable(fields: WeComFormFields, secretConfigured: boolean): boolean {
  return (fields.botId.trim() !== "" && fields.secret.trim() !== "") || secretConfigured;
}
