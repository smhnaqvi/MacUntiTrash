import { useGSAP } from "@gsap/react";
import gsap from "gsap";
import type { RefObject } from "react";

gsap.registerPlugin(useGSAP);

export function useMotion<T extends HTMLElement>(
  scope: RefObject<T>,
  dependencies: unknown[],
  setup: (root: T) => void | (() => void),
) {
  useGSAP(() => {
    const root = scope.current;
    if (!root) return;

    const media = gsap.matchMedia();
    media.add("(prefers-reduced-motion: no-preference)", () => setup(root));
    return () => media.revert();
  }, { scope, dependencies, revertOnUpdate: true });
}

export function enter(targets: Element | Element[], options: { y?: number; stagger?: number } = {}) {
  const elements = Array.isArray(targets) ? targets : [targets];
  if (!elements.length) return;
  return gsap.fromTo(elements, { opacity: 0.6, y: options.y ?? 6 }, {
    opacity: 1,
    y: 0,
    duration: 0.24,
    ease: "power2.out",
    stagger: options.stagger ?? 0,
    clearProps: "opacity,transform",
  });
}

export function enterRows(root: HTMLElement, selector: string) {
  const rows = [...root.querySelectorAll(selector)].slice(0, 8);
  enter(rows, { y: 4, stagger: 0.018 });
}

export { gsap };
