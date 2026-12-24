import type { ReactNode } from "react";

export const metadata = {
  title: "Personal AI Email Assistant",
  description:
    "A Google Chat assistant that briefs your inbox, auto-drafts replies, and alerts you to important emails.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body
        style={{
          fontFamily:
            "ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif",
          margin: 0,
          background: "#0b0b12",
          color: "#f4f4f5",
        }}
      >
        {children}
      </body>
    </html>
  );
}
