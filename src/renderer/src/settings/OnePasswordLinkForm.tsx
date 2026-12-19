import * as m from "@shared/i18n/messages.generated";
import type {
  OnePasswordFieldSummaryView,
  OnePasswordItemSummaryView,
  OnePasswordVaultView,
} from "@shared/integrations";
import { SECRETS_WORDS, type SecretLinkTargetInput, type SecretsView } from "@shared/secrets";
import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import { Button, Input } from "../design";
import { SettingError } from "./settingRows";

/**
 * Reusable 1Password item picker used in both Settings -> Secrets and the
 * crew's ask-to-keep card (`SecretAskFields`). Supports picking Vault -> Item
 * -> Field by name, or pasting a 1Password secret reference (`op://...`).
 * Never reads or displays any credential value.
 */
export function OnePasswordPicker({
  onPicked,
  disabled,
}: {
  onPicked: (target: SecretLinkTargetInput) => void;
  disabled?: boolean;
}) {
  const [mode, setMode] = useState<"pick" | "ref">("pick");
  // An own account links by pasted reference only: the SDK names an item's fields together
  // with their values, which Infinitary loads only for what is linked. Undefined until read.
  const [ownAccount, setOwnAccount] = useState<boolean | undefined>(undefined);
  const [vaults, setVaults] = useState<OnePasswordVaultView[]>([]);
  const [vaultsLoaded, setVaultsLoaded] = useState(false);
  const [items, setItems] = useState<OnePasswordItemSummaryView[]>([]);
  const [fields, setFields] = useState<OnePasswordFieldSummaryView[]>([]);
  const [vaultId, setVaultId] = useState("");
  const [itemId, setItemId] = useState("");
  const [fieldId, setFieldId] = useState("");
  const [reference, setReference] = useState("");
  const [pickLoading, setPickLoading] = useState(false);
  const [resolving, setResolving] = useState(false);
  const resolveSeqRef = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const vaultSelectId = useId();
  const itemSelectId = useId();
  const fieldSelectId = useId();
  const refInputId = useId();

  useEffect(() => {
    let live = true;
    void window.infinitary.integrations.list().then(
      (view) => {
        if (!live) return;
        const own =
          view.integrations.find((row) => row.kind === "onepassword")?.onepassword?.mode ===
          "desktop";
        setOwnAccount(own);
        if (own) setMode("ref");
      },
      () => {
        if (live) setOwnAccount(false);
      },
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (ownAccount !== false) return;
    let live = true;
    setPickLoading(true);
    setError(null);
    void window.infinitary.integrations.onepassword
      .vaults()
      .then((loadedVaults) => {
        if (!live) return;
        setVaults(loadedVaults);
        setVaultsLoaded(true);
        if (loadedVaults.length === 1) setVaultId(loadedVaults[0]!.id);
      })
      .catch((caught) => {
        if (!live) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (live) setPickLoading(false);
      });
    return () => {
      live = false;
    };
  }, [ownAccount]);

  useEffect(() => {
    if (!vaultId) {
      setItems([]);
      setItemId("");
      setFields([]);
      setFieldId("");
      return;
    }
    let live = true;
    setPickLoading(true);
    setError(null);
    setItemId("");
    setFields([]);
    setFieldId("");
    void window.infinitary.integrations.onepassword
      .items(vaultId)
      .then((loaded) => {
        if (!live) return;
        setItems(loaded);
      })
      .catch((caught) => {
        if (!live) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (live) setPickLoading(false);
      });
    return () => {
      live = false;
    };
  }, [vaultId]);

  useEffect(() => {
    if (!vaultId || !itemId) {
      setFields([]);
      setFieldId("");
      return;
    }
    let live = true;
    setPickLoading(true);
    setError(null);
    setFieldId("");
    void window.infinitary.integrations.onepassword
      .fields(vaultId, itemId)
      .then((loaded) => {
        if (!live) return;
        setFields(loaded.fields);
      })
      .catch((caught) => {
        if (!live) return;
        setError(caught instanceof Error ? caught.message : String(caught));
      })
      .finally(() => {
        if (live) setPickLoading(false);
      });
    return () => {
      live = false;
    };
  }, [vaultId, itemId]);

  useEffect(
    () => () => {
      resolveSeqRef.current += 1;
    },
    [],
  );

  function switchMode(next: "pick" | "ref") {
    resolveSeqRef.current += 1;
    setResolving(false);
    setMode(next);
  }

  function selectField(nextFieldId: string) {
    resolveSeqRef.current += 1;
    setResolving(false);
    setFieldId(nextFieldId);
    const vault = vaults.find((v) => v.id === vaultId);
    const item = items.find((i) => i.id === itemId);
    const field = fields.find((f) => f.id === nextFieldId);
    if (!vault || !item || !field) return;
    onPicked({
      source: "onepassword",
      vaultId: vault.id,
      vaultName: vault.name,
      itemId: item.id,
      itemName: item.title,
      fieldId: field.id,
      fieldName: field.label,
      ...(field.sectionId ? { sectionId: field.sectionId } : {}),
      ...(field.sectionName ? { sectionName: field.sectionName } : {}),
    });
  }

  async function resolvePasted() {
    const trimmed = reference.trim();
    if (!trimmed) return;
    const seq = resolveSeqRef.current + 1;
    resolveSeqRef.current = seq;
    setResolving(true);
    setError(null);
    try {
      const { connection: _ignored, ...resolved } =
        await window.infinitary.integrations.onepassword.resolve(trimmed);
      if (resolveSeqRef.current !== seq) return;
      onPicked({ source: "onepassword", ...resolved });
    } catch (caught) {
      if (resolveSeqRef.current !== seq) return;
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      if (resolveSeqRef.current === seq) setResolving(false);
    }
  }

  const selectStyle = {
    width: "100%",
    padding: "var(--space-2) var(--space-3)",
    borderRadius: "var(--radius-sm)",
    border: "1px solid var(--line-2)",
    background: "var(--bg-1)",
    color: "var(--fg-1)",
    fontSize: "var(--text-sm)",
  };

  return (
    <div
      data-onepassword-picker=""
      style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}
    >
      {ownAccount === true ? null : (
        <div style={{ display: "flex", gap: "var(--space-2)" }}>
          <Button
            type="button"
            size="sm"
            variant={mode === "pick" ? "primary" : "ghost"}
            onClick={() => switchMode("pick")}
            disabled={disabled}
            data-onepassword-mode="pick"
          >
            {m.secretsLinkPickerTab()}
          </Button>
          <Button
            type="button"
            size="sm"
            variant={mode === "ref" ? "primary" : "ghost"}
            onClick={() => switchMode("ref")}
            disabled={disabled}
            data-onepassword-mode="ref"
          >
            {m.secretsLinkReferenceTab()}
          </Button>
        </div>
      )}

      {mode === "pick" ? (
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-2)" }}>
          <label
            htmlFor={vaultSelectId}
            style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
          >
            {m.secretsLinkVault()}
          </label>
          <select
            id={vaultSelectId}
            data-onepassword-vault=""
            value={vaultId}
            onChange={(event) => setVaultId(event.target.value)}
            disabled={disabled || pickLoading || (vaultsLoaded && vaults.length === 0)}
            style={selectStyle}
          >
            <option value="">{m.secretsLinkChooseVault()}</option>
            {vaults.map((vault) => (
              <option key={vault.id} value={vault.id}>
                {vault.name}
              </option>
            ))}
          </select>
          {vaultsLoaded && !pickLoading && !error && vaults.length === 0 ? (
            <span
              data-onepassword-no-vaults=""
              style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
            >
              {m.integrationsOnePasswordNoVaults()}
            </span>
          ) : null}

          {vaultId ? (
            <>
              <label
                htmlFor={itemSelectId}
                style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
              >
                {m.secretsLinkItem()}
              </label>
              <select
                id={itemSelectId}
                data-onepassword-item=""
                value={itemId}
                onChange={(event) => setItemId(event.target.value)}
                disabled={disabled || pickLoading}
                style={selectStyle}
              >
                <option value="">{m.secretsLinkChooseItem()}</option>
                {items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
              </select>
            </>
          ) : null}

          {itemId ? (
            <>
              <label
                htmlFor={fieldSelectId}
                style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
              >
                {m.secretsLinkField()}
              </label>
              <select
                id={fieldSelectId}
                data-onepassword-field=""
                value={fieldId}
                onChange={(event) => selectField(event.target.value)}
                disabled={disabled || pickLoading}
                style={selectStyle}
              >
                <option value="">{m.secretsLinkChooseField()}</option>
                {fields.map((field) => (
                  <option key={field.id} value={field.id}>
                    {field.sectionName ? `${field.sectionName} / ${field.label}` : field.label}
                  </option>
                ))}
              </select>
            </>
          ) : null}
        </div>
      ) : (
        <div style={{ display: "flex", gap: "var(--space-2)", alignItems: "flex-end" }}>
          <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
            <label
              htmlFor={refInputId}
              style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
            >
              {m.secretsLinkReference()}
            </label>
            <Input
              id={refInputId}
              data-onepassword-ref=""
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              placeholder={m.secretsLinkReferencePlaceholder()}
              disabled={disabled || resolving}
            />
          </div>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => void resolvePasted()}
            disabled={disabled || resolving || !reference.trim()}
            data-onepassword-resolve=""
          >
            {m.secretsLinkResolve()}
          </Button>
        </div>
      )}

      {(mode === "pick" ? pickLoading : resolving) ? (
        <span style={{ fontSize: "var(--text-xs)", color: "var(--fg-3)" }}>
          {m.secretsLinkLoading()}
        </span>
      ) : null}
      <SettingError error={error} />
    </div>
  );
}

