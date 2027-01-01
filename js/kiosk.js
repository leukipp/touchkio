/**
 * Returns true if the window lost the requested kiosk status and should be restored.
 *
 * @param {string|null} previous - The previously tracked window status.
 * @param {string|null} current - The currently detected window status.
 * @param {string|null} requested - The window status requested by the application.
 * @returns {boolean} True if the requested status should be reapplied.
 */
const shouldRestoreStatus = (previous, current, requested) => {
  if (previous === current) {
    return false;
  }
  if (requested === "Fullscreen") {
    return current === "Maximized" || (previous === "Fullscreen" && current === "Framed");
  }
  if (requested === "Maximized") {
    return previous === "Maximized" && current === "Framed";
  }
  return false;
};

module.exports = {
  shouldRestoreStatus,
};
