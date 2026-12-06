"use client";

// Avatar3D — the speaking 3D Asan (Phase 2B), loaded ONLY on
// demand: this module sits behind a next/dynamic import in
// AvatarStage, which renders it solely when the user's avatar
// style pref is "3d" AND a chat surface is open — so three.js and
// the GLB never touch a page's initial load, and the corner
// companion on the till stays the light 2D figure by design.
//
// The character is "Cesium Man" by Cesium (CC BY 4.0; bundled at
// public/models/asan-3d.glb with its license note; the Cesium
// logo in the texture was painted over — Asan represents
// AsanTech). It is a rigged humanoid: this component drives the
// neck/torso joints procedurally —
//   * idle: a slow breathing sway (torso pitch + root bob) and a
//     gentle head drift, so the figure feels alive standing still
//     (the model's own clip is a walk cycle; playing it in a chat
//     panel would look wrong, so it is deliberately not used);
//   * speaking: lip-sync-LITE — the neck joint nods with the real
//     playback amplitude from lib/tts's activity feed. The model
//     has no jaw bone or mouth morphs, so this is head movement
//     timed to the voice, honestly an approximation, not visemes.
// Any failure — no WebGL, GLB load error — calls onFallback and
// AvatarStage swaps in the 2D figure with no error surface.

import { useEffect, useRef } from "react";
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { subscribeSpeechActivity } from "@/lib/tts";
import type { AvatarMood } from "@/lib/avatar-lines";

function webglAvailable(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return !!(
      canvas.getContext("webgl2") ?? canvas.getContext("webgl")
    );
  } catch {
    return false;
  }
}

export default function Avatar3D({
  mood,
  onFallback,
}: {
  mood: AvatarMood;
  onFallback: () => void;
}) {
  const mountRef = useRef<HTMLDivElement | null>(null);
  const fallbackRef = useRef(onFallback);
  fallbackRef.current = onFallback;
  const moodRef = useRef(mood);
  moodRef.current = mood;

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    if (!webglAvailable()) {
      fallbackRef.current();
      return;
    }
    let disposed = false;
    let raf = 0;
    let renderer: THREE.WebGLRenderer | null = null;
    let unsubscribe: (() => void) | null = null;
    const levelRef = { speaking: false, level: 0 };

    const init = async () => {
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 50);
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      mount.appendChild(renderer.domElement);

      scene.add(new THREE.HemisphereLight(0xeafff3, 0x1a2b21, 1.5));
      const key = new THREE.DirectionalLight(0xffffff, 2.2);
      key.position.set(2.5, 4, 3.5);
      scene.add(key);
      const rim = new THREE.DirectionalLight(0x7dffb0, 0.7);
      rim.position.set(-3, 2, -2.5);
      scene.add(rim);

      const loader = new GLTFLoader();
      let model: THREE.Object3D;
      try {
        const gltf = await loader.loadAsync("/models/asan-3d.glb");
        model = gltf.scene;
      } catch {
        if (!disposed) fallbackRef.current();
        return;
      }
      if (disposed) return;
      scene.add(model);

      // Relax the bind pose: CesiumMan's authored pose holds the
      // arms out sideways (a walk-cycle rig). Rotate both shoulder
      // joints so the arms rest nearer the body — a standing
      // figure, not a scarecrow.
      const shoulderR = model.getObjectByName("Skeleton_arm_joint_R");
      const shoulderL = model.getObjectByName("Skeleton_arm_joint_L__4_");
      if (shoulderR) shoulderR.rotation.z -= 0.85;
      if (shoulderL) shoulderL.rotation.z += 0.85;
      model.updateMatrixWorld(true);

      // Frame the upper body from the SKINNED bounds (a plain
      // Box3 reads un-skinned geometry and mis-frames this rig):
      // ground the figure, then aim at chest height.
      const box = new THREE.Box3();
      const tmp = new THREE.Box3();
      model.traverse((o) => {
        const sm = o as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh) {
          sm.computeBoundingBox();
          if (sm.boundingBox) {
            tmp.copy(sm.boundingBox).applyMatrix4(sm.matrixWorld);
            box.union(tmp);
          }
        }
      });
      if (box.isEmpty()) box.setFromObject(model);
      const height = Math.max(box.max.y - box.min.y, 0.001);
      model.position.y -= box.min.y;
      const root = model;
      camera.position.set(0, height * 0.6, height * 1.22);
      camera.lookAt(0, height * 0.56, 0);

      const neck1 = model.getObjectByName("Skeleton_neck_joint_1");
      const neck2 = model.getObjectByName("Skeleton_neck_joint_2");
      const torso = model.getObjectByName("Skeleton_torso_joint_2");
      const base = {
        neck1x: neck1?.rotation.x ?? 0,
        neck2x: neck2?.rotation.x ?? 0,
        torsoX: torso?.rotation.x ?? 0,
        rootY: root.position.y,
      };

      unsubscribe = subscribeSpeechActivity((a) => {
        levelRef.speaking = a.speaking;
        levelRef.level = a.level;
      });

      const resize = () => {
        if (!renderer) return;
        const w = mount.clientWidth || 1;
        const h = mount.clientHeight || 1;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      resize();
      const ro = new ResizeObserver(resize);
      ro.observe(mount);

      const clock = new THREE.Clock();
      const tick = () => {
        if (disposed || !renderer) return;
        const t = clock.getElapsedTime();
        // Idle breathing — slow, below the irritation threshold.
        const breathe = Math.sin(t * 1.35);
        if (torso) torso.rotation.x = base.torsoX + breathe * 0.018;
        root.position.y = base.rootY + breathe * 0.006;
        if (neck2) neck2.rotation.z = Math.sin(t * 0.55) * 0.035;
        // Speaking — nod with the voice amplitude (lip-sync-lite).
        const target = levelRef.speaking
          ? levelRef.level * 0.16 * (0.65 + 0.35 * Math.sin(t * 21))
          : 0;
        if (neck1) {
          const alertTilt = moodRef.current === "alert" ? 0.05 : 0;
          neck1.rotation.x +=
            (base.neck1x + target + alertTilt - neck1.rotation.x) * 0.35;
        }
        renderer.render(scene, camera);
        raf = requestAnimationFrame(tick);
      };
      tick();

      return () => {
        ro.disconnect();
      };
    };

    let innerCleanup: (() => void) | undefined;
    void init().then((c) => {
      innerCleanup = c;
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      unsubscribe?.();
      innerCleanup?.();
      if (renderer) {
        renderer.dispose();
        renderer.domElement.remove();
        renderer = null;
      }
    };
  }, []);

  return (
    <div
      ref={mountRef}
      className="h-full w-full"
      role="img"
      aria-label="Asan — 3D avatar"
    />
  );
}
