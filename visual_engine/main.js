import * as THREE from '../node_modules/three/build/three.module.js';

let renderer, scene, camera;
let storyData = null;
let subtitlesData = null;
let lipSyncData = [];
let worldWidth = 10 * (16 / 9);
const WORLD_HEIGHT = 10;

// Illustrated scene planes: sceneMeshes[sceneIdx] = [Mesh, ...]
const sceneMeshes = [];
let narratorHeroMesh = null;
let narratorHeroRim = null;
let narratorPipGroup = null;
let ambientParticles = null;
let ambientPositions = null;
let routeArcMesh = null;

const texLoader = new THREE.TextureLoader();

function parseAspect(aspectRatio) {
  if (aspectRatio === '9:16') return 9 / 16;
  if (aspectRatio === '1:1') return 1;
  return 16 / 9;
}

function loadTex(path) {
  const tex = texLoader.load(path);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildNarratorCards(narratorImagePath) {
  const tex = loadTex(narratorImagePath || '../assets/narrator.png');

  // Full-screen cover-fit Hero Narrator
  const coverScale = Math.max(worldWidth, WORLD_HEIGHT) * 1.08;
  const heroGeo = new THREE.PlaneGeometry(coverScale, coverScale);
  const heroMat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  });
  narratorHeroMesh = new THREE.Mesh(heroGeo, heroMat);
  narratorHeroMesh.position.set(0, 0, 3.0);
  scene.add(narratorHeroMesh);

  // Subtle warm golden rim glow behind hero
  const rimGeo = new THREE.CircleGeometry(Math.min(worldWidth, WORLD_HEIGHT) * 0.45, 48);
  const rimMat = new THREE.MeshBasicMaterial({
    color: 0xD4A373,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
  });
  narratorHeroRim = new THREE.Mesh(rimGeo, rimMat);
  narratorHeroRim.position.set(0, 0, 2.8);
  scene.add(narratorHeroRim);

  // Clean circular Picture-in-Picture (PiP) host badge in top-left safe zone
  narratorPipGroup = new THREE.Group();
  const pipRadius = Math.min(worldWidth, WORLD_HEIGHT) * 0.115;

  const pipBorder = new THREE.Mesh(
    new THREE.CircleGeometry(pipRadius * 1.08, 48),
    new THREE.MeshBasicMaterial({ color: 0xD4A373, transparent: true, opacity: 0.95, depthWrite: false })
  );
  pipBorder.position.z = 0;

  const pipAvatar = new THREE.Mesh(
    new THREE.CircleGeometry(pipRadius, 48),
    new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 1.0, depthWrite: false })
  );
  pipAvatar.position.z = 0.05;

  narratorPipGroup.add(pipBorder, pipAvatar);
  narratorPipGroup.position.set(
    -worldWidth / 2 + pipRadius * 1.55,
    WORLD_HEIGHT / 2 - pipRadius * 1.65,
    6.0
  );
  scene.add(narratorPipGroup);
}

function buildSceneIllustrations() {
  sceneMeshes.length = 0;
  const scenes = storyData?.scenes || [];
  // Cover-fit math for 1:1 square illustrations + 12% margin for Ken Burns
  const coverSize = Math.max(worldWidth, WORLD_HEIGHT) * 1.12;

  for (let sIdx = 0; sIdx < scenes.length; sIdx++) {
    const imgs = scenes[sIdx].images || [];
    const meshes = imgs.map((imgPath, i) => {
      const tex = loadTex(imgPath);
      const geo = new THREE.PlaneGeometry(coverSize, coverSize);
      const mat = new THREE.MeshBasicMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(0, 0, 0.5 + i * 0.1);
      scene.add(mesh);
      return mesh;
    });
    sceneMeshes.push(meshes);
  }

  // Animated glowing golden route arc overlay for Scene 1 (Ethiopia -> Yemen)
  const arcGeo = new THREE.RingGeometry(1.8, 1.92, 48, 1, 0, Math.PI * 0.65);
  const arcMat = new THREE.MeshBasicMaterial({
    color: 0xD4A373,
    transparent: true,
    opacity: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  routeArcMesh = new THREE.Mesh(arcGeo, arcMat);
  routeArcMesh.position.set(0, -0.3, 2.2);
  routeArcMesh.rotation.z = 0.4;
  scene.add(routeArcMesh);
}

function buildAmbientParticles() {
  const count = 90;
  const positions = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    positions[i * 3] = (Math.random() - 0.5) * worldWidth * 1.2;
    positions[i * 3 + 1] = (Math.random() - 0.5) * WORLD_HEIGHT * 1.2;
    positions[i * 3 + 2] = 4.5;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xF5EFE6,
    size: 0.09,
    transparent: true,
    opacity: 0.35,
    depthWrite: false,
  });
  ambientPositions = positions;
  ambientParticles = new THREE.Points(geo, mat);
  scene.add(ambientParticles);
}

