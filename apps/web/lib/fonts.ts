import { DM_Sans, Sora } from "next/font/google";

// Heading and body fonts shared by the docs and the app. Only the layouts that use them download them.
export const sora = Sora({ subsets: ["latin"], weight: ["800"], variable: "--font-sora" });
export const dmSans = DM_Sans({ subsets: ["latin"], weight: ["400", "600"], style: ["normal", "italic"], variable: "--font-dm-sans" });
