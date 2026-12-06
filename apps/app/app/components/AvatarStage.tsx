"use client";

// AvatarStage — the avatar's stage inside chat surfaces (Phase
// 2B): the corner widget panel and the /assistant page render
// this where the chat's face belongs. It honours the per-user
// style pref (lib/avatar-prefs): "2d" shows the Phase-1 SVG Asan;
// "3d" lazily loads the Three.js Asan (Avatar3D via next/dynamic —
// the three.js chunk and the GLB are fetched only when this stage
// actually renders in 3D mode). WebGL or load failure falls back
// to the 2D figure silently; a small credit line under the 3D
// stage carries the model license attribution (CC BY 4.0).

import { useState } from "react";
import dynamic from "next/dynamic";
import { AvatarFigure } from "./AvatarCompanion";
import { useAvatarPrefs } from "@/lib/use-avatar-prefs";
import type { AvatarMood } from "@/lib/avatar-lines";

const Avatar3DLazy = dynamic(() => import("./Avatar3D"), {
  ssr: false,
});

export default function AvatarStage({
  mood = "idle",
  heightClass = "h-44",
}: {
  mood?: AvatarMood;
  heightClass?: string;
}) {
  const prefs = useAvatarPrefs();
  const [fellBack, setFellBack] = useState(false);
  const show3d = prefs.style === "3d" && !fellBack;

  return (
    <div
      className={`relative overflow-hidden bg-gradient-to-b from-emerald-500/[0.07] to-transparent ${heightClass}`}
    >
      {show3d ? (
        <>
          <Avatar3DLazy mood={mood} onFallback={() => setFellBack(true)} />
          <p className="pointer-events-none absolute inset-x-0 bottom-1 text-center text-[10px] text-faint">
            3D model: “Cesium Man” by Cesium · CC BY 4.0 ·{" "}
            <a
              href="/models/asan-3d-LICENSE.txt"
              className="pointer-events-auto underline"
            >
              license
            </a>
          </p>
        </>
      ) : (
        <div className="flex h-full items-end justify-center">
          <AvatarFigure
            mood={mood}
            animate={false}
            className="h-[92%] w-auto"
          />
        </div>
      )}
    </div>
  );
}
