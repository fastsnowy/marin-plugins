import process from "process";
import { exists, mkdir, readFile, unlink, writeFile } from "fs/promises";
import { Storage } from "nsh";
import { Marin } from "@marin/host";
import { decodeLgd, encodeLgd, type LogoData } from "./lgd";
import { collectFullFrameStrips, type FrameStrip } from "./png";
import { readSettings, type ChannelContext, type SavedLogoEntry } from "./settings";

const CATALOG_STORAGE_KEY = "delogo.catalog.v1";

export type PluginMessage = {
  type: "catalog-updated";
};

export function isCatalogUpdatedMessage(data: unknown): data is PluginMessage {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { type?: unknown }).type === "catalog-updated"
  );
}

function joinPath(base: string, ...parts: string[]): string {
  const sep = base.includes("\\") && !base.includes("/") ? "\\" : "/";
  let out = base.replace(/[\\/]+$/, "");
  for (const part of parts) {
    const clean = part.replace(/^[\\/]+|[\\/]+$/g, "");
    if (clean) out += sep + clean;
  }
  return out;
}

export function getLogosDir(): string {
  const chosen = readSettings(Marin.settings()).logo_dir.trim();
  if (chosen) return chosen;
  const dir = process.dataDir;
  if (!dir) {
    throw new Error("プラグインのデータ保存ディレクトリが利用できません。");
  }
  return joinPath(dir, "logos");
}

function parseCatalogJson(raw: string | null): SavedLogoEntry[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.filter(
      (item): item is SavedLogoEntry =>
        typeof item === "object" &&
        item !== null &&
        typeof item.id === "string" &&
        typeof item.name === "string" &&
        typeof item.lgdPath === "string" &&
        typeof item.width === "number" &&
        typeof item.height === "number",
    );
    valid.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
    return valid;
  } catch {
    return null;
  }
}

export async function loadCatalog(): Promise<SavedLogoEntry[]> {
  const fromStorage = parseCatalogJson(await Storage.getItem(CATALOG_STORAGE_KEY));
  if (fromStorage) return fromStorage;

  try {
    const backupPath = joinPath(getLogosDir(), "catalog.json");
    if (await exists(backupPath)) {
      const text = await readFile(backupPath, "utf8");
      const fromFile = parseCatalogJson(text);
      if (fromFile) {
        await Storage.setItem(CATALOG_STORAGE_KEY, JSON.stringify(fromFile));
        return fromFile;
      }
    }
  } catch {
    // 初期化前は空一覧を返す
  }
  return [];
}

async function persistCatalog(entries: SavedLogoEntry[]): Promise<void> {
  const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt);
  const json = JSON.stringify(sorted);
  await Storage.setItem(CATALOG_STORAGE_KEY, json);
  try {
    const dir = getLogosDir();
    await mkdir(dir, { recursive: true });
    await writeFile(joinPath(dir, "catalog.json"), json);
  } catch {
    // Storage 側が主系のためファイルミラー失敗時は継続する
  }
}

export interface SaveLogoInput {
  logo: LogoData;
  channel: ChannelContext;
  frameWidth: number;
  frameHeight: number;
  maxDp: number;
  usedFrames: number;
}

/**
 * 抽出したロゴを `.lgd` ファイルとして `${dataDir}/logos/` に書き出し、カタログへ登録する。
 */
export async function saveExtractedLogo(input: SaveLogoInput): Promise<SavedLogoEntry> {
  const dir = getLogosDir();
  await mkdir(dir, { recursive: true });

  const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
  const lgdPath = joinPath(dir, `${id}.lgd`);
  const cleanName = input.logo.name.trim() || input.channel.serviceName || "抽出ロゴ";
  const bytes = encodeLgd({ ...input.logo, name: cleanName }, 1);
  await writeFile(lgdPath, bytes);

  const entry: SavedLogoEntry = {
    id,
    name: cleanName,
    lgdPath,
    serviceName: input.channel.serviceName,
    networkId: input.channel.networkId,
    serviceId: input.channel.serviceId,
    frameWidth: input.frameWidth,
    frameHeight: input.frameHeight,
    x: input.logo.x,
    y: input.logo.y,
    width: input.logo.width,
    height: input.logo.height,
    maxDp: input.maxDp,
    usedFrames: input.usedFrames,
    createdAt: Date.now(),
  };

  const current = await loadCatalog();
  const next = [entry, ...current.filter((item) => item.id !== id)];
  await persistCatalog(next);
  Marin.postMessage({ type: "catalog-updated" } satisfies PluginMessage);
  return entry;
}

export async function deleteSavedLogo(id: string): Promise<SavedLogoEntry[]> {
  const current = await loadCatalog();
  const target = current.find((item) => item.id === id);
  const next = current.filter((item) => item.id !== id);
  await persistCatalog(next);

  if (target) {
    try {
      if (await exists(target.lgdPath)) {
        await unlink(target.lgdPath);
      }
    } catch {
      // 既に削除済みの場合は無視する
    }
  }

  Marin.postMessage({ type: "catalog-updated" } satisfies PluginMessage);
  return next;
}

export async function readSavedLogoData(entry: SavedLogoEntry): Promise<LogoData | null> {
  try {
    if (!(await exists(entry.lgdPath))) return null;
    const bytes = await readFile(entry.lgdPath);
    return decodeLgd(bytes, 0);
  } catch {
    return null;
  }
}

/**
 * 水平・垂直の 2px ストリップを 1 フレームだけサンプルし、デコード映像の実解像度を取得する。
 */
export async function detectDecodedFrameSize(
  timeoutMs = 1500,
): Promise<{ width: number; height: number } | null> {
  const [wSamples, hSamples] = await Promise.all([
    Marin.sampleFrames({ x: 0, y: 0, width: 16384, height: 2 }, { count: 1, timeoutMs }),
    Marin.sampleFrames({ x: 0, y: 0, width: 2, height: 16384 }, { count: 1, timeoutMs }),
  ]);
  if (wSamples.length === 0 || hSamples.length === 0) {
    return null;
  }
  return {
    width: wSamples[0].width,
    height: hSamples[0].height,
  };
}

/**
 * フレーム全体を `sampleFrames` の上限内の横帯に分け、
 * `MAX_PENDING` (4) を超えないよう最大 3 リクエストずつ分割して取得する。
 */
export async function sampleFullFrame(
  size: { width: number; height: number },
  timeoutMs = 1500,
): Promise<FrameStrip[] | null> {
  return collectFullFrameStrips(
    size,
    (reg, opts) => Marin.sampleFrames(reg, opts),
    timeoutMs,
  );
}

/** 保存先フォルダを作成してから Finder / エクスプローラーで開く。 */
export async function revealLogosDir(): Promise<void> {
  const dir = getLogosDir();
  await mkdir(dir, { recursive: true });
  Marin.revealPath(dir);
}
