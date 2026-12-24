"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  BriefcaseBusiness,
  CandlestickChart,
  CalendarDays,
  Check,
  ChevronDown,
  ChevronUp,
  FlaskConical,
  LayoutDashboard,
  ShieldCheck,
  X,
} from "lucide-react";
import {
  displayDate,
  latestDate,
  recapDates,
  shortDate,
  weekDay,
  type RecapDate,
  type Ticker,
} from "@/lib/market";

export function Brand({ small = false }: { small?: boolean }) {
  return (
    <span className={"brand" + (small ? " brand-small" : "")}>
      <img src="./alpha-icon.svg" width="34" height="34" alt="" />
      <span>WzyTrade</span>
    </span>
  );
}
export function SectionHeading({
  english,
  title,
  action,
  main = false,
}: {
  english: string;
  title: string;
  action?: ReactNode;
  main?: boolean;
}) {
  return (
    <div className={"section-heading" + (main ? " main-heading" : "")}>
      <div className="heading-copy">
        {english && <div className="eyebrow">
          <span />
          {english}
        </div>}
        {main ? <h1>{title}</h1> : <h2>{title}</h2>}
      </div>
      {action}
    </div>
  );
}
export function DatePicker({
  date,
  change,
}: {
  date: RecapDate;
  change: (date: RecapDate) => void;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function outside(event: PointerEvent) {
      if (!ref.current?.contains(event.target as Node)) setOpen(false);
    }
    function escape(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div
      className="date-control"
      ref={ref}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <span className="date-label">
        覆盤日期 <span>ET</span>
      </span>
      <button
        ref={trigger}
        className="date-trigger"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls="recap-dates"
        aria-label={"選擇覆盤日期，目前 " + date}
      >
        <CalendarDays size={15} />
        <time dateTime={date}>{displayDate(date)}</time>
        <ChevronDown size={13} />
      </button>
      {open && (
        <div
          className="date-menu"
          id="recap-dates"
          role="group"
          aria-label="可選模擬交易日"
        >
          <p>
            模擬交易日 <span>美東</span>
          </p>
          {recapDates.map((d) => (
            <button
              key={d}
              className={date === d ? "selected" : ""}
              onClick={() => {
                change(d);
                setOpen(false);
                trigger.current?.focus();
              }}
              aria-pressed={date === d}
            >
              <span>{displayDate(d)}</span>
              <small>{weekDay(d)}</small>
              {date === d && <Check size={14} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
export function Modal({
  title,
  label,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
  wide?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    const dialog = ref.current!;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    const leave = () => close.current();
    window.addEventListener("hashchange", leave);
    dialog.showModal();
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("hashchange", leave);
      dialog.close();
      document.body.style.overflow = overflow;
      previous?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <dialog
      className={"app-dialog" + (wide ? " wide-dialog" : "")}
      ref={ref}
      aria-labelledby="modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          const r = e.currentTarget.getBoundingClientRect();
          if (
            e.clientX < r.left ||
            e.clientX > r.right ||
            e.clientY < r.top ||
            e.clientY > r.bottom
          )
            onClose();
        }
      }}
    >
      <div className="dialog-content">
        <header className="dialog-header">
          <div>
            <div className="eyebrow">
              <span />
              {label}
            </div>
            <h2 id="modal-title">{title}</h2>
          </div>
          <button
            className="icon-button"
            aria-label="關閉視窗"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
