/// <reference types="vite/client" />

type IconName =
  | "house"
  | "drive"
  | "folder"
  | "app"
  | "file"
  | "package"
  | "external"
  | "warning"
  | "trash"
  | "right"
  | "down"
  | "menu";

const assets = import.meta.glob<string>("./icons/*.svg", {
  eager: true,
  query: "?url",
  import: "default",
});

export default function Icon({
  name,
  size = 17,
}: {
  name: IconName;
  size?: number;
}) {
  // The dark frame has separate exports for sidebar, table, and inspector slots.
  const variant =
    name === "folder" && size === 24
      ? "2"
      : (name === "folder" && size === 17) ||
          (name === "warning" && size === 17)
        ? "1"
        : "";
  const dark = assets[`./icons/${name}-dark${variant}.svg`];
  return (
    <picture className={dark ? "icon" : "icon single-tone"} aria-hidden="true">
      {dark && <source media="(prefers-color-scheme: dark)" srcSet={dark} />}
      <img
        src={assets[`./icons/${name}.svg`]}
        width={size}
        height={size}
        alt=""
      />
    </picture>
  );
}
