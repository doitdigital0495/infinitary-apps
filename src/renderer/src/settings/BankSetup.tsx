import {
  type BankAppPrepareResponse,
  type BankAspsp,
  type BankLinkStartResponse,
  type BankPsuType,
  ENABLE_BANKING_CONTROL_PANEL_URL,
} from "@shared/bank";
import { formatDate } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import type { IntegrationsView, IntegrationView } from "@shared/integrations";
import { type FormEvent, useCallback, useEffect, useId, useRef, useState } from "react";
import { useCopyCode } from "../accounts/CopyCode";
import { Button, Input } from "../design";
import { messageOf } from "./automationParts";

/**
 * Setting up Enable Banking and linking a read-only bank account
 * (docs/integrations.md, "Banks"):
 * 1. Prepare generates the 2048-bit RSA key inside Secrets as a hidden entry
 *    and shows only the public X.509 certificate and redirect address to
 *    register in Enable Banking's Control Panel, then takes the Application ID.
 * 2. Pick a Dutch bank from `/aspsps?country=NL` and personal or business type.
 * 3. Open the bank's authorization page in the person's browser (works on the
 *    home computer and on another computer controlling it), then paste the
 *    final callback address to finish linking.
 */

type BankStep = "app" | "pick" | "paste";

export function bankConsentNotice(integration: IntegrationView): string | null {
  if (integration.kind !== "bank" || !integration.bank) return null;
  if (integration.health === "needs_reauth") return null;
  if (integration.bank.renewingSoon && integration.bank.validUntil !== null) {
    return m.integrationsBankConsentEnding({
      date: formatDate(integration.bank.validUntil, { dateStyle: "medium" }),
    });
  }
  if (integration.bank.renewingSoon && integration.bank.maxValidUntil != null) {
    return m.integrationsBankConsentCutoffEnding({
      date: formatDate(integration.bank.maxValidUntil, { dateStyle: "medium" }),
    });
  }
  if (integration.bank.validUntil === null) return m.integrationsBankConsentUnknown();
  return null;
}

