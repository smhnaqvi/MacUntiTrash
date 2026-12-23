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
  | "more"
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
  return (
    <span className="icon" aria-hidden="true">
      <img src={assets[`./icons/${name}.svg`]} width={size} height={size} alt="" />
    </span>
  );
}
