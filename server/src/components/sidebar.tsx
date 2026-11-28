"use client";

import { useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  LayoutDashboard,
  Bot,
  Bell,
  BarChart3,
  FolderGit2,
  ListTodo,
  Lightbulb,
  Calendar,
  MessagesSquare,
  Menu,
  X,
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
} from "lucide-react";

const NAV = [
  { href: "/", label: "Dashboard", icon: LayoutDashboard },
  { href: "/agents", label: "Agents", icon: Bot },
  { href: "/alerts", label: "Alerts", icon: Bell },
  { href: "/usage", label: "Usage", icon: BarChart3 },
  { href: "/projects", label: "Projects", icon: FolderGit2 },
  { href: "/missions", label: "Missions", icon: ListTodo },
  { href: "/chat", label: "Chat", icon: MessagesSquare },
  { href: "/ideas", label: "Ideas", icon: Lightbulb },
  { href: "/calendar", label: "Calendar", icon: Calendar },
  { href: "/setup", label: "Setup", icon: Plug },
];

type ThemeMode = "light" | "dark";

const THEME_STORAGE_KEY = "mc-theme";
const SIDEBAR_STORAGE_KEY = "mc-sidebar-collapsed";

const themeListeners = new Set<() => void>();
const sidebarListeners = new Set<() => void>();

function notifyThemeListeners() {
  for (const listener of themeListeners) {
    listener();
  }
}

