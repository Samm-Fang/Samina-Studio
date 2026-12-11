const fs = require("node:fs/promises");
const { createHash } = require("node:crypto");
const path = require("node:path");

const INSTALL_MARKER = ".samina-welcome-seen";

async function claimFile(filename, fileSystem) {
  try {
    await fileSystem.writeFile(filename, "1\n", { flag: "wx", mode: 0o600 });
    return true;
  } catch (error) {
    if (error?.code === "EEXIST") return false;
    throw error;
  }
}

async function claimWelcomePoster({ resourcesPath, userDataPath, packaged, fileSystem = fs }) {
  const root = path.resolve(resourcesPath);
  if (packaged) {
    try {
      return await claimFile(path.join(root, INSTALL_MARKER), fileSystem);
    } catch (error) {
      if (!["EACCES", "EPERM", "EROFS"].includes(error?.code)) throw error;
    }
  }

  // Protected or development installs store a per-location key in user data.
  // A new installation directory at the same location gets a fresh key.
  const installRoot = packaged ? path.dirname(root) : root;
  const stat = packaged ? await fileSystem.stat(installRoot) : null;
  const identity = createHash("sha256")
    .update(JSON.stringify([installRoot, stat?.birthtimeMs ?? null, stat?.ino ?? null]))
    .digest("hex").slice(0, 24);
  await fileSystem.mkdir(userDataPath, { recursive: true });
  return claimFile(path.join(userDataPath, `samina-welcome-${identity}.seen`), fileSystem);
}

module.exports = { claimWelcomePoster, INSTALL_MARKER };
