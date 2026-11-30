const trackingComponent = 'cinema-phone-tracking';

export function registerPhoneTracking(aframe) {
  if (aframe.components[trackingComponent]) return;
  const { Euler, MathUtils, Quaternion, Vector3 } = aframe.THREE;

  aframe.registerComponent(trackingComponent, {
    init() {
      this.landscape = window.matchMedia('(orientation: landscape)');
      this.angles = new Euler(0, 0, 0, 'YXZ');
      this.devicePose = new Quaternion();
      this.cameraMount = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);
      this.screenRotation = new Quaternion();
      this.yawCorrection = new Quaternion();
      this.forward = new Vector3();
      this.screenAxis = new Vector3(0, 0, 1);
      this.up = new Vector3(0, 1, 0);

      this.ready = new Promise(resolve => {
        this.readOrientation = event => {
          if (![event.alpha, event.beta, event.gamma].every(Number.isFinite)) return;
          this.reading = event;
          resolve();
        };
      });
      window.addEventListener('deviceorientation', this.readOrientation);
    },

    start() {
      this.previousPose = this.el.object3D.quaternion.clone();
      this.previousLookControls = this.el.getAttribute('look-controls').enabled;
      this.el.setAttribute('look-controls', 'enabled', false);
    },

    tick() {
      if (!this.previousPose || !this.landscape.matches) return;
      const { alpha, beta, gamma } = this.reading;
      const screenAngle = screen.orientation?.angle ?? window.orientation ?? 0;
      const radians = MathUtils.degToRad;

      // Convert the device angles into a camera pose relative to the landscape display.
      this.angles.set(radians(beta), radians(alpha), radians(-gamma));
      this.screenRotation.setFromAxisAngle(this.screenAxis, -radians(screenAngle));
      this.devicePose.setFromEuler(this.angles).multiply(this.cameraMount).multiply(this.screenRotation);

      if (!this.centered) {
        // Use the first forward heading as the seat's center, preserving pitch and roll.
        this.forward.set(0, 0, -1).applyQuaternion(this.devicePose);
        if (Math.hypot(this.forward.x, this.forward.z) < 0.1) return;
        const yaw = Math.atan2(-this.forward.x, -this.forward.z);
        this.yawCorrection.setFromAxisAngle(this.up, -yaw);
        this.centered = true;
      }
      this.el.object3D.quaternion.copy(this.devicePose).premultiply(this.yawCorrection);
    },

    remove() {
      window.removeEventListener('deviceorientation', this.readOrientation);
      if (!this.previousPose) return;
      this.el.object3D.quaternion.copy(this.previousPose);
      this.el.setAttribute('look-controls', 'enabled', this.previousLookControls);
    },
  });
}

function renderStereo(scene, camera) {
  const { renderer } = scene;
  const { StereoCamera, Vector2, Vector4 } = AFRAME.THREE;
  const stereo = new StereoCamera();
  stereo.aspect = 0.5;
  const size = new Vector2();
  const viewport = new Vector4();
  const scissor = new Vector4();
  const render = renderer.render;
  const pixelRatio = renderer.getPixelRatio();
  const previousFov = camera.getAttribute('camera').fov;
  camera.setAttribute('camera', 'fov', 75);
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));

  renderer.render = function (renderScene, centerCamera) {
    if (renderScene !== scene.object3D || centerCamera !== scene.camera || renderer.xr.isPresenting) {
      return render.call(renderer, renderScene, centerCamera);
    }
    centerCamera.updateWorldMatrix(true, false);
    stereo.update(centerCamera);
    renderer.getSize(size);
    renderer.getViewport(viewport);
    renderer.getScissor(scissor);
    const scissorTest = renderer.getScissorTest();
    const autoClear = renderer.autoClear;
    const leftWidth = Math.floor(size.x / 2);

    try {
      renderer.autoClear = false;
      renderer.setScissorTest(false);
      renderer.clear();
      renderer.setScissorTest(true);
      renderer.setViewport(0, 0, leftWidth, size.y);
      renderer.setScissor(0, 0, leftWidth, size.y);
      render.call(renderer, renderScene, stereo.cameraL);
      renderer.setViewport(leftWidth, 0, size.x - leftWidth, size.y);
      renderer.setScissor(leftWidth, 0, size.x - leftWidth, size.y);
      render.call(renderer, renderScene, stereo.cameraR);
    } finally {
      renderer.setViewport(viewport);
      renderer.setScissor(scissor);
      renderer.setScissorTest(scissorTest);
      renderer.autoClear = autoClear;
    }
  };

  return () => {
    renderer.render = render;
    renderer.setPixelRatio(pixelRatio);
    camera.setAttribute('camera', 'fov', previousFov);
  };
}

export async function enterPhoneVR(scene, camera, stage) {
  if (!window.isSecureContext || !window.DeviceOrientationEvent) {
    throw new Error('Abra a sala por HTTPS em um celular com sensor de movimento.');
  }

  let ownsFullscreen = false;
  let lockedOrientation = false;
  let restoreRenderer;
  let sensorTimeout;

  async function stop() {
    stage.removeAttribute('data-phone-vr');
    camera.removeAttribute(trackingComponent);
    restoreRenderer?.();
    if (lockedOrientation) screen.orientation.unlock();
    scene.resize();
    if (ownsFullscreen && document.fullscreenElement === stage) {
      await document.exitFullscreen();
    }
  }

  try {
    // Start both requests in the same tap. Fullscreen can consume the user activation.
    const permission = DeviceOrientationEvent.requestPermission?.().catch(() => 'denied') ?? 'granted';
    const fullscreen = document.fullscreenElement !== stage && stage.requestFullscreen?.({ navigationUI: 'hide' })
      .then(() => { ownsFullscreen = true; }, () => {});
    camera.setAttribute(trackingComponent, '');
    const tracking = camera.components[trackingComponent];
    const [granted] = await Promise.all([permission, fullscreen]);
    if (granted !== 'granted') throw new Error('Permita o acesso ao movimento do celular para usar o Modo VR.');

    if (document.fullscreenElement === stage && screen.orientation?.lock) {
      await screen.orientation.lock('landscape').then(() => { lockedOrientation = true; }, () => {});
    }
    await Promise.race([tracking.ready, new Promise((_, reject) => {
      sensorTimeout = setTimeout(() => reject(new Error('O navegador não enviou dados de movimento. Verifique a permissão e tente de novo.')), 3000);
    })]);
    if (ownsFullscreen && document.fullscreenElement !== stage) {
      await stop();
      return null;
    }

    tracking.start();
    restoreRenderer = renderStereo(scene, camera);
    stage.setAttribute('data-phone-vr', '');
    scene.resize();
    return { stop, landscape: tracking.landscape, fullscreen: document.fullscreenElement === stage };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(sensorTimeout);
  }
}
