const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { claimWelcomePoster, INSTALL_MARKER } = require("../welcome-poster.cjs");

async function fixture(t) {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "samina-welcome-"));
  t.after(() => fs.rm(temp, { recursive: true, force: true }));
  const resourcesPath = path.join(temp, "installation", "resources");
  const userDataPath = path.join(temp, "kept-settings");
  await fs.mkdir(resourcesPath, { recursive: true });
  return { resourcesPath, userDataPath, packaged: true };
}

test("one claim for an install even with multiple windows and version upgrades", async t => {
  const args = await fixture(t);
  const outcomes = await Promise.all(Array.from({ length: 8 }, () => claimWelcomePoster(args)));
  assert.equal(outcomes.filter(Boolean).length, 1);
  await fs.writeFile(path.join(args.resourcesPath, "updated-app-version"), "2.0.2");
  assert.equal(await claimWelcomePoster(args), false);
});

test("a clean reinstall shows again even when user settings are kept", async t => {
  const args = await fixture(t);
  await fs.mkdir(args.userDataPath);
  await fs.writeFile(path.join(args.userDataPath, "preferences.json"), "{}");
  assert.equal(await claimWelcomePoster(args), true);
  await fs.unlink(path.join(args.resourcesPath, INSTALL_MARKER));
  assert.equal(await claimWelcomePoster(args), true);
  assert.equal(await fs.readFile(path.join(args.userDataPath, "preferences.json"), "utf8"), "{}");
});

test("protected installations use a location-scoped fallback, not a browser origin", async t => {
  const args = await fixture(t);
  const readOnly = {
    ...fs,
    async writeFile(filename, ...parameters) {
      if (filename.startsWith(args.resourcesPath + path.sep)) {
        const error = new Error("Read-only installation");
        error.code = "EACCES";
        throw error;
      }
      return fs.writeFile(filename, ...parameters);
    },
  };
  assert.equal(await claimWelcomePoster({ ...args, fileSystem: readOnly }), true);
  assert.equal(await claimWelcomePoster({ ...args, fileSystem: readOnly }), false);
});

test("the NSIS builder removes the marker only on uninstall", async () => {
  const builder = await fs.readFile(path.join(__dirname, "../../scripts/build_windows_test_installer.py"), "utf8");
  const [installCode, uninstallCode] = builder.split("'Section \"Uninstall\"'");
  assert.doesNotMatch(installCode, /\.samina-welcome-seen/);
  assert.match(uninstallCode, /Delete .*resources.*\.samina-welcome-seen/);
});
