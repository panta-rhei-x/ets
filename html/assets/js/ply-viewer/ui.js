export function createRenderingModeButton(label) {
  var button = document.createElement("button");

  button.type = "button";
  button.className = "pub-ply-viewer__render-mode";
  button.textContent = label;
  button.title = "Toggle " + label.toLowerCase() + " rendering";
  button.setAttribute("aria-label", button.title);
  button.setAttribute("aria-pressed", "false");
  button.hidden = true;
  return button;
}

export function parseViewState(viewer, stateOutput) {
  if (!viewer.dataset.viewState) {
    return null;
  }

  try {
    return JSON.parse(viewer.dataset.viewState);
  } catch (error) {
    stateOutput.value = "Invalid JSON in data-view-state.";
    console.error(error);
    return null;
  }
}

export function setupCopyState(button, output) {
  button.addEventListener("click", async function () {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(output.value);
      } else {
        output.focus();
        output.select();
        document.execCommand("copy");
      }

      button.textContent = "Copied";
      window.setTimeout(function () {
        button.textContent = "Copy JSON";
      }, 1200);
    } catch (error) {
      button.textContent = "Copy failed";
      console.error(error);
    }
  });
}

export function setupHelp(button, panel) {
  var closeButton = panel.querySelector(".pub-ply-viewer__help-close");

  function handleDocumentPointerDown(event) {
    if (!panel.contains(event.target) && event.target !== button) {
      setOpen(false);
    }
  }

  function handleDocumentKeyDown(event) {
    if (event.key === "Escape") {
      setOpen(false, true);
    }
  }

  function setOpen(open, restoreFocus) {
    panel.hidden = !open;
    button.setAttribute("aria-expanded", String(open));

    document.removeEventListener("pointerdown", handleDocumentPointerDown, true);
    document.removeEventListener("keydown", handleDocumentKeyDown);

    if (open) {
      document.addEventListener("pointerdown", handleDocumentPointerDown, true);
      document.addEventListener("keydown", handleDocumentKeyDown);
      closeButton.focus({ preventScroll: true });
    } else if (restoreFocus) {
      button.focus();
    }
  }

  button.addEventListener("click", function () {
    setOpen(panel.hidden);
  });
  closeButton.addEventListener("click", function () {
    setOpen(false, true);
  });
}

function fullscreenElement() {
  return document.fullscreenElement || document.webkitFullscreenElement;
}

function restoreScrollPosition(scrollPosition) {
  var root = document.documentElement;
  var previousScrollBehavior = root.style.scrollBehavior;

  root.style.scrollBehavior = "auto";

  function restoreScroll() {
    window.scrollTo(scrollPosition.x, scrollPosition.y);
  }

  restoreScroll();
  window.requestAnimationFrame(function () {
    restoreScroll();
    window.setTimeout(restoreScroll, 50);
    window.setTimeout(function () {
      restoreScroll();
      root.style.scrollBehavior = previousScrollBehavior;
    }, 250);
  });
}

export function setupFullscreen(viewer, button, enabled) {
  var supported = enabled && Boolean(viewer.requestFullscreen || viewer.webkitRequestFullscreen);

  if (!supported) {
    return false;
  }

  var wasViewerFullscreen = false;
  var preFullscreenScrollPosition = null;

  function updateButton() {
    var isFullscreen = fullscreenElement() === viewer;
    var label = isFullscreen ? "Exit full screen" : "Full screen";

    button.textContent = label;
    button.title = label;
    button.setAttribute("aria-label", label);

    if (wasViewerFullscreen && !isFullscreen && preFullscreenScrollPosition) {
      var scrollPosition = preFullscreenScrollPosition;

      preFullscreenScrollPosition = null;
      restoreScrollPosition(scrollPosition);
    }

    wasViewerFullscreen = isFullscreen;
  }

  button.addEventListener("click", async function () {
    try {
      if (fullscreenElement() === viewer) {
        var exitFullscreen = document.exitFullscreen || document.webkitExitFullscreen;

        if (exitFullscreen) {
          await Promise.resolve(exitFullscreen.call(document));
        }
      } else {
        var requestFullscreen = viewer.requestFullscreen || viewer.webkitRequestFullscreen;

        preFullscreenScrollPosition = {
          x: window.scrollX,
          y: window.scrollY
        };
        await Promise.resolve(requestFullscreen.call(viewer));
      }
    } catch (error) {
      console.error("Could not change full-screen mode.", error);
    }
  });

  document.addEventListener("fullscreenchange", updateButton);
  document.addEventListener("webkitfullscreenchange", updateButton);
  return true;
}

export function setupAutoload(viewer, loadButton, load) {
  loadButton.addEventListener("click", load);

  if (viewer.dataset.autoload === "true") {
    load();
    return;
  }

  if (viewer.dataset.autoload !== "visible") {
    return;
  }

  if (!("IntersectionObserver" in window)) {
    load();
    return;
  }

  var observer = new IntersectionObserver(function (entries) {
    if (entries.some(function (entry) { return entry.isIntersecting; })) {
      observer.disconnect();
      load();
    }
  }, {
    rootMargin: "100px 0px",
    threshold: 0.01
  });

  observer.observe(viewer);
}
