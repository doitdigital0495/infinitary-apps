import type { IntegrationKind, IntegrationNotice } from "@shared/integrations";
import { useEffect, useId, useRef } from "react";
import { Button } from "../design";

/**
 * A kind's notice before its sign-in (INF-949; design skill
 * `components/integrations/IntegrationRow`): what it uses and where it
 * goes, then Accept, which starts the sign-in, beside Cancel, which asks
 * nothing. It takes the focus when it opens, so it is read from the top
 * and Tab reaches Accept; it never closes by itself.
 */
export function IntegrationNoticeAside({
  kind,
  notice,
  there,
  onAccept,
  onCancel,
}: {
  kind: IntegrationKind;
  notice: IntegrationNotice;
  /**
   * On a computer that controls a first mate too old to take this sign-in
   * from here: the update it needs, in place of the accept.
   */
  there?: string;
  onAccept: () => void;
  onCancel: () => void;
}) {
  const ids = useId();
  const box = useRef<HTMLElement>(null);
  useEffect(() => {
    box.current?.focus();
  }, []);
  return (
    <div className="fm-connect-aside fm-forges-aside">
      <section
        ref={box}
        tabIndex={-1}
        className="fm-integrations-notice"
        data-integration-notice={kind}
        aria-labelledby={`${ids}-title`}
      >
        <div id={`${ids}-title`} className="fm-integrations-notice-title">
          {notice.title}
        </div>
        <p className="fm-integrations-notice-lead">{notice.lead}</p>
        {there && (
          <p className="fm-integrations-notice-lead" data-integration-notice-there="">
            {there}
          </p>
        )}
        {notice.groups.map((group, index) => (
          <div key={group.heading} className="fm-integrations-notice-group">
            <div id={`${ids}-${index}`} className="fm-integrations-notice-head">
              {group.heading}
            </div>
            <ul aria-labelledby={`${ids}-${index}`}>
              {group.items.map((item) => (
                <li key={item.text}>
                  {item.name && <span className="fm-integrations-notice-name">{item.name}</span>}
                  {item.text}
                </li>
              ))}
            </ul>
          </div>
        ))}
        <p className="fm-integrations-notice-closing">{notice.closing}</p>
        <div className="fm-forges-aside-actions">
          <Button variant="primary" size="sm" onClick={onAccept} disabled={there !== undefined}>
            {notice.accept}
          </Button>
          <Button variant="ghost" size="sm" onClick={onCancel}>
            {notice.cancel}
          </Button>
        </div>
      </section>
    </div>
  );
}
