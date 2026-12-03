import Image from "next/image";
// The Front Range Food Source logo. Its square navy background matches the
// header colour (--navy), so it blends in there. The pickup station
// (src/lib/pickup/staff-ui.html) uses the same file.
export default function BrandMark({ size = 44 }: { size?: number }) {
  return (
    <Image
      src={size > 80 ? "/brand/frfs-logo-480.png" : "/brand/frfs-logo-160.png"}
      width={size}
      height={size}
      alt=""
      unoptimized
      style={{ borderRadius: Math.round(size / 6), flex: "none" }}
    />
  );
}