function updateSubtitles(currentTime) {
  const box = document.getElementById('subtitle-box');
  if (!subtitlesData || !subtitlesData.words || subtitlesData.words.length === 0) {
    box.innerHTML = '';
    return;
  }

  const words = subtitlesData.words;
  const chunkSize = 6;
  let activeIdx = words.findIndex((w) => currentTime >= w.start && currentTime <= w.end);
  if (activeIdx === -1) {
    for (let i = words.length - 1; i >= 0; i--) {
      if (currentTime >= words[i].start) {
        activeIdx = i;
        break;
      }
    }
  }
  if (activeIdx === -1) activeIdx = 0;

  const chunkIndex = Math.floor(activeIdx / chunkSize);
  const startIdx = chunkIndex * chunkSize;
  const chunk = words.slice(startIdx, Math.min(startIdx + chunkSize, words.length));

  // Explicitly join words with spaces (" ") so words never stick together
  box.innerHTML = chunk
    .map((w) => {
      let cls = 'sub-word';
      if (currentTime >= w.start && currentTime <= w.end) cls += ' active';
      else if (currentTime > w.end) cls += ' spoken';
      return `<span class="${cls}">${w.word}</span>`;
    })
    .join(' ');
}

window.setupScene = function (story, subtitles, aspectRatio = '16:9', lipSync = []) {
  storyData = story;
  subtitlesData = subtitles;
  lipSyncData = Array.isArray(lipSync) ? lipSync : [];

  const container = document.getElementById('canvas-container');
  container.innerHTML = '';

  const aspect = parseAspect(aspectRatio);
  worldWidth = WORLD_HEIGHT * aspect;

  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.setPixelRatio(1);
  container.appendChild(renderer.domElement);

  scene = new THREE.Scene();
  scene.background = new THREE.Color(0x2C1A12);

  camera = new THREE.OrthographicCamera(
    -worldWidth / 2,
    worldWidth / 2,
    WORLD_HEIGHT / 2,
    -WORLD_HEIGHT / 2,
    0.1,
    100
  );
  camera.position.z = 10;

  buildSceneIllustrations();
  buildNarratorCards(storyData?.narrator_image);
  buildAmbientParticles();

  window.renderFrame(0, 30);
};

