import { createVisibleDepthSampler } from "./depth-sampler.js";
import {
  createRenderingModeButton,
  parseViewState,
  setupAutoload,
  setupCopyState,
  setupFullscreen,
  setupHelp
} from "./ui.js";

export function mountPlyViewer(viewer, cameraSyncRegistry) {
  var canvas = viewer.querySelector(".pub-ply-viewer__canvas");
  var placeholder = viewer.querySelector(".pub-ply-viewer__placeholder");
  var loadButton = viewer.querySelector(".pub-ply-viewer__load");
  var status = viewer.querySelector(".pub-ply-viewer__status");
  var viewerControls = viewer.querySelector(".pub-ply-viewer__controls");
  var savePreviewButton = viewer.querySelector(".pub-ply-viewer__save-preview");
  var fullscreenButtonElement = viewer.querySelector(".pub-ply-viewer__fullscreen");
  var resetButton = viewer.querySelector(".pub-ply-viewer__reset");
  var statePanel = viewer.querySelector(".pub-ply-viewer__state");
  var stateOutput = viewer.querySelector(".pub-ply-viewer__state-output");
  var copyStateButton = viewer.querySelector(".pub-ply-viewer__copy-state");
  var helpButton = viewer.querySelector(".pub-ply-viewer__help");
  var helpPanel = viewer.querySelector(".pub-ply-viewer__help-panel");
  var cameraSyncGroup = cameraSyncRegistry.get(viewer.dataset.cameraSyncGroup);
  var showTriangleCount = viewer.dataset.showTriangleCount === "true";
  var fullscreenButton = viewer.dataset.fullscreenButton === "true";
  var hasStarted = false;
  var sourceLoader = null;
  var configuredViewState = parseViewState(viewer, stateOutput);
  var fullscreenSupported = setupFullscreen(viewer, fullscreenButtonElement, fullscreenButton);
  var lockUpAdjustment = viewer.dataset.lockUpVector === "true";

  var depthButton = createRenderingModeButton("Depth");
  var normalsButton = createRenderingModeButton("Normals");
  var wireframeButton = createRenderingModeButton("Wireframe");
  var defaultRenderingMode = viewer.dataset.defaultRenderMode;

  [depthButton, normalsButton, wireframeButton].forEach(function (button) {
    button.setAttribute("aria-pressed", String(button.textContent === defaultRenderingMode));
  });

  viewerControls.prepend(wireframeButton);
  viewerControls.prepend(normalsButton);
  viewerControls.prepend(depthButton);
  setupCopyState(copyStateButton, stateOutput);
  setupHelp(helpButton, helpPanel);

  function showStatus(message, state) {
    status.textContent = message;
    status.dataset.state = state || "loading";
    status.hidden = false;
  }

  function formatCount(count) {
    return new Intl.NumberFormat().format(count);
  }


  async function loadMesh() {
    if (hasStarted) {
      if (sourceLoader) {
        sourceLoader(viewer.dataset.plySrc);
      }
      return;
    }

    hasStarted = true;
    loadButton.disabled = true;
    viewer.dataset.state = "loading";
    showStatus("Preparing 3D viewer…");

    try {
      var modules = await Promise.all([
        import("three"),
        import("three/addons/controls/OrbitControls.js"),
        import("three/addons/loaders/PLYLoader.js")
      ]);
      var THREE = modules[0];
      var OrbitControls = modules[1].OrbitControls;
      var PLYLoader = modules[2].PLYLoader;
      var renderer = new THREE.WebGLRenderer({
        canvas: canvas,
        antialias: true,
        powerPreference: "high-performance"
      });
      var canSuspendContext = Boolean(renderer.getContext().getExtension("WEBGL_lose_context"));
      var scene = new THREE.Scene();
      var camera = new THREE.PerspectiveCamera(45, 1, 0.01, 1000);

      var initialUp = configuredViewState && configuredViewState.camera &&
        Array.isArray(configuredViewState.camera.up) ? configuredViewState.camera.up.map(Number) : null;

      if (initialUp && initialUp.length === 3 && initialUp.every(Number.isFinite)) {
        camera.up.fromArray(initialUp).normalize();
      }

      var controls = new OrbitControls(camera, canvas);
      var loader = new PLYLoader();
      var mesh = null;
      var colorMaterial = null;
      var depthMaterial = null;
      var normalMaterial = null;
      var wireframeOverlay = null;
      var sourceRequestId = 0;
      var visibleDepthSampler = createVisibleDepthSampler(THREE, renderer, camera);
      var cameraFrame = createCameraFrame();
      var targetRaycaster = new THREE.Raycaster();
      var targetPointer = new THREE.Vector2();
      var activeTouchPointers = new Set();
      var touchTapCandidate = null;
      var previousTouchTap = null;
      var lastTouchRetargetTime = 0;
      var upRollGesture = null;
      var cameraTransition = null;
      var motionFrame = null;
      var transitionQuaternion = new THREE.Quaternion();
      var orbitYAxis = new THREE.Vector3(0, 1, 0);
      var contextRecoveryPending = false;
      var contextSuspended = false;
      var triangleLabel = "";
      var applyingSyncedCamera = false;
      var viewportHeight = 1;
      var viewHeightFactor = 2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2);
      // OrbitControls derives its orbit basis from camera.up at construction.
      // Keep that basis stable while allowing explicit camera roll gestures.
      var worldUp = camera.up.clone();
      var savedCameraPosition = camera.position.clone();
      var savedCameraTarget = controls.target.clone();
      var savedCameraUp = camera.up.clone();

      alignCameraFrame();
      cameraFrame.visible = statePanel.open;
      scene.add(cameraFrame);

      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      scene.background = new THREE.Color(0xf2f3f5);

      var hemisphereLight = new THREE.HemisphereLight(0xffffff, 0x777a78, 0.7);
      var keyLight = new THREE.DirectionalLight(0xffffff, 2.2);
      var fillLight = new THREE.DirectionalLight(0xc5c8c7, 0.35);
      var cameraLightTarget = new THREE.Object3D();

      keyLight.position.set(-2.2, 3, 2.5);
      fillLight.position.set(2, -0.6, 1.5);
      cameraLightTarget.position.set(0, 0, -1);
      keyLight.target = cameraLightTarget;
      fillLight.target = cameraLightTarget;
      camera.add(keyLight, fillLight, cameraLightTarget);
      scene.add(camera, hemisphereLight);

      function render() {
        if (contextSuspended) {
          return;
        }

        if (mesh && depthMaterial && mesh.material === depthMaterial) {
          visibleDepthSampler.update(depthMaterial);
        }

        updateCameraFrame();
        renderer.render(scene, camera);

        if (contextRecoveryPending && !renderer.getContext().isContextLost()) {
          contextRecoveryPending = false;
          if (showTriangleCount) {
            showStatus(triangleLabel || "Graphics restored", "ready");
          } else {
            status.hidden = true;
          }
        }
      }

      function cameraSyncState() {
        return {
          position: camera.position.toArray(),
          target: controls.target.toArray(),
          up: camera.up.toArray()
        };
      }

      function syncOrbitUpAxis() {
        // OrbitControls r180 caches these quaternions when it is constructed.
        // Refresh them after changing camera.up so orbit gestures keep their direction.
        controls._quat.setFromUnitVectors(camera.up, orbitYAxis);
        controls._quatInverse.copy(controls._quat).invert();
      }

      function applySyncedCamera(state) {
        applyingSyncedCamera = true;
        camera.position.fromArray(state.position);
        controls.target.fromArray(state.target);
        camera.up.fromArray(state.up).normalize();
        syncOrbitUpAxis();
        controls.update();
        applyingSyncedCamera = false;
        render();
      }

      function publishCameraState() {
        if (!cameraSyncGroup || applyingSyncedCamera) {
          return;
        }

        cameraSyncGroup.state = cameraSyncState();
        cameraSyncGroup.members.forEach(function (member) {
          if (member !== applySyncedCamera) {
            member(cameraSyncGroup.state);
          }
        });
      }

      if (cameraSyncGroup) {
        cameraSyncGroup.members.add(applySyncedCamera);
      }

      function updateRenderingMode() {
        if (!mesh || !colorMaterial || !depthMaterial || !normalMaterial || !wireframeOverlay) {
          return;
        }

        var showDepth = depthButton.getAttribute("aria-pressed") === "true";
        var showNormals = normalsButton.getAttribute("aria-pressed") === "true";
        var showWireframe = wireframeButton.getAttribute("aria-pressed") === "true";

        mesh.material = showDepth ? depthMaterial : (showNormals ? normalMaterial : colorMaterial);
        mesh.visible = !showWireframe;
        wireframeOverlay.visible = showWireframe;
        render();
      }

      function toggleRenderingMode(button) {
        var isPressed = button.getAttribute("aria-pressed") === "true";
        var willBePressed = !isPressed;

        button.setAttribute("aria-pressed", String(willBePressed));
        if (willBePressed) {
          [depthButton, normalsButton, wireframeButton].forEach(function (modeButton) {
            if (modeButton !== button) {
              modeButton.setAttribute("aria-pressed", "false");
            }
          });
        }
        updateRenderingMode();
      }

      depthButton.addEventListener("click", function () {
        toggleRenderingMode(depthButton);
      });
      normalsButton.addEventListener("click", function () {
        toggleRenderingMode(normalsButton);
      });
      wireframeButton.addEventListener("click", function () {
        toggleRenderingMode(wireframeButton);
      });

      function renderPreviewBlob() {
        var previousFrameVisibility = cameraFrame.visible;

        cameraFrame.visible = false;
        renderer.setRenderTarget(null);
        renderer.render(scene, camera);

        return new Promise(function (resolve, reject) {
          function restoreViewer() {
            cameraFrame.visible = previousFrameVisibility;
            render();
          }

          try {
            canvas.toBlob(function (blob) {
              restoreViewer();

              if (blob) {
                resolve(blob);
              } else {
                reject(new Error("Could not encode the image."));
              }
            }, "image/jpeg", 0.98);
          } catch (error) {
            restoreViewer();
            reject(error);
          }
        });
      }

      async function savePreviewBlob(blob) {
        var filename = viewer.dataset.previewFilename || "mesh_viewer.jpg";

        if (window.showSaveFilePicker && window.isSecureContext) {
          var fileHandle = await window.showSaveFilePicker({
            id: "ply-viewer-preview",
            suggestedName: filename,
            types: [{
              description: "JPEG image",
              accept: { "image/jpeg": [".jpg", ".jpeg"] }
            }]
          });
          var writable = await fileHandle.createWritable();

          await writable.write(blob);
          await writable.close();
          return "saved";
        }

        var downloadUrl = URL.createObjectURL(blob);
        var downloadLink = document.createElement("a");

        downloadLink.href = downloadUrl;
        downloadLink.download = filename;
        downloadLink.click();
        window.setTimeout(function () {
          URL.revokeObjectURL(downloadUrl);
        }, 1000);
        return "downloaded";
      }

      function requestMotionFrame() {
        if (motionFrame === null) {
          motionFrame = window.requestAnimationFrame(updateMotion);
        }
      }

      function startCameraTransition(position, target, up) {
        var fromUp = up ? camera.up.clone().normalize() : null;
        var toUp = up ? up.clone().normalize() : null;

        cameraTransition = {
          startedAt: null,
          duration: 180,
          fromPosition: camera.position.clone(),
          toPosition: position.clone(),
          fromTarget: controls.target.clone(),
          toTarget: target.clone(),
          fromUp: fromUp,
          upRotation: up ? new THREE.Quaternion().setFromUnitVectors(fromUp, toUp) : null
        };
        requestMotionFrame();
      }

      function updateCameraTransition(time) {
        if (!cameraTransition) {
          return false;
        }

        if (cameraTransition.startedAt === null) {
          cameraTransition.startedAt = time;
        }

        var progress = Math.min(1, (time - cameraTransition.startedAt) / cameraTransition.duration);
        var easedProgress = progress * progress * (3 - 2 * progress);

        camera.position.lerpVectors(
          cameraTransition.fromPosition,
          cameraTransition.toPosition,
          easedProgress
        );
        controls.target.lerpVectors(
          cameraTransition.fromTarget,
          cameraTransition.toTarget,
          easedProgress
        );
        if (cameraTransition.upRotation) {
          transitionQuaternion.identity().slerp(cameraTransition.upRotation, easedProgress);
          camera.up.copy(cameraTransition.fromUp).applyQuaternion(transitionQuaternion).normalize();
          syncOrbitUpAxis();
        }

        if (progress === 1) {
          cameraTransition = null;
          return false;
        }

        return true;
      }

      function updateMotion(time) {
        motionFrame = null;

        if (upRollGesture) {
          return;
        }

        if (!cameraTransition) {
          return;
        }

        var isTransitioning = updateCameraTransition(time);
        controls.update();

        if (isTransitioning) {
          requestMotionFrame();
        }
      }

      function createCameraFrame() {
        var frame = new THREE.Group();
        var shaftGeometry = new THREE.CylinderGeometry(0.035, 0.035, 0.8, 10);
        var headGeometry = new THREE.ConeGeometry(0.085, 0.2, 12);

        function addAxis(direction, color) {
          var axis = new THREE.Group();
          var material = new THREE.MeshBasicMaterial({
            color: color,
            depthTest: true,
            depthWrite: false,
            toneMapped: false
          });
          var shaft = new THREE.Mesh(shaftGeometry, material);
          var head = new THREE.Mesh(headGeometry, material);

          shaft.position.y = 0.4;
          head.position.y = 0.9;
          shaft.renderOrder = 20;
          head.renderOrder = 20;
          axis.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), direction);
          axis.add(shaft, head);
          frame.add(axis);
        }

        addAxis(new THREE.Vector3(1, 0, 0), 0xff3b30);
        addAxis(new THREE.Vector3(0, 1, 0), 0x34c759);
        addAxis(new THREE.Vector3(0, 0, 1), 0x0a84ff);

        return frame;
      }

      function alignCameraFrame() {
        var frameY = worldUp.clone().normalize();
        var frameX = new THREE.Vector3(1, 0, 0).projectOnPlane(frameY);

        if (frameX.lengthSq() < 0.000001) {
          frameX.set(0, 0, 1).projectOnPlane(frameY);
        }

        frameX.normalize();
        var frameZ = new THREE.Vector3().crossVectors(frameX, frameY).normalize();
        var frameBasis = new THREE.Matrix4().makeBasis(frameX, frameY, frameZ);

        cameraFrame.quaternion.setFromRotationMatrix(frameBasis);
      }

      function updateCameraFrame() {
        cameraFrame.visible = statePanel.open && Boolean(mesh);

        if (!cameraFrame.visible) {
          return;
        }

        var distance = Math.max(camera.position.distanceTo(controls.target), camera.near);
        var visibleHeight = distance * viewHeightFactor;
        var axisLength = visibleHeight / viewportHeight * 156;

        cameraFrame.position.copy(controls.target);
        cameraFrame.scale.setScalar(axisLength);
      }

      function updateViewerControlsInset() {
        if (statePanel.hidden) {
          return;
        }

        var rootFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        var panelRightEdge = statePanel.offsetLeft + statePanel.offsetWidth;

        viewer.style.setProperty(
          "--ply-viewer-controls-left",
          panelRightEdge + rootFontSize * 0.4 + "px"
        );
      }

      statePanel.addEventListener("toggle", function () {
        updateStateOutput();
        render();
        window.requestAnimationFrame(updateViewerControlsInset);
      });

      function resize() {
        var width = Math.max(1, viewer.clientWidth);
        var height = Math.max(1, viewer.clientHeight);

        viewportHeight = height;
        renderer.setSize(width, height, false);
        camera.aspect = width / height;
        camera.updateProjectionMatrix();
        updateViewerControlsInset();
        render();
      }

      function roundedVector(vector) {
        return vector.toArray().map(function (value) {
          var rounded = Number(value.toFixed(6));

          return Math.abs(rounded) === 0 ? 0 : rounded;
        });
      }

      function updateStateOutput() {
        if (!mesh || !statePanel.open) {
          return;
        }

        stateOutput.value = [
          "{",
          "  \"camera\": {",
          "    \"position\": " + JSON.stringify(roundedVector(camera.position)) + ",",
          "    \"target\": " + JSON.stringify(roundedVector(controls.target)) + ",",
          "    \"up\": " + JSON.stringify(roundedVector(camera.up)),
          "  }",
          "}"
        ].join("\n");
      }

      function vectorFromState(value) {
        if (!Array.isArray(value) || value.length !== 3) {
          return null;
        }

        var components = value.map(Number);

        if (!components.every(Number.isFinite)) {
          return null;
        }

        return new THREE.Vector3(components[0], components[1], components[2]);
      }

      function applyConfiguredViewState() {
        if (!configuredViewState || !configuredViewState.camera) {
          return;
        }

        var configuredPosition = vectorFromState(configuredViewState.camera.position);
        var configuredTarget = vectorFromState(configuredViewState.camera.target);
        var configuredCameraUp = vectorFromState(configuredViewState.camera.up);

        if (!configuredPosition || !configuredTarget || !configuredCameraUp ||
            configuredCameraUp.lengthSq() === 0) {
          stateOutput.value = "data-view-state requires valid camera position, target, and up vectors.";
          return;
        }

        camera.position.copy(configuredPosition);
        controls.target.copy(configuredTarget);
        camera.up.copy(configuredCameraUp).normalize();
        syncOrbitUpAxis();
      }

      controls.addEventListener("change", function () {
        if (statePanel.open) {
          updateStateOutput();
        }
        publishCameraState();
        render();
      });
      controls.addEventListener("start", function () {
        cameraTransition = null;
      });

      function retargetAtScreenPoint(clientX, clientY) {
        if (!mesh) {
          return false;
        }

        var bounds = canvas.getBoundingClientRect();

        targetPointer.set(
          (clientX - bounds.left) / bounds.width * 2 - 1,
          -(clientY - bounds.top) / bounds.height * 2 + 1
        );
        targetRaycaster.setFromCamera(targetPointer, camera);

        var raycastMesh = wireframeOverlay && wireframeOverlay.visible ? wireframeOverlay : mesh;
        var intersection = targetRaycaster.intersectObject(raycastMesh, false)[0];

        if (!intersection) {
          return false;
        }

        startCameraTransition(camera.position, intersection.point);
        return true;
      }

      canvas.addEventListener("dblclick", function (event) {
        if (event.button !== 0 || Date.now() - lastTouchRetargetTime < 500) {
          return;
        }

        if (retargetAtScreenPoint(event.clientX, event.clientY)) {
          event.preventDefault();
        }
      });

      canvas.addEventListener("pointerdown", function (event) {
        if (event.pointerType !== "touch") {
          return;
        }

        activeTouchPointers.add(event.pointerId);
        if (activeTouchPointers.size === 1) {
          touchTapCandidate = {
            pointerId: event.pointerId,
            startedAt: event.timeStamp,
            startX: event.clientX,
            startY: event.clientY
          };
        } else {
          touchTapCandidate = null;
          previousTouchTap = null;
        }
      }, true);

      canvas.addEventListener("pointermove", function (event) {
        if (!touchTapCandidate || event.pointerId !== touchTapCandidate.pointerId) {
          return;
        }

        var moveX = event.clientX - touchTapCandidate.startX;
        var moveY = event.clientY - touchTapCandidate.startY;

        if (moveX * moveX + moveY * moveY > 100) {
          touchTapCandidate = null;
        }
      }, true);

      canvas.addEventListener("pointerup", function (event) {
        if (event.pointerType !== "touch") {
          return;
        }

        activeTouchPointers.delete(event.pointerId);

        if (!touchTapCandidate || event.pointerId !== touchTapCandidate.pointerId ||
            activeTouchPointers.size !== 0) {
          return;
        }

        var tapCandidate = touchTapCandidate;
        touchTapCandidate = null;

        if (event.timeStamp - tapCandidate.startedAt > 300) {
          previousTouchTap = null;
          return;
        }

        var currentTap = {
          time: event.timeStamp,
          x: event.clientX,
          y: event.clientY
        };

        if (previousTouchTap) {
          var tapX = currentTap.x - previousTouchTap.x;
          var tapY = currentTap.y - previousTouchTap.y;
          var isDoubleTap = currentTap.time - previousTouchTap.time <= 350 &&
            tapX * tapX + tapY * tapY <= 576;

          if (isDoubleTap) {
            previousTouchTap = null;
            if (retargetAtScreenPoint(currentTap.x, currentTap.y)) {
              lastTouchRetargetTime = Date.now();
              event.preventDefault();
            }
            return;
          }
        }

        previousTouchTap = currentTap;
      }, true);

      canvas.addEventListener("pointercancel", function (event) {
        activeTouchPointers.delete(event.pointerId);
        if (touchTapCandidate && event.pointerId === touchTapCandidate.pointerId) {
          touchTapCandidate = null;
        }
        previousTouchTap = null;
      }, true);

      canvas.addEventListener("pointerdown", function (event) {
        if (!mesh || lockUpAdjustment || event.button !== 0) {
          return;
        }

        var bounds = canvas.getBoundingClientRect();
        var localY = event.clientY - bounds.top;
        var localX = event.clientX - bounds.left;
        var edgeHeight = Math.min(96, Math.max(44, bounds.height * 0.16));
        var isTopEdge = localY <= edgeHeight;
        var isBottomEdge = localY >= bounds.height - edgeHeight;

        if (!isTopEdge && !isBottomEdge) {
          return;
        }

        cameraTransition = null;

        var viewAxis = controls.target.clone().sub(camera.position).normalize();
        var startUp = camera.up.clone().projectOnPlane(viewAxis);

        if (startUp.lengthSq() === 0) {
          return;
        }

        upRollGesture = {
          pointerId: event.pointerId,
          startUp: startUp.normalize(),
          viewAxis: viewAxis,
          centerX: bounds.left + bounds.width / 2,
          centerY: bounds.top + bounds.height / 2,
          lastPointerAngle: Math.atan2(localY - bounds.height / 2, localX - bounds.width / 2),
          accumulatedAngle: 0
        };
        controls.enabled = false;
        viewer.classList.add("is-rolling-up");
        canvas.setPointerCapture(event.pointerId);
        showStatus("Drag horizontally to adjust the camera up direction.", "ready");
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);
      canvas.addEventListener("pointermove", function (event) {
        if (!upRollGesture || event.pointerId !== upRollGesture.pointerId) {
          return;
        }

        var pointerX = event.clientX - upRollGesture.centerX;
        var pointerY = event.clientY - upRollGesture.centerY;

        if (pointerX * pointerX + pointerY * pointerY < 64) {
          return;
        }

        var pointerAngle = Math.atan2(pointerY, pointerX);
        var angleStep = Math.atan2(
          Math.sin(pointerAngle - upRollGesture.lastPointerAngle),
          Math.cos(pointerAngle - upRollGesture.lastPointerAngle)
        );

        upRollGesture.accumulatedAngle -= angleStep;
        upRollGesture.lastPointerAngle = pointerAngle;

        camera.up.copy(upRollGesture.startUp)
          .applyAxisAngle(upRollGesture.viewAxis, upRollGesture.accumulatedAngle)
          .normalize();
        syncOrbitUpAxis();
        controls.update();
        event.preventDefault();
        event.stopImmediatePropagation();
      }, true);

      function finishUpRoll(event) {
        if (!upRollGesture || event.pointerId !== upRollGesture.pointerId) {
          return false;
        }

        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }

        upRollGesture = null;
        controls.enabled = true;
        viewer.classList.remove("is-rolling-up");
        showStatus(triangleLabel, "ready");
        event.preventDefault();
        event.stopImmediatePropagation();

        return true;
      }

      canvas.addEventListener("pointerup", finishUpRoll, true);
      canvas.addEventListener("pointercancel", finishUpRoll, true);
      canvas.addEventListener("pointerdown", function () {
        canvas.focus({ preventScroll: true });
      });
      canvas.tabIndex = 0;
      controls.listenToKeyEvents(canvas);

      function disposeMaterial(material) {
        if (material) {
          material.dispose();
        }
      }

      function clearMesh() {
        if (!mesh) {
          return;
        }

        scene.remove(mesh, wireframeOverlay);
        visibleDepthSampler.clear();
        mesh.geometry.dispose();
        disposeMaterial(colorMaterial);
        disposeMaterial(depthMaterial);
        disposeMaterial(normalMaterial);
        disposeMaterial(wireframeOverlay.material);
        mesh = null;
        wireframeOverlay = null;
        colorMaterial = null;
        depthMaterial = null;
        normalMaterial = null;
      }

      function installGeometry(geometry) {
        clearMesh();
        geometry.computeBoundingBox();
        geometry.computeBoundingSphere();

        var center = geometry.boundingBox.getCenter(new THREE.Vector3());
        var radius = Math.max(geometry.boundingSphere.radius, 0.001);
        var hasVertexColors = geometry.hasAttribute("color");

        if (!hasVertexColors && !geometry.hasAttribute("normal")) {
          geometry.computeVertexNormals();
        }

        colorMaterial = hasVertexColors ?
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            side: THREE.DoubleSide,
            vertexColors: true
          }) :
          new THREE.MeshStandardMaterial({
            color: 0xc0c3c1,
            metalness: 0,
            roughness: 0.9,
            side: THREE.DoubleSide
          });
        normalMaterial = new THREE.MeshNormalMaterial({
          flatShading: true,
          side: THREE.DoubleSide
        });
        depthMaterial = new THREE.ShaderMaterial({
          side: THREE.DoubleSide,
          uniforms: {
            depthNear: { value: camera.near },
            depthFar: { value: camera.far }
          },
          vertexShader: [
            "varying float viewDepth;",
            "void main() {",
            "  vec4 viewPosition = modelViewMatrix * vec4(position, 1.0);",
            "  viewDepth = -viewPosition.z;",
            "  gl_Position = projectionMatrix * viewPosition;",
            "}"
          ].join("\n"),
          fragmentShader: [
            "uniform float depthNear;",
            "uniform float depthFar;",
            "varying float viewDepth;",
            "vec3 turboColor(float value) {",
            "  float x2 = value * value;",
            "  float x3 = x2 * value;",
            "  float x4 = x3 * value;",
            "  float x5 = x4 * value;",
            "  vec4 powers = vec4(1.0, value, x2, x3);",
            "  vec2 higherPowers = vec2(x4, x5);",
            "  float red = dot(powers, vec4(0.13572138, 4.61539260, -42.66032258, 132.13108234))",
            "    + dot(higherPowers, vec2(-152.94239396, 59.28637943));",
            "  float green = dot(powers, vec4(0.09140261, 2.19418839, 4.84296658, -14.18503333))",
            "    + dot(higherPowers, vec2(4.27729857, 2.82956604));",
            "  float blue = dot(powers, vec4(0.10667330, 12.64194608, -60.58204836, 110.36276771))",
            "    + dot(higherPowers, vec2(-89.90310912, 27.34824973));",
            "  return clamp(vec3(red, green, blue), 0.0, 1.0);",
            "}",
            "void main() {",
            "  float depthRange = max(depthFar - depthNear, 0.000001);",
            "  float linearDepth = clamp((viewDepth - depthNear) / depthRange, 0.0, 1.0);",
            "  gl_FragColor = vec4(turboColor(1.0 - linearDepth), 1.0);",
            "}"
          ].join("\n")
        });
        mesh = new THREE.Mesh(geometry, colorMaterial);
        wireframeOverlay = new THREE.Mesh(
          geometry,
          new THREE.MeshBasicMaterial({
            color: hasVertexColors ? 0xffffff : 0xb8bec8,
            side: THREE.DoubleSide,
            vertexColors: hasVertexColors,
            wireframe: true
          })
        );
        wireframeOverlay.visible = false;

        mesh.position.copy(center).multiplyScalar(-1);
        wireframeOverlay.position.copy(mesh.position);
        visibleDepthSampler.setMesh(geometry, mesh.position);
        scene.add(mesh, wireframeOverlay);

        var verticalFov = THREE.MathUtils.degToRad(camera.fov);
        var fitHeightDistance = radius / Math.tan(verticalFov / 2);
        var fitWidthDistance = fitHeightDistance / Math.max(camera.aspect, 0.01);
        var cameraDistance = 1.2 * Math.max(fitHeightDistance, fitWidthDistance);
        var viewingDirection = new THREE.Vector3(1, 0.65, 1).normalize();

        camera.near = Math.max(cameraDistance / 100000, radius / 1000000);
        camera.far = cameraDistance + radius * 8;
        camera.position.copy(viewingDirection.multiplyScalar(cameraDistance));
        camera.updateProjectionMatrix();

        controls.target.set(0, 0, 0);
        controls.minDistance = radius * 0.0005;
        controls.maxDistance = radius * 5;
        applyConfiguredViewState();
        if (cameraSyncGroup && cameraSyncGroup.state) {
          applySyncedCamera(cameraSyncGroup.state);
        } else {
          controls.update();
          publishCameraState();
        }
        savedCameraPosition.copy(camera.position);
        savedCameraTarget.copy(controls.target);
        savedCameraUp.copy(camera.up);

        placeholder.hidden = true;
        statePanel.hidden = false;
        copyStateButton.disabled = false;
        depthButton.hidden = false;
        normalsButton.hidden = false;
        wireframeButton.hidden = false;
        helpButton.hidden = false;
        if (savePreviewButton) {
          savePreviewButton.hidden = false;
        }
        fullscreenButtonElement.hidden = !fullscreenSupported;
        resetButton.hidden = false;
        loadButton.disabled = false;
        viewer.dataset.state = "ready";

        var triangleCount = geometry.index ?
          geometry.index.count / 3 :
          geometry.getAttribute("position").count / 3;
        triangleLabel = formatCount(Math.round(triangleCount)) + " triangles";
        if (showTriangleCount) {
          showStatus(triangleLabel, "ready");
        } else {
          status.hidden = true;
        }
        updateRenderingMode();
        resize();
      }

      function handleLoadProgress(event) {
        if (event.lengthComputable && event.total > 0) {
          var percent = Math.min(100, Math.round(event.loaded / event.total * 100));
          showStatus("Loading mesh… " + percent + "%");
        } else {
          showStatus("Loading mesh… " + Math.round(event.loaded / 1024 / 1024) + " MB");
        }
      }

      function handleLoadError(error) {
        loadButton.disabled = false;
        viewer.dataset.state = "error";
        showStatus("Could not load the mesh. Please try again.", "error");
        console.error(error);
      }

      async function loadMultipartPly(source, requestId) {
        var manifestResponse = await fetch(source);
        if (!manifestResponse.ok) {
          throw new Error("Could not load mesh manifest: " + manifestResponse.status);
        }

        var manifest = await manifestResponse.json();
        if (!Array.isArray(manifest.parts) || manifest.parts.length === 0) {
          throw new Error("Mesh manifest has no parts");
        }

        var buffers = [];
        var totalBytes = 0;
        for (var index = 0; index < manifest.parts.length; index += 1) {
          if (requestId !== sourceRequestId) {
            return;
          }
          showStatus("Loading mesh… part " + (index + 1) + " / " + manifest.parts.length);
          var partUrl = new URL(manifest.parts[index], manifestResponse.url);
          var partResponse = await fetch(partUrl);
          if (!partResponse.ok) {
            throw new Error("Could not load mesh part: " + partResponse.status);
          }
          var part = await partResponse.arrayBuffer();
          buffers.push(part);
          totalBytes += part.byteLength;
        }

        var joined = new Uint8Array(totalBytes);
        var offset = 0;
        buffers.forEach(function (part) {
          joined.set(new Uint8Array(part), offset);
          offset += part.byteLength;
        });

        if (requestId === sourceRequestId) {
          installGeometry(loader.parse(joined.buffer));
        }
      }

      sourceLoader = function (source) {
        var requestId = ++sourceRequestId;

        viewer.dataset.state = "loading";
        loadButton.disabled = true;
        showStatus("Loading mesh…");
        if (source.endsWith(".parts.json")) {
          loadMultipartPly(source, requestId).catch(function (error) {
            if (requestId === sourceRequestId) {
              handleLoadError(error);
            }
          });
          return;
        }
        loader.load(
          source,
          function (geometry) {
            if (requestId !== sourceRequestId) {
              geometry.dispose();
              return;
            }
            installGeometry(geometry);
          },
          function (event) {
            if (requestId === sourceRequestId) {
              handleLoadProgress(event);
            }
          },
          function (error) {
            if (requestId === sourceRequestId) {
              handleLoadError(error);
            }
          }
        );
      };

      sourceLoader(viewer.dataset.plySrc);

      resetButton.addEventListener("click", function () {
        startCameraTransition(savedCameraPosition, savedCameraTarget, savedCameraUp);
      });

      if (savePreviewButton) {
        savePreviewButton.addEventListener("click", async function () {
          savePreviewButton.disabled = true;
          showStatus("Rendering image…");

          try {
            var previewBlob = await renderPreviewBlob();
            var saveResult = await savePreviewBlob(previewBlob);

            showStatus(
              saveResult === "saved" ?
                "Image saved" :
                "Image downloaded — move it to assets/2026-07-05-ets",
              "ready"
            );
          } catch (error) {
            if (error.name !== "AbortError") {
              showStatus("Could not save the image.", "error");
              console.error(error);
            } else {
              showStatus(triangleLabel, "ready");
            }
          } finally {
            savePreviewButton.disabled = false;
          }
        });
      }

      var resizeObserver = new ResizeObserver(resize);
      var statePanelResizeObserver = new ResizeObserver(updateViewerControlsInset);

      resizeObserver.observe(viewer);
      statePanelResizeObserver.observe(statePanel);

      canvas.addEventListener("webglcontextlost", function (event) {
        event.preventDefault();

        if (contextSuspended) {
          return;
        }

        contextRecoveryPending = true;
        showStatus("Graphics interrupted. Restoring…", "loading");
      });

      canvas.addEventListener("webglcontextrestored", function () {
        contextSuspended = false;
        contextRecoveryPending = false;
        if (mesh) {
          viewer.dataset.state = "ready";
          if (showTriangleCount) {
            showStatus(triangleLabel || "Graphics restored", "ready");
          } else {
            status.hidden = true;
          }
          render();
        } else {
          showStatus("Graphics restored. Loading mesh…", "loading");
        }
      });

      var gallerySlide = viewer.closest(".pub-gallery__slide");

      if (gallerySlide) {
        function suspendContext() {
          if (!canSuspendContext || contextSuspended || renderer.getContext().isContextLost()) {
            return;
          }

          contextSuspended = true;
          renderer.forceContextLoss();
        }

        function restoreContext() {
          if (contextSuspended) {
            renderer.forceContextRestore();
          }
        }

        gallerySlide.addEventListener("pub-gallery-visibilitychange", function (event) {
          if (event.detail.active) {
            restoreContext();
          } else {
            suspendContext();
          }
        });

        if (gallerySlide.getAttribute("aria-hidden") === "true") {
          suspendContext();
        }
      }
    } catch (error) {
      hasStarted = false;
      loadButton.disabled = false;
      viewer.dataset.state = "error";
      showStatus("Could not load the 3D viewer. Please try again.", "error");
      console.error(error);
    }
  }

  setupAutoload(viewer, loadButton, loadMesh);

  return {
    loadSource: function (source) {
      viewer.dataset.plySrc = source;

      if (sourceLoader) {
        sourceLoader(source);
      } else {
        loadMesh();
      }
    }
  };
}
