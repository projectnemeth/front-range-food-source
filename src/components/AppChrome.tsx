"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import BrandMark from "@/components/BrandMark";
import LanguageSwitcher from "@/components/LanguageSwitcher";
import HelpTour from "@/components/HelpTour";
import { useLanguage } from "@/context/LanguageContext";
// Pickup and packing screens have their own full-page design; every other route gets the
// shared header and footer. Both are hidden when printing packing pages.
export default function AppChrome({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { t } = useLanguage();
  if (
    ["/pickup", "/pack", "/packing"].some(
      (root) => path === root || path.startsWith(`${root}/`),
    )
  )
    return <>{children}</>;
  return (
    <>
      <header className="site-header no-print">
        <div className="site-header-inner">
          <Link href="/" className="site-brand">
            <BrandMark size={48} />
            <span>
              <strong>Front Range Food Source</strong>
              <small>{t("home.tagline")}</small>
            </span>
          </Link>
          <div data-tour="language">
            <LanguageSwitcher />
          </div>
        </div>
      </header>
      <main className="container site-main">{children}</main>
      <footer className="site-footer no-print">
        <div className="site-footer-inner">
          <span>© {new Date().getFullYear()} Front Range Food Source</span>
          <HelpTour />
        </div>
      </footer>
    </>
  );
}