function notifySidebarListeners() {
  for (const listener of sidebarListeners) {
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

function getSidebarCollapsedSnapshot(): boolean {
  if (typeof document === "undefined") return false;
  if (document.documentElement.dataset.sidebar === "collapsed") return true;
  if (document.documentElement.dataset.sidebar === "expanded") return false;
  try {
    const stored = localStorage.getItem(SIDEBAR_STORAGE_KEY);
    return stored === "1" || stored === "true";
  } catch {
    return false;
  }
}

function getSidebarCollapsedServerSnapshot(): boolean {
  return false;
}

function subscribeSidebarCollapsed(callback: () => void): () => void {
  sidebarListeners.add(callback);
  return () => {
    sidebarListeners.delete(callback);
  };
}

function setSidebarCollapsedPreference(next: boolean) {
  if (typeof document !== "undefined") {
    document.documentElement.dataset.sidebar = next ? "collapsed" : "expanded";
  }
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
  } catch {
    // ignore storage errors
  }
  notifySidebarListeners();
}

export function Sidebar() {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  const theme = useSyncExternalStore(
    subscribeTheme,
    getThemeSnapshot,
    getThemeServerSnapshot
  );
  const collapsed = useSyncExternalStore(
    subscribeSidebarCollapsed,
    getSidebarCollapsedSnapshot,
    getSidebarCollapsedServerSnapshot
  );

  const isDark = theme === "dark";
  const themeActionLabel = isDark
    ? "Switch to light theme"
    : "Switch to dark theme";

  const handleToggleTheme = () => {
    setThemePreference(isDark ? "light" : "dark");
  };

  const handleToggleCollapsed = () => {
    setSidebarCollapsedPreference(!collapsed);
  };

  return (
    <>
      {/* Mobile top bar */}
      <header className="sticky top-0 z-40 flex h-14 items-center justify-between border-b border-line bg-panel px-4 md:hidden">
        <Link
          href="/"
          className="flex items-center gap-2.5 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm"
        >
          <span
            className="grid h-6 w-6 place-items-center rounded-sm bg-accent text-xs font-bold text-panel"
            aria-hidden="true"
          >
            O
          </span>
          <span>Mission Control</span>
        </Link>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleToggleTheme}
            className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-line bg-panel text-ink-2 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label={themeActionLabel}
            aria-pressed={isDark}
            title={themeActionLabel}
          >
            {isDark ? (
              <Sun className="h-4 w-4 text-accent" aria-hidden="true" />
            ) : (
              <Moon className="h-4 w-4" aria-hidden="true" />
            )}
          </button>
          <button
            type="button"
            onClick={() => setMobileOpen(!mobileOpen)}
            className="inline-flex h-10 w-10 items-center justify-center rounded-md border border-line bg-panel text-ink-2 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            aria-label={
              mobileOpen ? "Close navigation menu" : "Open navigation menu"
            }
            aria-expanded={mobileOpen}
          >
            {mobileOpen ? (
              <X className="h-5 w-5" aria-hidden="true" />
            ) : (
              <Menu className="h-5 w-5" aria-hidden="true" />
            )}
          </button>
        </div>
      </header>

      {/* Mobile overlay */}
      {mobileOpen ? (
        <div
          className="fixed inset-0 z-40 bg-ink/30 backdrop-blur-[1px] md:hidden"
          onClick={() => setMobileOpen(false)}
          aria-hidden="true"
        />
      ) : null}

      {/* Sidebar navigation */}
      <aside
        aria-label="Primary navigation"
        data-sidebar-rail
        className={`fixed md:sticky top-0 left-0 z-50 h-screen w-60 flex-none border-r border-line bg-panel flex flex-col justify-between p-4 transition-[width,transform,padding] duration-200 ease-out ${
          mobileOpen ? "translate-x-0" : "-translate-x-full"
        } md:translate-x-0 ${collapsed ? "md:w-16 md:px-2 md:py-4" : "md:w-60"}`}
      >
        <div className="space-y-6">
          {/* Header when expanded (or on mobile drawer) */}
          <div
            data-sidebar-expanded-only
            className={`flex items-center justify-between px-2 py-1 ${
              collapsed ? "md:hidden" : ""
            }`}
          >
            <Link
              href="/"
              onClick={() => setMobileOpen(false)}
              className="flex items-center gap-2.5 text-sm font-semibold text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded-sm min-w-0"
            >
              <span
                className="grid h-6 w-6 flex-none place-items-center rounded-sm bg-accent text-xs font-bold text-panel"
                aria-hidden="true"
              >
                O
              </span>
              <span className="truncate">Mission Control</span>
            </Link>
            <div className="flex items-center gap-1 flex-none">
              <button
                type="button"
                onClick={handleToggleCollapsed}
                className="hidden md:inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                aria-label="Collapse sidebar"
                aria-expanded={true}
                title="Collapse sidebar"
              >
                <PanelLeftClose className="h-4 w-4" aria-hidden="true" />
              </button>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-ink-3 hover:bg-panel-muted hover:text-ink md:hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                aria-label="Close navigation menu"
              >
                <X className="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </div>

          {/* Header when collapsed on desktop */}
          <div
            data-sidebar-collapsed-only
            className={`hidden flex-col items-center gap-2 ${
              collapsed ? "md:flex" : ""
            }`}
          >
            <Link
              href="/"
              aria-label="Mission Control home"
              title="Mission Control"
              className="grid h-9 w-9 place-items-center rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              <span
                className="grid h-6 w-6 place-items-center rounded-sm bg-accent text-xs font-bold text-panel"
                aria-hidden="true"
              >
                O
              </span>
            </Link>
            <button
              type="button"
              onClick={handleToggleCollapsed}
              className="inline-flex h-9 w-9 items-center justify-center rounded-md text-ink-2 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              aria-label="Expand sidebar"
              aria-expanded={false}
              title="Expand sidebar"
            >
              <PanelLeftOpen className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>

          <nav className="flex flex-col gap-1">
            {NAV.map((item) => {
              const active =
                pathname === item.href ||
                (item.href !== "/" && pathname.startsWith(item.href));
              const Icon = item.icon;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  onClick={() => setMobileOpen(false)}
                  aria-current={active ? "page" : undefined}
                  aria-label={item.label}
                  title={item.label}
                  data-sidebar-nav-link
                  className={`flex items-center gap-2.5 rounded-md px-3 py-2 text-sm transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    collapsed ? "md:justify-center md:px-0 md:py-2.5" : ""
                  } ${
                    active
                      ? "bg-panel-muted font-medium text-ink"
                      : "text-ink-2 hover:bg-panel-muted/60 hover:text-ink"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 flex-none ${
                      active ? "text-accent" : "text-ink-3"
                    }`}
                    aria-hidden="true"
                  />
                  <span
                    data-sidebar-label
                    className={collapsed ? "md:sr-only" : ""}
                  >
                    {item.label}
                  </span>
                </Link>
              );
            })}
          </nav>
        </div>

        {/* Footer: theme toggle + Eastern time note */}
        <div className="border-t border-line pt-3 space-y-2">
          <button
            type="button"
            onClick={handleToggleTheme}
            aria-label={themeActionLabel}
            aria-pressed={isDark}
            title={themeActionLabel}
            data-sidebar-nav-link
            className={`w-full flex items-center justify-between gap-2.5 rounded-md border border-line bg-panel-muted/50 px-3 py-2 text-xs font-medium text-ink-2 hover:bg-panel-muted hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
              collapsed ? "md:justify-center md:px-0 md:py-2" : ""
            }`}
          >
            <span className="inline-flex items-center gap-2">
              {isDark ? (
                <Sun
                  className="h-4 w-4 flex-none text-accent"
                  aria-hidden="true"
                />
              ) : (
                <Moon
                  className="h-4 w-4 flex-none text-ink-3"
                  aria-hidden="true"
                />
              )}
              <span
                data-sidebar-label
                className={collapsed ? "md:sr-only" : "whitespace-nowrap"}
              >
                Theme
              </span>
            </span>
            <span
              data-sidebar-label
              className={`rounded-sm border border-line bg-panel px-2 py-0.5 text-[11px] font-medium text-ink-2 whitespace-nowrap ${
                collapsed ? "md:sr-only" : ""
              }`}
            >
              {isDark ? "Dark" : "Light"}
            </span>
          </button>

          <div className="px-2 text-xs text-ink-3">
            <div
              data-sidebar-expanded-only
              className={collapsed ? "md:hidden" : ""}
            >
              Times shown in Eastern (ET)
            </div>
            <div
              data-sidebar-collapsed-only
              className={`hidden justify-center font-mono text-[11px] text-ink-3 ${
                collapsed ? "md:flex" : ""
              }`}
              title="Times shown in Eastern (ET)"
            >
              ET
            </div>
          </div>
        </div>
      </aside>
    </>
  );
}
