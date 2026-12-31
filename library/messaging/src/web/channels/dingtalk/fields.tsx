/**
 * DingTalk's credential section: the AppKey / AppSecret pair from the open platform's robot
 * page, and the stored-secret row. No scan block — like QQ and WeCom, this channel's credentials
 * are copied out of a developer console rather than paired from a phone.
 */
import { Input, PasswordInput } from "@prismshadow/penguin-ui";
import { S } from "@prismshadow/penguin-web/internal";
import type { ChannelFieldsProps } from "../channel-form";
import { CornerLinkedField, ExternalLink, StoredSecretRow, errorText } from "../fields-kit";
import type { DingtalkFormFields } from "./form";

/** Where the credential pair is issued: the Stream-mode access guide's robot setup. */
const CREDENTIAL_SOURCE =
  "https://open.dingtalk.com/document/direction/stream-mode-protocol-access-description";

export function DingtalkFields({
  fields,
  patch,
  facts,
  errors,
  readOnly,
}: ChannelFieldsProps<DingtalkFormFields>) {
  return (
    <>
      <CornerLinkedField
        label={S.dingtalk.appKey}
        required
        link={<ExternalLink href={CREDENTIAL_SOURCE} label={S.messaging.console} />}
      >
        <Input
          size="sm"
          disabled={readOnly}
          aria-label={S.dingtalk.appKey}
          error={errorText(errors.appKey)}
          value={fields.appKey}
          onChange={(e) => patch({ appKey: e.target.value })}
          className="font-mono"
          placeholder="dingoaaaaaaaaaaaa"
          autoComplete="off"
        />
      </CornerLinkedField>
      <PasswordInput
        size="sm"
        disabled={readOnly}
        label={S.dingtalk.appSecret}
        {...(facts.secretConfigured
          ? { placeholder: S.dingtalk.secretKeepHint }
          : { required: true })}
        error={errorText(errors.appSecret)}
        value={fields.appSecret}
        onChange={(e) => patch({ appSecret: e.target.value, clearSecret: false })}
        autoComplete="off"
      />
      {facts.secretMasked !== null && fields.appSecret === "" && (
        <StoredSecretRow
          masked={facts.secretMasked}
          clearLabel={S.dingtalk.clearSecret}
          checked={fields.clearSecret}
          enabled={facts.enabled}
          readOnly={readOnly}
          onChange={(checked) => patch({ clearSecret: checked })}
        />
      )}
    </>
  );
}
