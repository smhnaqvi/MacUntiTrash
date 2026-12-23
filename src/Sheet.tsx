import { useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";
import { createPortal } from "react-dom";
import { enter, gsap, useMotion } from "./motion";

export default function Sheet({
  title,
  children,
  onClose,
  closeLabel = "Back",
  primaryClose = false,
  action,
  heading,
  returnFocus,
  className,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  closeLabel?: string;
  primaryClose?: boolean;
  action?: ReactNode;
  heading?: ReactNode;
  returnFocus?: HTMLElement | null;
  className?: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const nativeModal =
    typeof HTMLDialogElement !== "undefined" &&
    "showModal" in HTMLDialogElement.prototype;
  useLayoutEffect(() => {
    const node = dialog.current!;
    const previous = returnFocus ?? document.activeElement;
    const background = document.getElementById("root");
    const hidden = background?.getAttribute("aria-hidden");
    const inert = background?.hasAttribute("inert");
    if (nativeModal) node.showModal();
    close.current?.focus();
    if (!nativeModal) {
      background?.setAttribute("aria-hidden", "true");
      background?.setAttribute("inert", "");
    }
    const containFocus = (event: FocusEvent) => {
      if (!node.contains(event.target as Node)) close.current?.focus();
    };
    if (!nativeModal) document.addEventListener("focusin", containFocus);
    return () => {
      if (nativeModal) node.close();
      else {
        document.removeEventListener("focusin", containFocus);
        if (!inert) background?.removeAttribute("inert");
        if (hidden == null) background?.removeAttribute("aria-hidden");
        else background?.setAttribute("aria-hidden", hidden);
      }
      if (previous instanceof HTMLElement && previous.isConnected)
        previous.focus({ preventScroll: true });
    };
  }, [nativeModal, returnFocus]);
  useMotion(dialog, [className], (node) => {
    if (className === "review-sheet") {
      gsap.fromTo(node, { opacity: 0.7, y: 10, scale: 0.99 }, {
        opacity: 1, y: 0, scale: 1, duration: 0.24, ease: "power2.out",
        clearProps: "opacity,transform",
      });
    } else {
      enter(node, { y: 8 });
    }
  });
  return createPortal(
    <div
      className={nativeModal ? undefined : "sheet-backdrop"}
      onMouseDown={(event) => {
        if (!nativeModal && event.target === event.currentTarget)
          event.preventDefault();
      }}
    >
      <dialog
        ref={dialog}
        open={nativeModal ? undefined : true}
        className={className ? "sheet " + className : "sheet"}
        aria-label={title}
        aria-modal="true"
        role="dialog"
        onCancel={(event) => {
          event.preventDefault();
          onClose();
        }}
        onKeyDown={(event) => {
          if (!nativeModal && event.key === "Escape") {
            event.preventDefault();
            onClose();
          }
          if (event.key !== "Tab") return;
          const controls = dialog.current?.querySelectorAll<HTMLElement>(
            "button:enabled,input:enabled:not([type=radio]),input[type=radio]:enabled:checked,summary,[tabindex='0']",
          );
          if (!controls?.length) return;
          const first = controls[0],
            last = controls[controls.length - 1];
          if (event.shiftKey && document.activeElement === first) {
            event.preventDefault();
            last.focus();
          } else if (!event.shiftKey && document.activeElement === last) {
            event.preventDefault();
            first.focus();
          }
        }}
      >
        <div className="sheet-content">
          {heading ?? <h2>{title}</h2>}
          {children}
        </div>
        <div className="actions">
          <button className={!action || primaryClose ? "primary" : "secondary"} ref={close} onClick={onClose}>
            {closeLabel}
          </button>
          {action}
        </div>
      </dialog>
    </div>,
    document.body,
  );
}
