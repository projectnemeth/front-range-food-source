import type { Metadata } from "next";
import ApplicationAuth from "@/components/ApplicationAuth";
import { LanguageProvider } from "@/context/LanguageContext";
import AppChrome from "@/components/AppChrome";
import "./globals.css";

export const metadata: Metadata = {
  title: "Front Range Food Source",
  description: "Food request management system",
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <body>
        {process.env.NEXT_PUBLIC_SANDBOX === "true" && (
          <div className="sandbox-banner no-print" role="note">
            SANDBOX: fictional families for practice. Nothing here is real.
          </div>
        )}
        <LanguageProvider>
          <ApplicationAuth>
            <AppChrome>{children}</AppChrome>
          </ApplicationAuth>
        </LanguageProvider>
      </body>
    </html>
  );
}