window.renderFrame = function (frameNumber, fps = 30) {
  if (!renderer || !scene || !camera) return;
  const t = frameNumber / fps;

  // Determine active scene
  let sceneIdx = 0;
  let activeLabel = '';
  let sceneStart = 0;
  let sceneEnd = 10;

  if (subtitlesData && subtitlesData.scenes) {
    for (let i = 0; i < subtitlesData.scenes.length; i++) {
      const s = subtitlesData.scenes[i];
      if (t >= s.start && t <= s.end) {
        sceneIdx = i;
        activeLabel = s.label || '';
        sceneStart = s.start;
        sceneEnd = s.end;
        break;
      }
      if (t > s.end) {
        sceneIdx = i;
        activeLabel = s.label || '';
        sceneStart = s.start;
        sceneEnd = s.end;
      }
    }
  }

  const sceneDur = Math.max(0.001, sceneEnd - sceneStart);
  const sceneProgress = Math.min(1, Math.max(0, (t - sceneStart) / sceneDur));

  // Top badge
  const badge = document.getElementById('scene-badge');
  if (activeLabel) {
    badge.textContent = activeLabel;
    badge.style.opacity = '1';
  } else {
    badge.style.opacity = '0';
  }

  // Outro card
  const outroCard = document.getElementById('outro-card');
  outroCard.style.opacity = sceneIdx === 4 ? '1' : '0';

  // 0.7s smooth cross-dissolve between scenes and sub-images + Ken Burns motion
  const fadeDur = 0.7;
  for (let sIdx = 0; sIdx < sceneMeshes.length; sIdx++) {
    const meshes = sceneMeshes[sIdx];
    const isCurrent = sIdx === sceneIdx;

    for (let mIdx = 0; mIdx < meshes.length; mIdx++) {
      const mesh = meshes[mIdx];
      let targetOpacity = 0;

      if (isCurrent) {
        if (meshes.length === 1) {
          targetOpacity = Math.min(1, (t - sceneStart) / fadeDur);
        } else {
          // Cross-dissolve halfway through the scene
          const half = 0.5;
          if (mIdx === 0) {
            const fadeIn = Math.min(1, (t - sceneStart) / fadeDur);
            const fadeOut = sceneProgress > half ? Math.max(0, 1 - (sceneProgress - half) / 0.15) : 1;
            targetOpacity = Math.min(fadeIn, fadeOut);
          } else {
            targetOpacity = sceneProgress > half ? Math.min(1, (sceneProgress - half) / 0.15) : 0;
          }
        }
      }

      mesh.material.opacity = targetOpacity;
      mesh.visible = targetOpacity > 0.01;

      if (mesh.visible) {
        // Ken Burns zoom & pan within the 12% cover-fit margin
        const zoom = 1.0 + sceneProgress * 0.07;
        mesh.scale.setScalar(zoom);
        if (sIdx === 3) {
          // Scene 4: slow upward camera pan
          mesh.position.y = -0.35 + sceneProgress * 0.7;
          mesh.position.x = 0;
        } else {
          mesh.position.x = Math.sin(sceneProgress * Math.PI) * (sIdx % 2 === 0 ? 0.35 : -0.35);
          mesh.position.y = 0;
        }
      }
    }
  }

  // Scene 1 glowing golden route arc overlay
  if (routeArcMesh) {
    routeArcMesh.visible = sceneIdx === 0 && sceneProgress > 0.45;
    routeArcMesh.material.opacity = sceneIdx === 0 ? Math.min(0.85, Math.max(0, (sceneProgress - 0.45) * 2.5)) : 0;
  }

  // Narrator Hero (0s-3.5s intro & Scene 5 outro) vs PiP (B-roll)
  const amp = lipSyncData[frameNumber] || 0;
  const isIntroHero = sceneIdx === 0 && t < 3.5;
  const isOutroHero = sceneIdx === 4;
  const heroOpacity = isIntroHero
    ? t > 2.8 ? Math.max(0, 1 - (t - 2.8) / 0.7) : 1
    : isOutroHero
    ? Math.min(1, Math.max(0, (sceneProgress - 0.35) / 0.25))
    : 0;

  if (narratorHeroMesh && narratorHeroRim) {
    narratorHeroMesh.material.opacity = heroOpacity;
    narratorHeroMesh.visible = heroOpacity > 0.01;
    narratorHeroRim.visible = narratorHeroMesh.visible;
    narratorHeroRim.material.opacity = heroOpacity * 0.18;

    const breathZoom = 1.0 + (Math.sin(t * 1.8) * 0.5 + 0.5) * 0.06;
    narratorHeroMesh.scale.setScalar(breathZoom);
    narratorHeroMesh.position.x = Math.sin(t * 0.9) * 0.12;
  }

  if (narratorPipGroup) {
    const showPip = heroOpacity < 0.5;
    narratorPipGroup.visible = showPip;
    const pipScale = 1.0 + amp * 0.06 + Math.sin(t * 2.0) * 0.015;
    narratorPipGroup.scale.setScalar(pipScale);
  }

  // Ambient floating particles (rising steam in Scene 4, warm dust otherwise)
  if (ambientParticles && ambientPositions) {
    const count = ambientPositions.length / 3;
    const speedY = sceneIdx === 3 ? 1.4 : 0.35;
    for (let i = 0; i < count; i++) {
      ambientPositions[i * 3 + 1] += speedY * (1 / fps);
      if (ambientPositions[i * 3 + 1] > WORLD_HEIGHT * 0.6) {
        ambientPositions[i * 3 + 1] = -WORLD_HEIGHT * 0.6;
      }
    }
    ambientParticles.geometry.attributes.position.needsUpdate = true;
  }

  updateSubtitles(t);
  renderer.render(scene, camera);
};
