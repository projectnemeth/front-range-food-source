"use client";
import { usePathname } from "next/navigation";
import LanguageSwitcher from "@/components/LanguageSwitcher";
// Pickup screens have their own full-page design; every other route keeps the
// ordering application's container and language switcher.
export default function AppChrome({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  if (path === "/pickup" || path.startsWith("/pickup/")) return <>{children}</>;
  return (
    <main className="container mt-md">
      <div className="flex justify-end mb-md">
        <LanguageSwitcher />
      </div>
      {children}
    </main>
  );
}
