import { CameraSyncRegistry } from "./ply-viewer/camera-sync.js";
import { mountPlyViewer } from "./ply-viewer/viewer.js";

var cameraSyncRegistry = new CameraSyncRegistry();

document.querySelectorAll(".pub-ply-viewer").forEach(function (viewer) {
  mountPlyViewer(viewer, cameraSyncRegistry);
});
