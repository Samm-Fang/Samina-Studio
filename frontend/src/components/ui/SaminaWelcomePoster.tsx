import { useEffect, useId, useRef } from "react";
import { useI18n } from "../../i18n/context";
import Button from "./Button";
import CloseButton from "./CloseButton";
import garnet from "../../../../electron/assets/splash/art-garnet.png";
import splitPaper from "../../../../electron/assets/splash/art-bg-split.jpg";
import "./SaminaWelcomePoster.css";

const features = [
  ["samina_welcome_plate", "samina_welcome_plate_detail"],
  ["samina_welcome_edit", "samina_welcome_edit_detail"],
  ["samina_welcome_color", "samina_welcome_color_detail"],
] as const;

export default function SaminaWelcomePoster({ onClose }: { onClose: () => void }) {
  const { t } = useI18n();
  const poster = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const intro = useId();
  useEffect(() => {
    const element = poster.current;
    if (!element) return;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    headingRef.current?.focus({ preventScroll: true });
    return () => {
      if (typeof element.close === "function") element.close();
      else element.removeAttribute("open");
    };
  }, []);

  return (
    <dialog
      ref={poster}
      className="samina-welcome"
      aria-modal="true"
      aria-labelledby={heading}
      aria-describedby={intro}
      onCancel={(event) => { event.preventDefault(); onClose(); }}
    >
      <div className="samina-welcome-cover">
        <img className="samina-welcome-paper" src={splitPaper} alt="" />
        <div className="samina-welcome-art" aria-hidden="true">
          <img className="samina-welcome-garnet" src={garnet} alt="" />
        </div>
        <div className="samina-welcome-cover-copy">
          <p className="samina-welcome-eyebrow">{t("samina_welcome_origin")}</p>
          <h2 id={heading} ref={headingRef} tabIndex={-1} className="samina-welcome-title">{t("samina_welcome_wordmark_first")}{" "}<span>{t("samina_welcome_wordmark_last")}</span></h2>
          <p className="samina-welcome-deck">{t("samina_welcome_deck")}</p>
        </div>
        <div className="samina-welcome-close">
          <CloseButton label={t("samina_welcome_close")} onClick={onClose} />
        </div>
      </div>
      <div className="samina-welcome-body">
        <p id={intro} className="samina-welcome-intro">{t("samina_welcome_intro")}</p>
        <ol className="samina-welcome-features">
          {features.map(([title, detail], i) => (
            <li key={title}>
              <span className="samina-welcome-number" aria-hidden="true">{String(i + 1).padStart(2, "0")}</span>
              <h3>{t(title)}</h3>
              <p>{t(detail)}</p>
            </li>
          ))}
        </ol>
        <footer className="samina-welcome-footer">
          <span>{t("samina_welcome_credit")}</span>
          <Button label={t("samina_welcome_enter")} onClick={onClose} variant="primary" className="samina-welcome-enter" />
        </footer>
      </div>
    </dialog>
  );
}
