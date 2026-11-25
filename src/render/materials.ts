// Material presets ported from reference/material-test.html (SPEC.md 5). Named after real
// print materials so the preview roughly matches the print.

import * as THREE from 'three';

import { MATERIALS, type MaterialId } from './looks';

export * from './looks';

/** `simple` = the performance fallback (SPEC.md 5): the translucent presets without
 *  transmission, which costs an extra render of the scene every frame. */
export function makeMaterial(id: MaterialId, tint: string, simple = false): THREE.MeshPhysicalMaterial {
  const c = new THREE.Color(tint);
  let m: THREE.MeshPhysicalMaterial;
  switch (simple && MATERIALS[id].translucent ? `${id}-simple` : id) {
    case 'resin-simple':
      // see-through like the resin preset, with soft, wide highlights
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, sheen: 0.6, sheenColor: c, sheenRoughness: 0.8, clearcoat: 0.15, clearcoatRoughness: 0.5, transparent: true, opacity: 0.62, envMapIntensity: 0.7 });
      break;
    case 'petg-simple':
      m = new THREE.MeshPhysicalMaterial({ color: c.clone().lerp(new THREE.Color(0xffffff), 0.5), roughness: 0.05, clearcoat: 1, clearcoatRoughness: 0.04, transparent: true, opacity: 0.42 });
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
