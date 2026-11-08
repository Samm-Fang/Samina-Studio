import { describe, expect, it } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { createRecoveryStorage } from "../project/recovery";
import type { RecoveryCheckpoint } from "../project/recovery";

function checkpoint(name: string): RecoveryCheckpoint {
  return { projectId: "project", name, savedAt: "2026-11-08T00:00:00Z", archive: new Blob([name]) };
}

describe("atomic local recovery storage", () => {
  it("keeps the newest and previous checkpoint across storage instances", async () => {
    const factory = new IDBFactory();
    const writer = createRecoveryStorage(factory);
    expect(await writer.read()).toEqual([]);
    await writer.write(checkpoint("first"));
    await writer.write(checkpoint("second"));
    await writer.write(checkpoint("third"));
    const restored = await createRecoveryStorage(factory).read();
    expect(restored.map(item => item.name)).toEqual(["third", "second"]);
    expect(await restored[0].archive.text()).toBe("third");
    expect(await restored[1].archive.text()).toBe("second");
  });

  it("a failed transaction cannot replace either successful checkpoint", async () => {
    const storage = createRecoveryStorage(new IDBFactory());
    await storage.write(checkpoint("first"));
    await storage.write(checkpoint("second"));
    const uncloneable = { ...checkpoint("failed"), name: (() => {}) as unknown as string };
    await expect(storage.write(uncloneable)).rejects.toThrow();
    expect((await storage.read()).map(item => item.name)).toEqual(["second", "first"]);
  });

  it("only discards recovery when explicitly requested", async () => {
    const storage = createRecoveryStorage(new IDBFactory());
    await storage.write(checkpoint("first"));
    await storage.write(checkpoint("second"));
    await storage.clear();
    expect(await storage.read()).toEqual([]);
  });
});
