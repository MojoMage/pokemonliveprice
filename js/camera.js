// Camera access: start/stop the rear camera, grab frames, map the on-screen guide
// to real camera pixels, and switch the phone's light on for dim rooms.

export function createCamera(video) {
  let stream = null;
  let track = null;

  async function start() {
    if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('no camera support'), { name: 'NotSupportedError' });
    stop();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    video.srcObject = stream;
    await video.play().catch(() => {});
    track = stream.getVideoTracks()[0] ?? null;
    try {
      const caps = track?.getCapabilities?.() ?? {};
      if (Array.isArray(caps.focusMode) && caps.focusMode.includes('continuous')) {
        await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
      }
    } catch { /* focus control is optional */ }
    if (!video.videoWidth) await new Promise((r) => video.addEventListener('loadedmetadata', r, { once: true }));
    return true;
  }

  function stop() {
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
    track = null;
    video.srcObject = null;
  }

  const isOn = () => !!stream && video.videoWidth > 0;

  /** Copy the current camera frame into `canvas` at full camera resolution. */
  function grab(canvas) {
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext('2d', { willReadFrequently: true }).drawImage(video, 0, 0);
    return canvas;
  }

  /** Where an on-screen element (the guide frame) sits in camera pixels. The video is shown "cover"-fitted. */
  function toVideoRect(el) {
    const v = video.getBoundingClientRect();
    const g = el.getBoundingClientRect();
    const scale = Math.max(v.width / video.videoWidth, v.height / video.videoHeight);
    const offX = (video.videoWidth * scale - v.width) / 2;
    const offY = (video.videoHeight * scale - v.height) / 2;
    return {
      x: (g.left - v.left + offX) / scale,
      y: (g.top - v.top + offY) / scale,
      w: g.width / scale,
      h: g.height / scale,
    };
  }

  const hasTorch = () => !!track?.getCapabilities?.().torch;
  async function setTorch(on) {
    if (!hasTorch()) return false;
    try {
      await track.applyConstraints({ advanced: [{ torch: !!on }] });
      return true;
    } catch {
      return false;
    }
  }

  return { start, stop, isOn, grab, toVideoRect, hasTorch, setTorch };
}

/** Load a picked photo file into a canvas (downscaled so huge phone photos stay fast). */
export async function fileToCanvas(file, maxSide = 2000) {
  let source;
  try {
    source = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    source = await new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('That file is not a picture we can open.'));
      img.src = URL.createObjectURL(file);
    });
  }
  const w = source.width || source.naturalWidth;
  const h = source.height || source.naturalHeight;
  const k = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}
