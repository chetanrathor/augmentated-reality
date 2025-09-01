import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { ARButton } from "three/examples/jsm/webxr/ARButton.js";

// React Camera + WebXR AR (hit-test) in a single component
// Notes:
// - Camera preview uses getUserMedia (works on localhost or HTTPS).
// - AR uses WebXR immersive-ar (Chrome/Android recommended). iOS Safari support varies; provide graceful fallback.
// - Features: open/close camera, switch front/back, capture PNG, torch toggle (if supported),
//             and an AR mode that lets you place floating cubes on real-world surfaces via hit-testing.

export default function CameraApp() {
  // --- Regular camera refs/state ---
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const [stream, setStream] = useState(null);
  const [facingMode, setFacingMode] = useState("user"); // 'user' | 'environment'
  const [error, setError] = useState("");
  const [photoURL, setPhotoURL] = useState("");
  const [torchSupported, setTorchSupported] = useState(false);
  const [torchOn, setTorchOn] = useState(false);

  // --- AR refs/state ---
  const arRootRef = useRef(null); // container used for DOM overlay + mounting button/canvas
  const rendererRef = useRef(null);
  const sceneRef = useRef(null);
  const cameraRef = useRef(null);
  const reticleRef = useRef(null);
  const hitTestSourceRef = useRef(null);
  const hitTestSourceRequestedRef = useRef(false);
  const controllerRef = useRef(null);
  const [xrSupported, setXrSupported] = useState(null); // null = unknown, boolean afterwards

  useEffect(() => {
    // Check WebXR support (AR)
    let mounted = true;
    if ("xr" in navigator && navigator.xr?.isSessionSupported) {
      navigator.xr.isSessionSupported("immersive-ar").then((ok) => {
        if (mounted) setXrSupported(!!ok);
      });
    } else {
      setXrSupported(false);
    }
    return () => {
      mounted = false;
      stopCamera();
      // Dispose AR renderer if any
      if (rendererRef.current) {
        rendererRef.current.setAnimationLoop(null);
        rendererRef.current.dispose();
        rendererRef.current = null;
      }
    };
  }, []);

  // ---------------- Camera functions -----------------
  async function openCamera(mode = facingMode) {
    setError("");
    setPhotoURL("");
    try {
      stopCamera();
      const constraints = {
        audio: false,
        video: {
          facingMode: { ideal: mode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
      };
      const mediaStream = await navigator.mediaDevices.getUserMedia(constraints);
      setStream(mediaStream);
      if (videoRef.current) {
        videoRef.current.srcObject = mediaStream;
        await videoRef.current.play();
      }
      const videoTrack = mediaStream.getVideoTracks?.()[0];
      const caps = videoTrack?.getCapabilities?.();
      const supportsTorch = Boolean(caps && "torch" in caps);
      setTorchSupported(supportsTorch);
      setTorchOn(false);
    } catch (e) {
      console.error(e);
      if (e?.name === "NotAllowedError") {
        setError("Camera permission denied. Allow access and try again (HTTPS or localhost).");
      } else if (e?.name === "NotFoundError") {
        setError("No camera found on this device.");
      } else {
        setError(e?.message || "Unable to open the camera.");
      }
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach((t) => t.stop());
      setStream(null);
    }
  }

  async function switchCamera() {
    const next = facingMode === "user" ? "environment" : "user";
    setFacingMode(next);
    await openCamera(next);
  }

  function capturePhoto() {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const canvas = canvasRef.current;
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return;
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(video, 0, 0, w, h);
    const url = canvas.toDataURL("image/png");
    setPhotoURL(url);
  }

  async function toggleTorch() {
    if (!stream) return;
    try {
      const track = stream.getVideoTracks?.()[0];
      if (!track) return;
      const caps = track.getCapabilities?.();
      if (!caps || !("torch" in caps)) return;
      await track.applyConstraints({ advanced: [{ torch: !torchOn }] });
      setTorchOn((v) => !v);
    } catch (e) {
      console.warn("Torch control failed:", e);
    }
  }

  // ---------------- WebXR AR setup -----------------
  function initThreeIfNeeded() {
    if (rendererRef.current || !arRootRef.current) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.xr.enabled = true;
    rendererRef.current = renderer;

    const scene = new THREE.Scene();
    sceneRef.current = scene;

    const camera = new THREE.PerspectiveCamera();
    cameraRef.current = camera;

    const light = new THREE.HemisphereLight(0xffffff, 0xbbbbff, 1);
    scene.add(light);

    // Reticle used for hit test placement
    const ringGeo = new THREE.RingGeometry(0.09, 0.1, 32).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const reticle = new THREE.Mesh(ringGeo, ringMat);
    reticle.matrixAutoUpdate = false;
    reticle.visible = false;
    scene.add(reticle);
    reticleRef.current = reticle;

    // Controller: tap to place an object where reticle sits
    const controller = renderer.xr.getController(0);
    controller.addEventListener("select", () => {
      if (!reticleRef.current) return;
      const ret = reticleRef.current;
      if (!ret.visible) return;
      const cube = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.08, 0.08),
        new THREE.MeshStandardMaterial({ color: 0x66ccff, metalness: 0.1, roughness: 0.8 })
      );
      cube.position.setFromMatrixPosition(ret.matrix);
      cube.quaternion.setFromRotationMatrix(ret.matrix);
      scene.add(cube);
    });
    scene.add(controller);

    // Mount the WebGL canvas into AR root
    arRootRef.current.appendChild(renderer.domElement);

    window.addEventListener("resize", onWindowResize);

    function onWindowResize() {
      renderer.setSize(window.innerWidth, window.innerHeight);
    }
  }

  function createARButton() {
    if (!rendererRef.current || !arRootRef.current) return null;
    // Remove existing AR buttons if any
    const existing = arRootRef.current.querySelector(".ar-button");
    if (existing) existing.remove();

    const btn = ARButton.createButton(rendererRef.current, {
      requiredFeatures: ["hit-test"],
      optionalFeatures: ["dom-overlay"],
      domOverlay: { root: arRootRef.current },
    });
    btn.classList.add("ar-button");
    return btn;
  }

  function startAR() {
    if (!xrSupported) return;
    initThreeIfNeeded();
    const btn = createARButton();
    if (btn && arRootRef.current) {
      arRootRef.current.appendChild(btn);
      btn.click(); // trigger the AR session prompt
    }

    // Animation loop with hit-test handling
    const renderer = rendererRef.current;
    const scene = sceneRef.current;

    renderer.setAnimationLoop((time, frame) => {
      if (!frame) {
        renderer.render(scene, cameraRef.current);
        return;
      }

      const session = renderer.xr.getSession();
      if (!hitTestSourceRequestedRef.current) {
        session.requestReferenceSpace("viewer").then((viewerSpace) => {
          session.requestHitTestSource({ space: viewerSpace }).then((source) => {
            hitTestSourceRef.current = source;
          });
        });
        session.addEventListener("end", () => {
          hitTestSourceRequestedRef.current = false;
          hitTestSourceRef.current = null;
          if (reticleRef.current) reticleRef.current.visible = false;
        });
        hitTestSourceRequestedRef.current = true;
      }

      const referenceSpace = renderer.xr.getReferenceSpace();
      const hitTestSource = hitTestSourceRef.current;

      if (hitTestSource) {
        const hitTestResults = frame.getHitTestResults(hitTestSource);
        if (hitTestResults.length) {
          const hit = hitTestResults[0];
          const pose = hit.getPose(referenceSpace);
          if (pose && reticleRef.current) {
            reticleRef.current.visible = true;
            reticleRef.current.matrix.fromArray(pose.transform.matrix);
          }
        } else if (reticleRef.current) {
          reticleRef.current.visible = false;
        }
      }

      renderer.render(scene, cameraRef.current);
    });
  }

  // ---------------- UI -----------------
  return (
    <div className="min-h-screen bg-gray-50 text-gray-900 p-6 flex flex-col items-center gap-6">
      <header className="w-full max-w-5xl">
        <h1 className="text-2xl md:text-3xl font-semibold">React Camera + AR</h1>
        <p className="text-sm text-gray-600 mt-1">
          Camera preview, capture & torch, plus WebXR AR placement with hit-testing (Chrome/Android recommended).
        </p>
      </header>

      <main className="w-full max-w-5xl grid gap-6">
        {/* Video Preview */}
        <div className="relative rounded-2xl overflow-hidden bg-black shadow">
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full h-[42vh] object-contain bg-black"
          />
          {!stream && (
            <div className="absolute inset-0 flex items-center justify-center text-white/80 text-sm">
              Camera is off
            </div>
          )}
        </div>

        {/* Controls */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => openCamera()}
            className="px-4 py-2 rounded-2xl bg-blue-600 text-white shadow hover:brightness-110"
          >
            Open Camera ({facingMode === "user" ? "Front" : "Back"})
          </button>
          <button
            onClick={stopCamera}
            className="px-4 py-2 rounded-2xl bg-gray-200 shadow hover:bg-gray-300"
            disabled={!stream}
          >
            Stop
          </button>
          <button
            onClick={switchCamera}
            className="px-4 py-2 rounded-2xl bg-indigo-600 text-white shadow hover:brightness-110"
          >
            Switch Camera
          </button>
          <button
            onClick={capturePhoto}
            className="px-4 py-2 rounded-2xl bg-emerald-600 text-white shadow hover:brightness-110"
            disabled={!stream}
          >
            Capture Photo
          </button>
          <button
            onClick={toggleTorch}
            className={`px-4 py-2 rounded-2xl shadow ${
              torchOn ? "bg-yellow-500 text-black" : "bg-yellow-200 text-black"
            } ${torchSupported ? "" : "opacity-50 cursor-not-allowed"}`}
            disabled={!torchSupported || !stream}
            title={torchSupported ? "Toggle flashlight" : "Torch not supported on this device"}
          >
            {torchOn ? "Torch On" : "Torch Off"}
          </button>
        </div>

        {error && (
          <div className="p-3 rounded-xl bg-red-50 text-red-700 border border-red-200">
            {error}
          </div>
        )}

        {/* Capture Output */}
        <section className="grid md:grid-cols-2 gap-4 items-start">
          <div className="space-y-2">
            <h2 className="font-medium">Latest Capture</h2>
            {photoURL ? (
              <img
                src={photoURL}
                alt="Captured"
                className="w-full rounded-xl shadow"
              />
            ) : (
              <div className="h-48 rounded-xl bg-white border border-gray-200 flex items-center justify-center text-gray-400">
                No photo captured yet
              </div>
            )}
            {photoURL && (
              <a
                href={photoURL}
                download={`photo-${Date.now()}.png`}
                className="inline-block px-4 py-2 rounded-2xl bg-gray-900 text-white shadow hover:brightness-110"
              >
                Download PNG
              </a>
            )}
          </div>

          {/* Hidden canvas used for captures */}
          <canvas ref={canvasRef} className="hidden" />
        </section>

        {/* AR Section */}
        <section className="grid gap-3">
          <h2 className="font-medium">AR Mode (WebXR)</h2>
          {xrSupported === false && (
            <div className="p-3 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-sm">
              WebXR immersive-ar is not supported in this browser/device. Try Chrome on an Android device. On iOS, consider using a
              model-viewer or third‑party WebAR solution.
            </div>
          )}

          <div
            ref={arRootRef}
            className="relative w-full h-[52vh] rounded-2xl bg-black/90 text-white flex items-center justify-center shadow overflow-hidden"
          >
            <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-white/80 text-sm">
              Tap "Enter AR"; move your phone to find a surface. Tap to place cubes.
            </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={startAR}
              disabled={!xrSupported}
              className={`px-4 py-2 rounded-2xl shadow ${
                xrSupported ? "bg-purple-600 text-white hover:brightness-110" : "bg-gray-200 text-gray-500"
              }`}
              title={xrSupported ? "Start AR session" : "WebXR AR not supported"}
            >
              Enter AR
            </button>
          </div>
        </section>
      </main>

      <footer className="text-xs text-gray-500 mt-8 text-center">
        Tip: AR requires HTTPS and device support for WebXR (immersive-ar). Chrome/Android recommended. Move the device to detect planes, then tap to place cubes.
      </footer>
    </div>
  );
}
