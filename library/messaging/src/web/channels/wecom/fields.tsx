/**
 * WeCom's credential section: the BotID / Secret pair from the智能机器人 console, the
 * private-deployment gateway under them, and the stored-secret row. No scan block — this
 * channel's credentials are copied out of a console like QQ's, not paired from a phone.
 */
import { Input, PasswordInput } from "@prismshadow/penguin-ui";
import { S } from "@prismshadow/penguin-web/internal";
import type { ChannelFieldsProps } from "../channel-form";
import { CornerLinkedField, ExternalLink, StoredSecretRow, errorText } from "../fields-kit";
import type { WeComFormFields } from "./form";

/** Where the credential pair is issued: the intelligent-bot long-connection document. */
const CREDENTIAL_SOURCE = "https://developer.work.weixin.qq.com/document/path/101463";

export function WeComFields({
  fields,
  patch,
  facts,
  errors,
  readOnly,
}: ChannelFieldsProps<WeComFormFields>) {
  return (
    <>
      <CornerLinkedField
        label={S.wecom.botId}
        required
        link={<ExternalLink href={CREDENTIAL_SOURCE} label={S.messaging.console} />}
      >
        <Input
          size="sm"
          disabled={readOnly}
          aria-label={S.wecom.botId}
          error={errorText(errors.botId)}
          value={fields.botId}
          onChange={(e) => patch({ botId: e.target.value })}
          className="font-mono"
          placeholder="wb_xxxxxxxxxxxxxxxx"
          autoComplete="off"
        />
      </CornerLinkedField>
      <PasswordInput
        size="sm"
        disabled={readOnly}
        label={S.wecom.secret}
        {...(facts.secretConfigured ? { placeholder: S.wecom.secretKeepHint } : { required: true })}
        error={errorText(errors.secret)}
        value={fields.secret}
        onChange={(e) => patch({ secret: e.target.value, clearSecret: false })}
        autoComplete="off"
      />
      <label className="mb-1 block text-xs text-gray-500 dark:text-gray-400">{S.wecom.wsUrl}</label>
      <Input
        size="sm"
        disabled={readOnly}
        aria-label={S.wecom.wsUrl}
        value={fields.wsUrl}
        onChange={(e) => patch({ wsUrl: e.target.value })}
        className="font-mono"
        placeholder="wss://openws.work.weixin.qq.com"
        autoComplete="off"
      />
      <p className="text-xs text-gray-400 dark:text-gray-500">{S.wecom.wsUrlHint}</p>
      {facts.secretMasked !== null && fields.secret === "" && (
        <StoredSecretRow
          masked={facts.secretMasked}
          clearLabel={S.wecom.clearSecret}
          checked={fields.clearSecret}
          enabled={facts.enabled}
          readOnly={readOnly}
          onChange={(checked) => patch({ clearSecret: checked })}
        />
      )}
    </>
  );
}
