"use client";
import dynamic from "next/dynamic";
// Browser only: the packer's name lives in this iPad's storage.
const Pack = dynamic(() => import("./Pack"), { ssr: false });
export default function PackClient() {
  return <Pack />;
}
