import type { Metadata } from "next";
import { Geist } from "next/font/google";
import "./globals.css";
import { Sidebar } from "@/components/sidebar";

const geist = Geist({ subsets: ["latin"] });

export const metadata: Metadata = {
  title: "OpenClaw Mission Control",
  description: "Web dashboard for running and monitoring your OpenClaw AI agents.",
  appleWebApp: { capable: true, title: "MC", statusBarStyle: "default" },
};

const INIT_SCRIPT = `(function(){try{var t=localStorage.getItem("mc-theme");var d=t==="dark"||(!t&&window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.classList.toggle("dark",d);document.documentElement.dataset.theme=d?"dark":"light";}catch(e){}try{var s=localStorage.getItem("mc-sidebar-collapsed");if(s==="1"||s==="true"){document.documentElement.dataset.sidebar="collapsed";}else{document.documentElement.dataset.sidebar="expanded";}}catch(e){}})();`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: INIT_SCRIPT }} />
      </head>
      <body className={`${geist.className} bg-bg text-ink min-h-screen antialiased`}>
        <div className="flex min-h-screen flex-col md:flex-row">
          <Sidebar />
          <main className="flex-1 min-w-0">
            {children}
          </main>
        </div>
      </body>
    </html>
  );
}
