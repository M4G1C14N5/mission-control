"use client";

import { useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Moon, Sun } from "lucide-react";

const NAV = [
  { href: "/", label: "Board", also: ["/missions", "/ideas", "/chat"] },
  { href: "/agents", label: "Agents", also: [] },
  { href: "/projects", label: "Projects", also: [] },
  { href: "/usage", label: "Usage", also: [] },
  { href: "/settings", label: "Settings", also: ["/setup"] },
];

type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "mc-theme";

const themeListeners = new Set<() => void>();

function notifyThemeListeners() {
  for (const listener of themeListeners) {
    listener();
  }
}

function getThemeSnapshot(): ThemeMode {
  if (typeof document === "undefined") return "light";
  if (document.documentElement.classList.contains("dark")) return "dark";
  try {
    const stored = localStorage.getItem(THEME_STORAGE_KEY);
    if (stored === "dark" || stored === "light") return stored;
    if (
      window.matchMedia &&
      window.matchMedia("(prefers-color-scheme: dark)").matches
    ) {
      return "dark";
    }
  } catch {
    // ignore storage errors
  }
  return "light";
}

function getThemeServerSnapshot(): ThemeMode {
  return "light";
}

function subscribeTheme(callback: () => void): () => void {
  themeListeners.add(callback);
  let mql: MediaQueryList | null = null;
  const handleMediaChange = (e: MediaQueryListEvent) => {
    try {
      const stored = localStorage.getItem(THEME_STORAGE_KEY);
      if (stored === "light" || stored === "dark") return;
    } catch {
      // ignore storage errors
    }
    const isDark = e.matches;
    document.documentElement.classList.toggle("dark", isDark);
    document.documentElement.dataset.theme = isDark ? "dark" : "light";
    notifyThemeListeners();
  };

  if (typeof window !== "undefined" && window.matchMedia) {
    mql = window.matchMedia("(prefers-color-scheme: dark)");
    mql.addEventListener("change", handleMediaChange);
  }

  return () => {
    themeListeners.delete(callback);
    if (mql) {
      mql.removeEventListener("change", handleMediaChange);
    }
  };
}

function setThemePreference(next: ThemeMode) {
  if (typeof document !== "undefined") {
    document.documentElement.classList.toggle("dark", next === "dark");
    document.documentElement.dataset.theme = next;
  }
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // ignore storage errors
  }
  notifyThemeListeners();
}

// Name, pages, theme and New task on every page. On a phone the pages get their own row.
export function TopBar({ name = "Mission Control", problems = 0, children }: { name?: string; problems?: number; children: ReactNode }) {
  const pathname = usePathname();
  const isDark = useSyncExternalStore(subscribeTheme, getThemeSnapshot, getThemeServerSnapshot) === "dark";
  const themeLabel = isDark ? "Switch to light theme" : "Switch to dark theme";
  const here = (href: string, also: string[]) =>
    (href !== "/" && pathname.startsWith(href)) || pathname === href || also.some((p) => pathname.startsWith(p));

  return (
    <header className="flex flex-none flex-wrap items-center gap-x-1 gap-y-0 border-b border-line px-3 pt-1.5 md:gap-x-6 md:px-6">
      <Link href="/" className="mr-auto flex min-h-11 items-center gap-1.5 rounded-md text-base whitespace-nowrap sm:text-lg font-bold tracking-tight text-ink focus-visible:outline-2 focus-visible:outline-accent md:mr-2">
        {/* eslint-disable-next-line @next/next/no-img-element -- a small fixed picture, nothing to optimise */}
        <img src="/logo.webp" alt="" width={42} height={42} className="h-9 w-9 flex-none sm:h-10.5 sm:w-10.5" />
        <span className="max-w-[11rem] truncate sm:max-w-72">{name}</span>
      </Link>
      <nav aria-label="Main" className="order-3 -mb-px flex basis-full justify-between overflow-x-auto [scrollbar-width:none] md:order-none md:flex-1 md:basis-auto md:justify-start md:gap-5 lg:gap-6">
        {NAV.map(({ href, label, also }) => {
          const on = here(href, also);
          return (
            <Link
              key={href}
              href={href}
              aria-current={on ? "page" : undefined}
              className={`flex min-h-12 items-center gap-1.5 border-b-[3px] text-base focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent ${
                on ? "border-accent font-semibold text-ink" : "border-transparent text-ink-2 hover:text-ink"
              }`}
            >
              {label}
              {href === "/settings" && problems ? <span className="grid h-5 min-w-5 place-items-center rounded-full bg-you px-1 text-xs font-semibold text-you-ink"><span aria-hidden="true">{problems}</span><span className="sr-only">{problems === 1 ? "1 problem" : `${problems} problems`}</span></span> : null}
            </Link>
          );
        })}
      </nav>
      <div className="flex items-center gap-0.5 pb-1 sm:gap-2">
        <button
          type="button"
          onClick={() => setThemePreference(isDark ? "light" : "dark")}
          aria-label={themeLabel}
          title={themeLabel}
          className="inline-flex h-11 w-11 items-center justify-center rounded-lg text-ink-2 hover:bg-field hover:text-ink focus-visible:outline-2 focus-visible:outline-accent"
        >
          {isDark ? <Sun className="h-5 w-5" aria-hidden="true" /> : <Moon className="h-5 w-5" aria-hidden="true" />}
        </button>
        {children}
      </div>
    </header>
  );
}
