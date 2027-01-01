import type { Picture } from "@/lib/board";

// The agents' pictures: original robot heads drawn for Mission Control. They are defined once
// per page (RobotDefs, in the layout) and used by id, so a board full of them stays small.

const K = "#14181b";
const c = (x: number, y: number, r: number, f: string) => `<circle cx="${x}" cy="${y}" r="${r}" fill="${f}"/>`;
const p = (d: string, f: string) => `<path d="${d}" fill="${f}"/>`;
const ln = (d: string, s: string, w = 3) => `<path d="${d}" fill="none" stroke="${s}" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round"/>`;
const bx = (x: number, y: number, w: number, h: number, f: string, r = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${f}"/>`;
const G = (i: string) => `url(#rg-${i})`;
const eye = (x: number, y: number, r: number, f: string) => c(x, y, r * 2.1, `${f}44`) + c(x, y, r, f) + c(x - r * 0.3, y - r * 0.3, r * 0.35, "#fff");

// Background, head. Heads are centred on 0,0.
const ROBOTS: Record<Picture, [string, string]> = {
  welder: ["#2f5d63", bx(-37, -10, 10, 22, "#5b6063", 3) + bx(27, -10, 10, 22, "#5b6063", 3) + p("M-30 20V-8Q-30-34 0-34T30-8V20L18 33H-18z", G("och")) + p("M8-33Q30-30 30-8V20L18 33H8z", "#0003") + p("M-5-34h10v20h-10z", "#24292c") + bx(-24, -13, 48, 19, K, 6) + eye(-11, -4, 4.6, "#ffe08a") + eye(11, -4, 4.6, "#ffe08a") + ln("M-11 15h22M-9 21h18M-7 27h14", "#5d3a10", 2.6) + ln("M-25 12l6 5M20-22l5 6", "#fff8", 1.6)],
  painter: ["#9db9c4", p("M-36 22L-37-12Q-34-47 2-47 38-45 38-10L40 30 24 22V-10H-24V12z", G("red")) + p("M2-47Q38-45 38-10L40 30 24 22V-20z", "#0003") + p("M-27-16Q0-36 27-16L22 15 0 34-22 15z", G("bone")) + p("M0-26Q17-24 27-16L22 15 0 34z", "#0000001f") + p("M-24-9L25-15 20 3-18 5z", K) + eye(9, -5, 5, "#7fe3dc") + ln("M-12-3l8-1", "#7fe3dc", 2.6) + p("M-29-8Q-30-40 2-40 32-38 30-8L8-27z", G("red")) + p("M2-40Q32-38 30-8L8-27z", "#0003") + ln("M0 12v12", "#8b7d6d", 1.6) + p("M-19 9l7 3-4 8z", "#c3322a")],
  titan: ["#7d3022", p("M-34 8L-54-20-34-24-44-48-20-40-14-60 0-44 14-60 20-40 44-48 34-24 54-20 34 8z", G("gold")) + p("M0-44l14-16 6 20 24-8-10 24 20 4L34 8H0z", "#0003") + p("M-30-8L-22-33H22L30-8 26 24 12 37H-12L-26 24z", G("steel")) + p("M0-33H22L30-8 26 24 12 37H0z", "#0003") + p("M-26-10L-4-2V6L-24 0zM26-10L4-2V6L24 0z", K) + p("M-22-5l14 5v2l-13-4zM22-5L8 0v2l13-4z", "#ffb04a") + p("M-5-33h10l-3 26h-4z", G("gold")) + p("M-12 14h24l-4 16H-8z", "#2d3438") + ln("M-5 18v9M0 18v9M5 18v9", "#76828a", 2)],
  scholar: ["#47705a", [-18, -12, -6, 0, 6, 12, 18].map((x, i) => ln(`M${x} 12q${+(x * 0.2).toFixed(1)} 18 ${+(x * 0.1 + (i % 2 ? 3 : -3)).toFixed(1)} ${34 - Math.abs(x) * 0.5}`, i % 2 ? "#a9a08f" : "#d6ccb8", 4.4)).join("") + p("M-28 10Q-36-36 0-38 36-36 28 10 16 20 0 20T-28 10z", G("bone")) + p("M6-38Q36-36 28 10 18 20 6 20z", "#0000001f") + ln("M12-36l-5 9 8 6-4 9", "#5f5648", 1.8) + c(-12, -6, 11, "#4b4338") + c(12, -6, 11, "#4b4338") + eye(-12, -6, 5.4, "#ffd07a") + eye(12, -6, 5.4, "#ffd07a") + ln("M12-6m-13 0a13 13 0 1 0 26 0a13 13 0 1 0-26 0", G("gold"), 2.6) + ln("M-9 11h18", "#5f5648", 2)],
  lookout: ["#e3a866", ln("M20-30l10-22", "#3a4145", 3) + c(30, -53, 3.4, "#d8431f") + p("M-37 34Q-42-42 0-44 42-42 37 34 18 18 0 20T-37 34z", G("cloak")) + p("M0-44Q42-42 37 34 20 18 8 19 34-10 0-44z", "#0004") + p("M-22 12Q-26-26 0-27T22 12L12 22H-12z", K) + c(0, -6, 15, "#4a5358") + c(0, -6, 11.5, "#101416") + eye(0, -6, 6.5, "#ff7a3a") + ln("M-9 14h18", "#6b767c", 2.4)],
  tinker: ["#e6c79a", p("M-22-26l-8-22 20 12z", "#59636b") + p("M18-30l5-9 3 11z", "#59636b") + p("M-31 12L-28-20Q0-38 28-20L31 12 20 31H-20z", G("blue")) + p("M4-29Q20-27 28-20L31 12 20 31H4z", "#0003") + p("M-22-12h44v11H6v20H-6V-1h-16z", K) + eye(-12, -6.5, 3.6, "#ffe08a") + eye(12, -6.5, 3.6, "#ffe08a") + `<g transform="rotate(-18 17 15)">${bx(8, 10, 19, 7, "#e7d9bf", 1)}</g>` + ln("M-25 12l8 4-6 5", "#1e272d", 2)],
  operator: ["#a9d6c8", ln("M-44-2a46 13-14 0 1 88-22", "#d9a441", 5) + p("M-25 14Q-33-44 0-45T25 14Q14 30 0 30T-25 14z", G("mauve")) + p("M6-45Q33-40 25 14 16 30 6 30z", "#0003") + p("M-20-14Q0-24 20-14L17 7Q0 14-17 7z", K) + eye(-8, -4, 4.4, "#9ff0df") + eye(8, -4, 4.4, "#9ff0df") + eye(0, -28, 2.6, "#ffd07a") + ln("M-44-2q-3 9 20 9 46 0 66-22 4-6 2-9", G("gold"), 5) + ln("M25 12q-2 12-14 12", K, 2.6) + c(10, 24, 3, K)],
};

const GRADIENTS: [string, string, string][] = [
  ["och", "#eda93a", "#a8651d"], ["red", "#dd4535", "#8f1e1a"], ["bone", "#f4ead9", "#b3a58f"], ["gold", "#f0c05a", "#9c6a1e"],
  ["steel", "#8c9aa3", "#424d54"], ["cloak", "#77806d", "#3d463c"], ["blue", "#7e98a8", "#3e5462"], ["mauve", "#c49ab8", "#75506d"],
];

const DEFS =
  `<defs>${GRADIENTS.map(([id, a, b]) => `<linearGradient id="rg-${id}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`).join("")}</defs>` +
  Object.entries(ROBOTS).map(([id, [bg, head]]) => `<symbol id="robot-${id}" viewBox="-54 -64 108 108"><rect x="-54" y="-64" width="108" height="108" fill="${bg}"/>${head}</symbol>`).join("");

export function RobotDefs() {
  return <svg width="0" height="0" className="absolute" aria-hidden="true" dangerouslySetInnerHTML={{ __html: DEFS }} />;
}

/**
 * An agent's picture. Decorative: the name is always written next to it. `picture` null is a
 * person (their initial); no name at all is a task nobody has yet.
 */
export function AgentPicture({ picture, name, className = "w-10" }: { picture?: Picture | null; name?: string | null; className?: string }) {
  const box = `block aspect-square flex-none overflow-hidden rounded-[14%] ${className}`;
  if (picture) {
    return (
      <span className={box} aria-hidden="true">
        <svg className="block h-full w-full"><use href={`#robot-${picture}`} /></svg>
      </span>
    );
  }
  return (
    <span className={`${box} ${name ? "bg-accent text-panel" : "border-2 border-dashed border-line-strong text-ink-3"}`} aria-hidden="true">
      <svg viewBox="0 0 100 100" className="block h-full w-full">
        {name ? (
          <text x="50" y="52" textAnchor="middle" dominantBaseline="central" fontSize="52" fontWeight="650" fill="currentColor">{[...name][0].toUpperCase()}</text>
        ) : (
          <path stroke="currentColor" strokeWidth="8" d="M50 30v40M30 50h40" />
        )}
      </svg>
    </span>
  );
}