/** Settings -> Secrets form to link a 1Password item as a live credential. */
export function OnePasswordLinkForm({
  onSaved,
  onCancel,
}: {
  onSaved: (view: SecretsView) => void;
  onCancel: () => void;
}) {
  const [target, setTarget] = useState<SecretLinkTargetInput | null>(null);
  const [label, setLabel] = useState("");
  const [environment, setEnvironment] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const labelId = useId();
  const envId = useId();

  function handlePicked(picked: SecretLinkTargetInput) {
    setTarget(picked);
    setLabel((prev) => (prev.trim() ? prev : picked.itemName));
    setError(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !target || !label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      const next = await window.infinitary.secrets.link({
        label: label.trim(),
        environment: environment.trim(),
        target,
      });
      onSaved(next);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form
      onSubmit={(event) => void submit(event)}
      data-secret-link-form=""
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "var(--space-3)",
        padding: "var(--space-3)",
        borderRadius: "var(--radius-md)",
        border: "1px solid var(--line-2)",
        background: "var(--bg-2)",
      }}
    >
      <OnePasswordPicker onPicked={handlePicked} disabled={busy} />
      {target ? (
        <p
          data-secret-link-resolved=""
          style={{ margin: 0, fontSize: "var(--text-xs)", color: "var(--fg-2)" }}
        >
          {m.secretsLinkResolved({
            vault: target.vaultName,
            item: target.itemName,
            field: target.fieldName,
          })}
        </p>
      ) : null}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "var(--space-2)" }}>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          <label htmlFor={labelId} style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}>
            {SECRETS_WORDS.name}
          </label>
          <Input
            id={labelId}
            data-secret-link-label=""
            value={label}
            onChange={(event) => setLabel(event.target.value)}
            disabled={busy}
            required
          />
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: "var(--space-1)" }}>
          <label htmlFor={envId} style={{ fontSize: "var(--text-xs)", color: "var(--fg-2)" }}>
            {SECRETS_WORDS.place}
          </label>
          <Input
            id={envId}
            data-secret-link-env=""
            value={environment}
            onChange={(event) => setEnvironment(event.target.value)}
            disabled={busy}
          />
        </div>
      </div>
      <SettingError error={error} />
      <div style={{ display: "flex", gap: "var(--space-2)", justifyContent: "flex-end" }}>
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={busy}>
          {m.integrationsOnePasswordCancel()}
        </Button>
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={busy || !target || !label.trim()}
          data-secret-link-save=""
        >
          {m.secretsLinkSave()}
        </Button>
      </div>
    </form>
  );
}
