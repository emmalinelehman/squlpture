// Material presets ported from reference/material-test.html. Phase 1 uses frosted resin only;
// the picker and tints arrive in Phase 5.

import * as THREE from 'three';

export type MaterialId = 'resin' | 'petg' | 'silk' | 'glaze';

export function makeMaterial(id: MaterialId, tint: string): THREE.MeshPhysicalMaterial {
  const c = new THREE.Color(tint);
  let m: THREE.MeshPhysicalMaterial;
  switch (id) {
    case 'resin':
      m = new THREE.MeshPhysicalMaterial({ color: c, transmission: 0.8, roughness: 0.4, thickness: 1.4, ior: 1.5, attenuationColor: c, attenuationDistance: 1.4, clearcoat: 0.4, clearcoatRoughness: 0.25 });
      break;
    case 'petg':
      m = new THREE.MeshPhysicalMaterial({ color: 0xffffff, transmission: 1, roughness: 0.05, thickness: 1.0, ior: 1.57, attenuationColor: c, attenuationDistance: 0.8, clearcoat: 1, clearcoatRoughness: 0.04 });
      break;
    case 'silk':
      m = new THREE.MeshPhysicalMaterial({ color: c, metalness: 0.72, roughness: 0.27, clearcoat: 0.6, clearcoatRoughness: 0.2, anisotropy: 0.7, iridescence: 0.15 });
      break;
    case 'glaze':
      m = new THREE.MeshPhysicalMaterial({ color: c, roughness: 0.55, clearcoat: 1, clearcoatRoughness: 0.04 });
      break;
  }
  m.side = THREE.DoubleSide;
  return m;
}
