var MAX_PACKED_DEPTH = 16777215;
var MAX_SAMPLE_SIZE = 256;

function createDepthSampleMaterial(THREE, camera) {
  return new THREE.ShaderMaterial({
    side: THREE.DoubleSide,
    toneMapped: false,
    uniforms: {
      cameraNear: { value: camera.near },
      cameraFar: { value: camera.far }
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
      "uniform float cameraNear;",
      "uniform float cameraFar;",
      "varying float viewDepth;",
      "void main() {",
      "  float normalizedDepth = clamp(",
      "    (viewDepth - cameraNear) / max(cameraFar - cameraNear, 0.000001),",
      "    0.0,",
      "    1.0",
      "  );",
      "  float packedDepth = floor(normalizedDepth * 16777215.0 + 0.5);",
      "  float highByte = floor(packedDepth / 65536.0);",
      "  float middleByte = floor((packedDepth - highByte * 65536.0) / 256.0);",
      "  float lowByte = packedDepth - highByte * 65536.0 - middleByte * 256.0;",
      "  gl_FragColor = vec4(highByte, middleByte, lowByte, 255.0) / 255.0;",
      "}"
    ].join("\n")
  });
}

export function createVisibleDepthSampler(THREE, renderer, camera) {
  var scene = new THREE.Scene();
  var size = new THREE.Vector2();
  var pixels = new Uint8Array(4);
  var target = new THREE.WebGLRenderTarget(1, 1, {
    depthBuffer: true,
    magFilter: THREE.NearestFilter,
    minFilter: THREE.NearestFilter
  });
  var material = createDepthSampleMaterial(THREE, camera);
  var sampleMesh = null;

  function setMesh(geometry, position) {
    clear();

    sampleMesh = new THREE.Mesh(geometry, material);
    sampleMesh.position.copy(position);
    scene.add(sampleMesh);
  }

  function clear() {
    if (sampleMesh) {
      scene.remove(sampleMesh);
      sampleMesh = null;
    }
  }

  function readVisibleRange() {
    if (!sampleMesh) {
      return null;
    }

    camera.updateMatrixWorld(true);
    renderer.getDrawingBufferSize(size);

    var scale = Math.min(1, MAX_SAMPLE_SIZE / Math.max(size.x, size.y, 1));
    var width = Math.max(1, Math.round(size.x * scale));
    var height = Math.max(1, Math.round(size.y * scale));
    var previousRenderTarget = renderer.getRenderTarget();
    var previousClearAlpha = renderer.getClearAlpha();
    var previousClearColor = renderer.getClearColor(new THREE.Color());

    if (target.width !== width || target.height !== height) {
      target.setSize(width, height);
      pixels = new Uint8Array(width * height * 4);
    }

    material.uniforms.cameraNear.value = camera.near;
    material.uniforms.cameraFar.value = camera.far;

    try {
      renderer.setRenderTarget(target);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, true, true);
      renderer.render(scene, camera);
      renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
    } finally {
      renderer.setRenderTarget(previousRenderTarget);
      renderer.setClearColor(previousClearColor, previousClearAlpha);
    }

    var minimum = MAX_PACKED_DEPTH;
    var maximum = 0;
    var hasVisibleDepth = false;

    for (var index = 0; index < pixels.length; index += 4) {
      if (pixels[index + 3] === 0) {
        continue;
      }

      var packedDepth = pixels[index] * 65536 + pixels[index + 1] * 256 + pixels[index + 2];

      minimum = Math.min(minimum, packedDepth);
      maximum = Math.max(maximum, packedDepth);
      hasVisibleDepth = true;
    }

    if (!hasVisibleDepth) {
      return null;
    }

    var cameraDepthRange = camera.far - camera.near;

    return {
      near: camera.near + minimum / MAX_PACKED_DEPTH * cameraDepthRange,
      far: camera.near + maximum / MAX_PACKED_DEPTH * cameraDepthRange,
      minimumRange: Math.max(cameraDepthRange / MAX_PACKED_DEPTH, 0.000001)
    };
  }

  function update(depthMaterial) {
    var range = readVisibleRange();

    if (!range) {
      return;
    }

    depthMaterial.uniforms.depthNear.value = range.near;
    depthMaterial.uniforms.depthFar.value = Math.max(range.far, range.near + range.minimumRange);
  }

  return {
    clear: clear,
    setMesh: setMesh,
    update: update
  };
}