export function BankSetup({
  appKept,
  renew,
  onLinked,
  onAppSaved,
  onCancel,
}: {
  /** Whether an Enable Banking Application ID is already saved on the home. */
  appKept: boolean;
  /** When renewing an existing bank row, start its authorization link directly. */
  renew?: IntegrationView | undefined;
  onLinked: (id: string, view: IntegrationsView) => void;
  onAppSaved: (view: IntegrationsView) => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const box = useRef<HTMLElement>(null);
  const [step, setStep] = useState<BankStep>(renew ? "paste" : appKept ? "pick" : "app");
  const [prepared, setPrepared] = useState<BankAppPrepareResponse | null>(null);
  const [appId, setAppId] = useState("");
  const [banks, setBanks] = useState<BankAspsp[]>([]);
  const [filter, setFilter] = useState("");
  const [selectedBank, setSelectedBank] = useState("");
  const [psuType, setPsuType] = useState<BankPsuType>("personal");
  const [link, setLink] = useState<BankLinkStartResponse | null>(null);
  const [callbackAddress, setCallbackAddress] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [openFailedUrl, setOpenFailedUrl] = useState<string | null>(null);
  const [renewAttempt, setRenewAttempt] = useState(0);

  const copyCert = useCopyCode(prepared?.certificate ?? "", true);
  const copyRedirect = useCopyCode(prepared?.redirectUrl ?? "", true);

  const openUrl = useCallback(async (url: string) => {
    setOpenFailedUrl(null);
    try {
      const res = await window.infinitary.app.openExternal(url);
      if (!res?.ok) setOpenFailedUrl(url);
    } catch {
      setOpenFailedUrl(url);
    }
  }, []);

  const downloadCert = () => {
    if (!prepared?.certificate) return;
    const blob = new Blob([prepared.certificate], { type: "application/x-pem-file" });
    const href = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = href;
    anchor.download = "enable-banking-public-cert.pem";
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(href), 1000);
  };

  useEffect(() => {
    if (step) box.current?.focus();
  }, [step]);

  // Step 1: prepare RSA key inside Secrets and load public cert + redirect URL.
  useEffect(() => {
    if (step !== "app") return;
    let live = true;
    setBusy(true);
    setProblem("");
    void window.infinitary.integrations.bank
      .prepare()
      .then((res) => {
        if (!live) return;
        setPrepared(res);
        if (res.appId) setAppId(res.appId);
      })
      .catch((caught) => {
        if (live) setProblem(messageOf(caught));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [step]);

  // Step 2: load Dutch banks from /aspsps?country=NL.
  useEffect(() => {
    if (step !== "pick") return;
    let live = true;
    setBusy(true);
    setProblem("");
    void window.infinitary.integrations.bank
      .aspsps("NL")
      .then(({ banks: list }) => {
        if (!live) return;
        setBanks(list);
        const first = list[0];
        if (first) {
          setSelectedBank((cur) => (list.some((b) => b.name === cur) ? cur : first.name));
          setPsuType((cur) =>
            first.psuTypes.includes(cur) ? cur : (first.psuTypes[0] ?? "personal"),
          );
        }
      })
      .catch((caught) => {
        if (live) setProblem(messageOf(caught));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [step]);

  const renewId = renew?.id;
  const renewBank = renew?.bank?.bank;
  const renewCountry = renew?.bank?.country;
  const renewPsuType = renew?.bank?.psuType;

  // Renewal mode: start link only when renew row identity or explicit restart changes,
  // never on incoming IntegrationsView pushes.
  useEffect(() => {
    void renewAttempt;
    if (!renewId || !renewBank || !renewCountry || !renewPsuType) return;
    let live = true;
    setBusy(true);
    setProblem("");
    void window.infinitary.integrations.bank
      .linkStart({
        bank: renewBank,
        country: renewCountry,
        psuType: renewPsuType,
        rowId: renewId,
      })
      .then((started) => {
        if (!live) return;
        setLink(started);
        void openUrl(started.url);
      })
      .catch((caught) => {
        if (live) setProblem(messageOf(caught));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [renewId, renewBank, renewCountry, renewPsuType, renewAttempt, openUrl]);

  const filteredBanks = filter.trim()
    ? banks.filter((b) => b.name.toLowerCase().includes(filter.trim().toLowerCase()))
    : banks;
  const currentBank =
    filteredBanks.find((b) => b.name === selectedBank) ?? filteredBanks[0] ?? null;

  useEffect(() => {
    if (!currentBank) return;
    if (!currentBank.psuTypes.includes(psuType)) {
      setPsuType(currentBank.psuTypes[0] ?? "personal");
    }
  }, [currentBank, psuType]);

  const saveApp = async (event: FormEvent) => {
    event.preventDefault();
    if (!appId.trim() || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const next = await window.infinitary.integrations.bank.saveApp({
        appId: appId.trim(),
        ...(prepared?.redirectUrl ? { redirectUrl: prepared.redirectUrl } : {}),
      });
      onAppSaved(next);
      setStep("pick");
    } catch (caught) {
      setProblem(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const startLink = async (event: FormEvent) => {
    event.preventDefault();
    if (!currentBank || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const started = await window.infinitary.integrations.bank.linkStart({
        bank: currentBank.name,
        country: currentBank.country,
        psuType,
      });
      setLink(started);
      setStep("paste");
      void openUrl(started.url);
    } catch (caught) {
      setProblem(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const finishLink = async (event: FormEvent) => {
    event.preventDefault();
    if (!link || !callbackAddress.trim() || busy) return;
    setBusy(true);
    setProblem("");
    try {
      const { id, view } = await window.infinitary.integrations.bank.linkFinish({
        linkId: link.linkId,
        address: callbackAddress.trim(),
      });
      setCallbackAddress("");
      onLinked(id, view);
    } catch (caught) {
      setProblem(messageOf(caught));
    } finally {
      setBusy(false);
    }
  };

  const restartLink = () => {
    if (link) {
      void window.infinitary.integrations.bank
        .linkCancel({ linkId: link.linkId })
        .catch(() => undefined);
    }
    setLink(null);
    setCallbackAddress("");
    setProblem("");
    setOpenFailedUrl(null);
    if (renew) {
      setRenewAttempt((n) => n + 1);
    } else {
      setStep("pick");
    }
  };

  const cancel = () => {
    if (link) {
      void window.infinitary.integrations.bank
        .linkCancel({ linkId: link.linkId })
        .catch(() => undefined);
    }
    onCancel();
  };

  return (
    <div className="fm-connect-aside fm-forges-aside">
      <section
        ref={box}
        tabIndex={-1}
        className="fm-integrations-notice"
        data-integration-setup="bank"
        data-bank-step={step}
        aria-labelledby={`${ids}-title`}
      >
        <div id={`${ids}-title`} className="fm-integrations-notice-title">
          {renew
            ? m.integrationsBankRenewTitle({ bank: renew.name })
            : step === "app"
              ? m.integrationsBankSetupTitle()
              : step === "pick"
                ? m.integrationsBankPickTitle()
                : m.integrationsBankPasteTitle()}
        </div>

        {step === "app" && (
          <form onSubmit={(event) => void saveApp(event)}>
            <p className="fm-integrations-notice-lead">{m.integrationsBankSetupLead()}</p>
            <ol className="fm-integrations-setup-steps">
              <li>
                <p>{m.integrationsBankSetupStepPanel()}</p>
                <div className="fm-forges-aside-actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => void openUrl(ENABLE_BANKING_CONTROL_PANEL_URL)}
                  >
                    {m.integrationsBankOpenPanel()}
                  </Button>
                </div>
              </li>
              <li>
                <p>{m.integrationsBankSetupStepRedirect()}</p>
                {prepared && (
                  <div className="fm-integrations-door-line">
                    <code data-bank-redirect="">{prepared.redirectUrl}</code>
                    <span>
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => void copyRedirect.copy()}
                      >
                        {m.integrationsBankCopyRedirect()}
                      </Button>
                      {copyRedirect.status}
                    </span>
                  </div>
                )}
              </li>
              <li>
                <p>{m.integrationsBankSetupStepCert()}</p>
                {prepared && (
                  <div className="fm-forges-aside-actions">
                    <Button variant="secondary" size="sm" onClick={downloadCert}>
                      {m.integrationsBankDownloadCert()}
                    </Button>
                    <Button
                      variant="secondary"
                      size="sm"
                      data-bank-copy-cert=""
                      onClick={() => void copyCert.copy()}
                    >
                      {m.integrationsBankCopyCert()}
                    </Button>
                    {copyCert.status}
                  </div>
                )}
              </li>
              <li>
                <p>{m.integrationsBankSetupStepActivate()}</p>
              </li>
              <li>
                <div className="fm-forges-field">
                  <label htmlFor={`${ids}-app-id`}>{m.integrationsBankAppIdLabel()}</label>
                  <Input
                    id={`${ids}-app-id`}
                    mono
                    value={appId}
                    disabled={busy}
                    // i18n-exempt: UUID format example
                    placeholder="00000000-0000-0000-0000-000000000000"
                    onChange={(event) => setAppId(event.target.value)}
                  />
                </div>
              </li>
            </ol>
            {openFailedUrl && (
              <div className="fm-forges-error" role="alert" data-bank-open-error="">
                <p>{m.integrationsBankOpenFailed()}</p>
                <code>{openFailedUrl}</code>
              </div>
            )}
            {problem && (
              <p className="fm-forges-error" role="alert" data-bank-error="">
                {problem}
              </p>
            )}
            <div className="fm-forges-aside-actions">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={busy || !prepared || !appId.trim()}
                pending={busy}
              >
                {m.integrationsBankSaveApp()}
              </Button>
              <Button variant="ghost" size="sm" onClick={cancel}>
                {m.integrationsSignInCancel()}
              </Button>
            </div>
          </form>
        )}

        {step === "pick" && (
          <form onSubmit={(event) => void startLink(event)}>
            <p className="fm-integrations-notice-lead">{m.integrationsBankPickLead()}</p>
            <div className="fm-forges-field">
              <label htmlFor={`${ids}-filter`}>{m.integrationsBankFilterLabel()}</label>
              <Input
                id={`${ids}-filter`}
                value={filter}
                disabled={busy}
                placeholder={m.integrationsBankFilterPlaceholder()}
                onChange={(event) => setFilter(event.target.value)}
              />
            </div>
            <div className="fm-forges-field" style={{ marginTop: 8 }}>
              <label htmlFor={`${ids}-bank`}>{m.integrationsBankSelectLabel()}</label>
              <select
                id={`${ids}-bank`}
                data-bank-select=""
                value={currentBank?.name ?? ""}
                disabled={busy || filteredBanks.length === 0}
                onChange={(event) => setSelectedBank(event.target.value)}
              >
                {filteredBanks.map((bank) => (
                  <option key={`${bank.country}:${bank.name}`} value={bank.name}>
                    {bank.name}
                  </option>
                ))}
              </select>
            </div>
            {currentBank && (
              <div className="fm-forges-field" style={{ marginTop: 8 }}>
                <label htmlFor={`${ids}-type`}>{m.integrationsBankTypeLabel()}</label>
                <select
                  id={`${ids}-type`}
                  data-bank-psu-type=""
                  value={psuType}
                  disabled={busy}
                  onChange={(event) => setPsuType(event.target.value as BankPsuType)}
                >
                  {currentBank.psuTypes.map((t) => (
                    <option key={t} value={t}>
                      {t === "business"
                        ? m.integrationsBankTypeBusiness()
                        : m.integrationsBankTypePersonal()}
                    </option>
                  ))}
                </select>
              </div>
            )}
            {problem && (
              <p className="fm-forges-error" role="alert" data-bank-error="">
                {problem}
              </p>
            )}
            <div className="fm-forges-aside-actions">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={busy || !currentBank}
                pending={busy}
              >
                {m.integrationsBankContinue()}
              </Button>
              <Button variant="secondary" size="sm" onClick={() => setStep("app")}>
                {m.integrationsBankEditApp()}
              </Button>
              <Button variant="ghost" size="sm" onClick={cancel}>
                {m.integrationsSignInCancel()}
              </Button>
            </div>
          </form>
        )}

        {step === "paste" && (
          <form onSubmit={(event) => void finishLink(event)}>
            <p className="fm-integrations-notice-lead">{m.integrationsBankPasteLead()}</p>
            <div className="fm-forges-field">
              <label htmlFor={`${ids}-callback`}>{m.integrationsBankPasteLabel()}</label>
              <Input
                id={`${ids}-callback`}
                mono
                value={callbackAddress}
                disabled={busy}
                placeholder={link?.redirectUrl ?? ""}
                onChange={(event) => setCallbackAddress(event.target.value)}
              />
            </div>
            {openFailedUrl && (
              <div className="fm-forges-error" role="alert" data-bank-open-error="">
                <p>{m.integrationsBankOpenFailed()}</p>
                <code>{openFailedUrl}</code>
              </div>
            )}
            {problem && (
              <p className="fm-forges-error" role="alert" data-bank-error="">
                {problem}
              </p>
            )}
            <div className="fm-forges-aside-actions">
              <Button
                type="submit"
                variant="primary"
                size="sm"
                disabled={busy || !link || !callbackAddress.trim()}
                pending={busy}
              >
                {m.integrationsBankFinish()}
              </Button>
              {link && (
                <Button variant="secondary" size="sm" onClick={() => void openUrl(link.url)}>
                  {m.integrationsBankOpenAgain()}
                </Button>
              )}
              <Button variant="secondary" size="sm" onClick={restartLink}>
                {m.integrationsBankStartAgain()}
              </Button>
              <Button variant="ghost" size="sm" onClick={cancel}>
                {m.integrationsSignInCancel()}
              </Button>
            </div>
          </form>
        )}
      </section>
    </div>
  );
}
