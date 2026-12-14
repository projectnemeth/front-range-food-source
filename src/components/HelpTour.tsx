"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { toursFor, type Tour } from "@/lib/help-tours";

const labels = {
  en: {
    help: "Help me",
    close: "Close",
    back: "Back",
    next: "Next",
    done: "Done",
    topics: "Help topics",
    of: "of",
  },
  es: {
    help: "Ayuda",
    close: "Cerrar",
    back: "Atrás",
    next: "Siguiente",
    done: "Listo",
    topics: "Temas de ayuda",
    of: "de",
  },
  ru: {
    help: "Помощь",
    close: "Закрыть",
    back: "Назад",
    next: "Далее",
    done: "Готово",
    topics: "Темы помощи",
    of: "из",
  },
};

interface Box {
  /** The data-tour name it was measured for, so a stale box never shows. */
  target: string;
  top: number;
  left: number;
  width: number;
  height: number;
}

// The footer's "Help me" button and the guided tour it opens: a dialog that steps
// through the current page, dimming everything but the part each step explains.
export default function HelpTour({ floating = false }: { floating?: boolean }) {
  const path = usePathname();
  const router = useRouter();
  const { profile } = useAuth();
  const { language } = useLanguage();
  const l = labels[language];
  const [tour, setTour] = useState<Tour | null>(null);
  const [step, setStep] = useState(0);
  const [box, setBox] = useState<Box | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  // Set while a topic opens its own page, so the old page doesn't end the tour.
  const heading = useRef<string | null>(null);
  const available = toursFor(path, profile?.role === "ADMIN");
  const steps = tour ? (tour.steps[language] ?? tour.steps.en) : [];
  const current = steps[step];

  const close = useCallback(() => {
    setTour(null);
    button.current?.focus();
  }, []);
  const start = (next: Tour) => {
    setTour(next);
    setStep(0);
    if (next.path !== path && !next.matches(path)) {
      heading.current = next.path;
      router.push(next.path);
    }
  };

  // Follow the step's element: wait briefly for it to render (after navigating, or
  // while data loads), scroll it into view, and keep the spotlight on it.
  useEffect(() => {
    const target = current?.target;
    if (!target) return;
    let element: Element | null = null;
    let tries = 0;
    const measure = () => {
      if (!element?.isConnected) return setBox(null);
      const r = element.getBoundingClientRect();
      setBox({
        target,
        top: r.top - 6,
        left: r.left - 6,
        width: r.width + 12,
        height: r.height + 12,
      });
    };
    const find = () => {
      element = document.querySelector(`[data-tour="${target}"]`);
      if (element || ++tries > 20) clearInterval(poll);
      if (element) {
        element.scrollIntoView({ block: "center", behavior: "smooth" });
        measure();
      }
    };
    const poll = setInterval(find, 100);
    const first = setTimeout(find, 0);
    // Smooth scrolling can end without a final scroll event; measure once it settles.
    const settle = setTimeout(measure, 600);
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", measure);
    return () => {
      clearInterval(poll);
      clearTimeout(first);
      clearTimeout(settle);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", measure);
    };
  }, [current?.target, path]);

  useEffect(() => {
    if (tour) dialog.current?.focus();
  }, [tour, step]);

  // Leaving for a page the tour isn't about ends it (a tour started from the topic
  // list navigates to its own page, which doesn't).
  useEffect(() => {
    if (heading.current) {
      if (heading.current === path) heading.current = null;
      return;
    }
    if (!tour || tour.path === path || tour.matches(path)) return;
    const timer = setTimeout(close, 0);
    return () => clearTimeout(timer);
  }, [path, tour, close]);

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") close();
    else if (e.key === "ArrowRight" && step < steps.length - 1)
      setStep(step + 1);
    else if (e.key === "ArrowLeft" && step > 0) setStep(step - 1);
    else if (e.key === "Tab") {
      // Keep focus inside the dialog while it's open.
      const items = dialog.current?.querySelectorAll<HTMLElement>(
        "button:not([disabled])",
      );
      if (!items?.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      if (
        e.shiftKey &&
        (document.activeElement === first ||
          document.activeElement === dialog.current)
      ) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className={floating ? "help-button help-floating no-print" : "help-button"}
        aria-haspopup="dialog"
        onClick={() => available[0] && start(available[0])}
      >
        <span aria-hidden="true">?</span> {l.help}
      </button>
      {tour && current && (
        <div className="tour-layer no-print">
          {box && current.target && box.target === current.target ? (
            <div className="tour-spotlight" style={box} aria-hidden="true" />
          ) : (
            <div className="tour-backdrop" aria-hidden="true" onClick={close} />
          )}
          <div
            ref={dialog}
            className="tour-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="tour-title"
            aria-describedby="tour-body"
            tabIndex={-1}
            onKeyDown={onKey}
          >
            <div className="tour-head">
              <span className="eyebrow">
                {tour.title[language] ?? tour.title.en} · {step + 1} {l.of}{" "}
                {steps.length}
              </span>
              <button
                type="button"
                className="tour-x"
                aria-label={l.close}
                onClick={close}
              >
                ×
              </button>
            </div>
            <h2 id="tour-title" className="tour-title">
              {current.title}
            </h2>
            <p id="tour-body">{current.body}</p>
            <div className="tour-dots" aria-hidden="true">
              {steps.map((_, i) => (
                <span key={i} className={i === step ? "on" : ""} />
              ))}
            </div>
            <div className="tour-actions">
              <button
                type="button"
                className="btn btn-secondary"
                disabled={step === 0}
                onClick={() => setStep(step - 1)}
              >
                {l.back}
              </button>
              {step < steps.length - 1 ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setStep(step + 1)}
                >
                  {l.next}
                </button>
              ) : (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={close}
                >
                  {l.done}
                </button>
              )}
            </div>
            {available.length > 1 && (
              <nav className="tour-topics" aria-label={l.topics}>
                <span>{l.topics}:</span>
                {available.map((t) => (
                  <button
                    type="button"
                    key={t.id}
                    className={t === tour ? "on" : ""}
                    aria-current={t === tour ? "true" : undefined}
                    onClick={() => start(t)}
                  >
                    {t.title[language] ?? t.title.en}
                  </button>
                ))}
              </nav>
            )}
          </div>
        </div>
      )}
    </>
  );
}
