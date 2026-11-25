// Material presets ported from reference/material-test.html (SPEC.md 5). Named after real
// print materials so the preview roughly matches the print.

import * as THREE from 'three';

import type { MaterialId } from './looks';

export * from './looks';

/** `simple`: while the camera runs, and in the performance fallback (SPEC.md 5). Hand tracking
 *  shares the GPU, so every preset drops what costs most: transmission (an extra render of
 *  the scene every frame), clearcoat, sheen, anisotropy and iridescence (each a second
 *  lighting pass in the shader). Three.js only compiles those in when they are above 0. */
export function makeMaterial(id: MaterialId, tint: string, simple = false): THREE.MeshPhysicalMaterial {
  const c = new THREE.Color(tint);
  let m: THREE.MeshPhysicalMaterial;
  switch (simple ? `${id}-simple` : id) {
    case 'resin-simple':
      // see-through like the resin preset, with soft, wide highlights
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, transparent: true, opacity: 0.62, envMapIntensity: 0.75 });
      break;
    case 'petg-simple':
      m = new THREE.MeshPhysicalMaterial({ color: c.clone().lerp(new THREE.Color(0xffffff), 0.5), roughness: 0.12, transparent: true, opacity: 0.42 });
      break;
    case 'silk-simple':
      m = new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.72, roughness: 0.3 });
      break;
    case 'glaze-simple':
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.3 });
      break;
    case 'resin':
      m = new THREE.MeshPhysicalMaterial({ color: c, transmission: 0.85, roughness: 0.5, thickness: 1.4, ior: 1.45, attenuationColor: c, attenuationDistance: 1.6, clearcoat: 0.15, clearcoatRoughness: 0.5, envMapIntensity: 0.8 });
      break;
    case 'petg':
      m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, transmission: 1, roughness: 0.05, thickness: 1.0, ior: 1.57, attenuationColor: c, attenuationDistance: 0.8, clearcoat: 1, clearcoatRoughness: 0.04 });
      break;
    case 'silk':
      m = new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.72, roughness: 0.27, clearcoat: 0.6, clearcoatRoughness: 0.2, anisotropy: 0.7, iridescence: 0.15 });
      break;
    default: // glaze
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, clearcoat: 1, clearcoatRoughness: 0.04 });
      break;
  }
  // the clay's surface is closed and faces outward everywhere, inside a vessel too, so only
  // front faces are drawn: with a see-through material the back faces showed as dark speckle
  m.side = THREE.FrontSide;
  m.vertexColors = true; // white, except the overhang tint
  return m;
}
